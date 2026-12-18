-- 0055_admin_override.sql --------------------------------------------------------
-- An administrator can already *read* every application (0004 RLS). This adds
-- the missing capability: acting on a request whose chain is stuck — an
-- approver left, a step points at nobody, a department has no HOD. That power
-- is deliberately NOT a relaxation of `fn_decide_application`: scope, chain
-- order and role checks stay exactly as they are, so an ordinary reviewer still
-- cannot reach a step that is not theirs. The admin gets a separate function
-- whose use is impossible to miss in the trail.
--
-- Shape of an override:
--   * every open step is `cancelled`, never `approved` — the step history must
--     not claim a reviewer decided something they never saw (0024 requires a
--     cancelled step to carry no decision columns);
--   * approve flips the application to `approved`, so the 0006 trigger issues
--     the pass exactly as a normal final approval would;
--   * reject ends the request and tells the applicant why;
--   * the timeline gains an `admin_override` action (the student must be able
--     to tell this apart from a reviewer's decision) and the audit log gets
--     `application.admin_override` with the prior status and the steps closed.
--
-- `private.block_overdue_approval` (0054) still applies: an override changes
-- WHO may decide, never WHEN. An overdue request cannot be approved by anyone.

alter table public.approval_actions
  drop constraint approval_actions_action_check;

alter table public.approval_actions
  add constraint approval_actions_action_check
  check (action in ('approve', 'reject', 'request_info', 'provide_info', 'withdraw', 'admin_override'));

create or replace function public.fn_admin_decide_application(
  p_application_id uuid,
  p_action         text,
  p_remarks        text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid        uuid := (select auth.uid());
  v_app        public.gate_pass_applications;
  v_previous   public.app_status;
  v_remarks    text := nullif(btrim(coalesce(p_remarks, '')), '');
  v_steps      int  := 0;
begin
  -- `is not true` fails closed for an anonymous or deactivated caller.
  if public.is_admin() is not true then
    raise exception 'Only an administrator may override the approval chain'
      using errcode = 'P0001';
  end if;

  if p_action not in ('approve', 'reject') then
    raise exception 'An administrator may approve or reject a request'
      using errcode = 'P0001';
  end if;
  if p_action = 'reject' and v_remarks is null then
    raise exception 'Remarks are required when rejecting an application'
      using errcode = 'P0001';
  end if;
  if v_remarks is not null and char_length(v_remarks) > 1000 then
    raise exception 'Remarks must fit in 1000 characters' using errcode = 'P0001';
  end if;

  select * into v_app from public.gate_pass_applications
   where id = p_application_id
   for update;
  if not found then
    raise exception 'Application not found' using errcode = 'P0001';
  end if;
  if v_app.status not in ('submitted', 'under_review', 'additional_info_required') then
    raise exception
      using message = format('This application is not awaiting a decision (%s)', v_app.status),
            errcode = 'P0001';
  end if;

  v_previous := v_app.status;

  -- Close what is still open without recording a decision nobody made.
  update public.approval_steps
     set status = 'cancelled', decided_by = null, decided_at = null
   where application_id = p_application_id
     and status in ('pending', 'info_requested');
  get diagnostics v_steps = row_count;

  if p_action = 'approve' then
    update public.gate_pass_applications
       set status = 'approved', decided_at = now()
     where id = p_application_id
     returning * into v_app;
  else
    update public.gate_pass_applications
       set status = 'rejected', decided_at = now()
     where id = p_application_id
     returning * into v_app;

    insert into public.notifications (user_id, type, title, body, application_id)
    values (v_app.student_id, 'decision_made', 'Application rejected',
            format('Your gate-pass request was rejected by the administration: %s', v_remarks),
            p_application_id);
  end if;

  insert into public.approval_actions (application_id, step_id, actor_id, action, remarks)
  values (p_application_id, null, v_uid, 'admin_override', v_remarks);

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (
    v_uid, 'application.admin_override', 'gate_pass_applications', p_application_id,
    jsonb_build_object('decision', p_action, 'previous_status', v_previous,
                       'steps_closed', v_steps, 'remarks', v_remarks is not null)
  );

  return jsonb_build_object('decision', p_action, 'status', v_app.status,
                            'steps_closed', v_steps);
end;
$$;

revoke execute on function public.fn_admin_decide_application(uuid, text, text)
  from anon, public;
grant execute on function public.fn_admin_decide_application(uuid, text, text)
  to authenticated;
