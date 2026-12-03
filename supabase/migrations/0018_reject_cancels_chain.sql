-- 0018_reject_cancels_chain.sql ---------------------------------------------------
-- KI-019: `fn_decide_application('reject')` rejected the active step and flipped
-- the application to `rejected`, but left the remaining chain `pending`. The
-- queue reads pending steps, so a later approver saw a dead row with no possible
-- action, and the admin pending-work guard counted those steps as live work.
--
-- Fix: on reject, cancel every step the chain never reached. `decided_by` and
-- `decided_at` stay NULL — no approver acted on a cancelled step, and the
-- append-only `approval_actions` history records only the actual decision.
-- The backfill repairs rows created before this migration.

create or replace function public.fn_decide_application(
  p_application_id uuid,
  p_action         text,
  p_remarks        text default null
) returns public.approval_steps
language plpgsql security definer volatile
set search_path = public
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_role    public.user_role := public.get_user_role(v_uid);
  v_dept    uuid             := public.get_user_department(v_uid);
  v_app     public.gate_pass_applications;
  v_step    public.approval_steps;
  v_remaining int;
begin
  if v_role not in ('faculty', 'hod') then
    raise exception 'Only faculty or HOD members may decide applications' using errcode = 'P0001';
  end if;

  select * into v_app from public.gate_pass_applications where id = p_application_id;
  if not found then
    raise exception 'Application not found' using errcode = 'P0001';
  end if;
  if v_app.status not in ('submitted', 'under_review') then
    raise exception using message = format('This application is not awaiting a decision (%s)', v_app.status),
      errcode = 'P0001';
  end if;
  if v_app.department_id is distinct from v_dept then
    raise exception 'This application belongs to another department' using errcode = 'P0001';
  end if;

  -- Active step = lowest pending step_order (chain order, no bypass).
  select * into v_step
  from public.approval_steps s
  where s.application_id = p_application_id and s.status = 'pending'
  order by s.step_order
  limit 1;
  if not found then
    raise exception 'No pending approval step matches this application' using errcode = 'P0001';
  end if;

  if v_step.approver_role is distinct from v_role
     or (v_step.assigned_to is not null and v_step.assigned_to is distinct from v_uid) then
    raise exception 'You are not the assigned approver for the current step'
      using errcode = 'P0001';
  end if;

  if p_action in ('reject', 'request_info') and coalesce(p_remarks, '') = '' then
    raise exception 'Remarks are required when rejecting or requesting information'
      using errcode = 'P0001';
  end if;
  if p_remarks is not null and char_length(p_remarks) > 1000 then
    raise exception 'Remarks must fit in 1000 characters' using errcode = 'P0001';
  end if;

  if p_action = 'approve' then
    update public.approval_steps
       set status = 'approved', decided_by = v_uid, decided_at = now()
     where id = v_step.id
     returning * into v_step;

    select count(*) into v_remaining
    from public.approval_steps s
    where s.application_id = p_application_id and s.status = 'pending';

    if v_remaining = 0 then
      -- Final approve → app flips to `approved`; the 0006 trigger issues the pass.
      update public.gate_pass_applications
         set status = 'approved', decided_at = now()
       where id = p_application_id;
    else
      if v_app.status = 'submitted' then
        update public.gate_pass_applications set status = 'under_review' where id = p_application_id;
      end if;

      -- Hand off to the next step's scope.
      insert into public.notifications (user_id, type, title, body, application_id)
      select p.id, 'review_required', 'Application awaiting your approval',
             format('A gate-pass request advanced to a %s step and needs your decision', v_role),
             p_application_id
      from public.approval_steps ns, public.profiles p
      where ns.application_id = p_application_id
        and ns.step_order = v_step.step_order + 1
        and p.role = ns.approver_role
        and p.department_id = ns.department_id
        and (ns.assigned_to is null or p.id = ns.assigned_to);
    end if;

  elsif p_action = 'reject' then
    update public.approval_steps
       set status = 'rejected', decided_by = v_uid, decided_at = now()
     where id = v_step.id
     returning * into v_step;

    -- KI-019: the chain ends here. Cancel the steps that were never reached so
    -- no approver is handed a queue row without a possible action.
    update public.approval_steps
       set status = 'cancelled'
     where application_id = p_application_id
       and status = 'pending';

    update public.gate_pass_applications
       set status = 'rejected', decided_at = now()
     where id = p_application_id;

    insert into public.notifications (user_id, type, title, body, application_id)
    values (v_app.student_id, 'decision_made', 'Application rejected',
            format('Your gate-pass request was rejected: %s', p_remarks), p_application_id);

  elsif p_action = 'request_info' then
    update public.approval_steps
       set status = 'info_requested', decided_by = v_uid, decided_at = now()
     where id = v_step.id
     returning * into v_step;
    update public.gate_pass_applications
       set status = 'additional_info_required'
     where id = p_application_id;

    insert into public.notifications (user_id, type, title, body, application_id)
    values (v_app.student_id, 'info_requested', 'Additional information requested',
            format('%s requested more information: %s', (select full_name from public.profiles where id = v_uid), p_remarks),
            p_application_id);

  else
    raise exception 'Unknown action' using errcode = 'P0001';
  end if;

  insert into public.approval_actions (application_id, step_id, actor_id, action, remarks)
  values (p_application_id, v_step.id, v_uid,
          case p_action when 'approve' then 'approve'
                        when 'reject' then 'reject'
                        else 'request_info' end,
          p_remarks);

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (
    v_uid, 'application.decided', 'gate_pass_applications', p_application_id,
    jsonb_build_object('action', p_action, 'step', v_step.step_order, 'role', v_role,
                       'remarks', p_remarks is not null)
  );

  return v_step;
end;
$$;

revoke execute on function public.fn_decide_application(uuid, text, text) from anon, public;
grant  execute on function public.fn_decide_application(uuid, text, text) to authenticated;

-- Repair already-rejected applications that still carry pending steps.
update public.approval_steps s
   set status = 'cancelled'
  from public.gate_pass_applications a
 where s.application_id = a.id
   and a.status = 'rejected'
   and s.status = 'pending';
