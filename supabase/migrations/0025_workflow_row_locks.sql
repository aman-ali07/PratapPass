-- 0025_workflow_row_locks.sql -----------------------------------------------
-- Database audit (2026-12-03) — both workflow entry points read the current
-- state, decided what to write, then wrote, with no row lock. Two sessions
-- racing produced:
--
--   * two `approve` rows in approval_actions for one step, and
--   * two `exit`/`valid` rows in gate_verification_logs for one pass
--     (the second scan should have returned `already_exited`).
--
-- `SELECT ... FOR UPDATE` serializes writers on the row that owns the state
-- (the application for a decision, the pass for a gate scan). Under READ
-- COMMITTED the second caller re-reads the committed row after the lock is
-- released, so it sees `approved` / the existing valid exit and takes the
-- rejection path (P0001 / already_exited) instead of duplicating history.
--
-- Function signatures and grants are unchanged.

-- 1) fn_decide_application: lock the application row -------------------------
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

  select * into v_app from public.gate_pass_applications
   where id = p_application_id
   for update;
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

-- 2) fn_gate_record: lock the pass row ---------------------------------------
create or replace function public.fn_gate_record(
  p_token_or_code text,
  p_event         public.verification_event
) returns jsonb
language plpgsql security definer volatile
set search_path = public, extensions   -- pgcrypto: digest (token-hash compare)
as $$
declare
  v_uid   uuid   := (select auth.uid());
  v_role  public.user_role := public.get_user_role(v_uid);
  v_probe text := trim(coalesce(p_token_or_code, ''));
  v_has_hash boolean;
  v_pass public.gate_passes;
  v_named jsonb;
  v_exit_ok boolean;
begin
  if v_role not in ('security', 'admin') then
    raise exception 'Only security staff may record gate events' using errcode = 'P0001';
  end if;
  if v_probe = '' then
    raise exception 'Provide the pass token or code' using errcode = 'P0001';
  end if;

  -- Does the probe look like a raw token (64 hex) or a human code (MPGI-…)?
  v_has_hash := v_probe ~ '^[0-9a-f]{64}$';

  select * into v_pass from public.gate_passes
  where (v_has_hash and token_hash = encode(digest(v_probe, 'sha256'), 'hex'))
     or (not v_has_hash
         and pass_code = upper(v_probe) and upper(v_probe) like 'MPGI-%')
  limit 1
  for update;   -- serialize concurrent scans of the same pass
  if not found then
    return jsonb_build_object('result', 'invalid_token');
  end if;

  v_named := jsonb_build_object(
    'pass_code', v_pass.pass_code,
    'holder', (select full_name from public.profiles
               where id = (select student_id from public.gate_pass_applications
                           where id = v_pass.application_id)),
    'valid_from', v_pass.valid_from,
    'expires_at', v_pass.expires_at,
    'revoked_at', v_pass.revoked_at
  );

  if v_pass.revoked_at is not null then
    v_named := jsonb_set(v_named, '{result}', '"revoked"'::jsonb);
    insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
    values (v_pass.id, v_uid, p_event, 'revoked');
    return v_named;
  end if;

  select exists (
    select 1 from public.gate_verification_logs
    where pass_id = v_pass.id and event = 'exit' and result = 'valid'
  ) into v_exit_ok;

  if p_event = 'exit' then
    if v_exit_ok then
      v_named := jsonb_set(v_named, '{result}', '"already_exited"'::jsonb);
      insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
      values (v_pass.id, v_uid, 'exit', 'already_exited');
      return v_named;
    end if;
    if now() < v_pass.valid_from or now() > v_pass.expires_at then
      v_named := jsonb_set(v_named, '{result}', '"expired"'::jsonb);
      insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
      values (v_pass.id, v_uid, 'exit', 'expired');
      return v_named;
    end if;
    v_named := jsonb_set(v_named, '{result}', '"valid"'::jsonb);
    insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
    values (v_pass.id, v_uid, 'exit', 'valid');
    return v_named;
  end if;

  if p_event = 'return' then
    if not v_exit_ok then
      -- Return without a recorded exit: guard must verify manually (§6 addendum).
      v_named := jsonb_set(v_named, '{result}', '"staff_rejected"'::jsonb);
      insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
      values (v_pass.id, v_uid, 'return', 'staff_rejected');
      return v_named;
    end if;
    if exists (
      select 1 from public.gate_verification_logs
      where pass_id = v_pass.id and event = 'return' and result = 'valid'
    ) then
      v_named := jsonb_set(v_named, '{result}', '"already_returned"'::jsonb);
      insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
      values (v_pass.id, v_uid, 'return', 'already_returned');
      return v_named;
    end if;
    -- Late returns (past expires_at) are still valid: rejecting a student who is
    -- COMING BACK would strand them at the gate and freeze the application.
    -- Strictness lives at the exit window; admins revoke if ever needed.
    v_named := jsonb_set(v_named, '{result}', '"valid"'::jsonb);
    insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
    values (v_pass.id, v_uid, 'return', 'valid');
    update public.gate_pass_applications set status = 'completed'
     where id = v_pass.application_id;
    return v_named;
  end if;

  -- p_event = 'rejection': a manual staff decision, no transition (§5).
  v_named := jsonb_set(v_named, '{result}', '"staff_rejected"'::jsonb);
  insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
  values (v_pass.id, v_uid, 'rejection', 'staff_rejected');
  return v_named;
end;
$$;
revoke execute on function public.fn_gate_record(text, verification_event) from anon, public;
grant  execute on function public.fn_gate_record(text, verification_event) to authenticated;
