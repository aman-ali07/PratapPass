-- 0047_withdraw_application.sql --------------------------------------------------
-- UX S-08: `fn_withdraw_application` — the owner, and only the owner, may end a
-- request that is still waiting on a reviewer.
--
-- Why a function and not an UPDATE policy: every workflow transition is
-- SECURITY DEFINER inside 730421's advisory lock (D-019), so the same guards
-- run whether the caller is the UI or a direct RPC. Withdrawal:
--   * refuses anything not `submitted` / `under_review` (an approved pass must
--     be revoked, not withdrawn — a separate, audited admin action);
--   * cancels pending AND info-requested steps, so no reviewer keeps a queue
--     row for a request that no longer exists (the same KI-019 rule as reject);
--   * records the fact in the immutable action history, a notification, and the
--     audit log.
--
-- The action vocabulary gains one value so the student's own timeline can show
-- the withdrawal as a first-class event.

alter table public.approval_actions
  drop constraint approval_actions_action_check;

alter table public.approval_actions
  add constraint approval_actions_action_check
  check (action in ('approve', 'reject', 'request_info', 'provide_info', 'withdraw'));

create or replace function public.fn_withdraw_application(p_application_id uuid)
returns public.gate_pass_applications
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := (select auth.uid());
  v_app public.gate_pass_applications;
begin
  if v_uid is null then
    raise exception 'Sign in to withdraw an application' using errcode = 'P0001';
  end if;

  select * into v_app
  from public.gate_pass_applications
  where id = p_application_id
  for update;
  if not found then
    raise exception 'Application not found' using errcode = 'P0001';
  end if;

  if v_app.student_id is distinct from v_uid then
    raise exception 'Only the applicant may withdraw this request' using errcode = 'P0001';
  end if;

  if v_app.status not in ('submitted', 'under_review') then
    raise exception
      using message = format('This request can no longer be withdrawn (%s)', v_app.status),
            errcode = 'P0001';
  end if;

  update public.approval_steps
     set status = 'cancelled'
   where application_id = p_application_id
     and status in ('pending', 'info_requested');

  update public.gate_pass_applications
     set status = 'withdrawn', decided_at = now()
   where id = p_application_id
   returning * into v_app;

  insert into public.approval_actions (application_id, step_id, actor_id, action)
  values (p_application_id, null, v_uid, 'withdraw');

  insert into public.notifications (user_id, type, title, body, application_id)
  values (v_app.student_id, 'decision_made', 'Application withdrawn',
          'You withdrew this request before it was approved.', p_application_id);

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (v_uid, 'application.withdrawn', 'gate_pass_applications', p_application_id, '{}'::jsonb);

  return v_app;
end;
$function$;

revoke execute on function public.fn_withdraw_application(uuid) from anon, public;
grant execute on function public.fn_withdraw_application(uuid) to authenticated;
