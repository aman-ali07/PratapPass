-- 0024_integrity_constraints.sql ---------------------------------------------
-- Database audit (2026-12-03) — invariants that existed only in the workflow
-- functions were not enforced by the tables themselves. Probes run against a
-- disposable clone of the local stack accepted all of these states:
--
--   * approval_steps: status='approved' with decided_by/decided_at NULL
--     (and, conversely, a reopened 'pending' step kept the old decision).
--   * gate_pass_applications: status='approved' with decided_at NULL.
--   * approval_rules.chain: ["admin"], ["hod","hod"] and [1,2] all inserted
--     (private.assert_rule_fields rejects them on the admin RPC path only).
--   * gate_verification_logs: two 'exit'/'valid' rows for one pass after a
--     concurrent scan — the functions looked before writing without a lock.
--
-- The decision-state checks are written to match the state machine in
-- DATABASE.md §6 and the transitions in fn_decide_application /
-- fn_provide_info. `fn_provide_info` is replaced first because reopening a
-- step must clear the decision columns; the old body left them populated.

-- 1) Reopening an info request returns the step to a clean `pending` --------
create or replace function public.fn_provide_info(
  p_application_id uuid,
  p_text           text
) returns void
language plpgsql security definer volatile
set search_path = public
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_role public.user_role := public.get_user_role(v_uid);
  v_app  public.gate_pass_applications;
  v_step public.approval_steps;
begin
  if v_role is distinct from 'student' or not exists (
    select 1 from public.gate_pass_applications a
    where a.id = p_application_id and a.student_id = v_uid
  ) then
    raise exception 'Only the owning student may provide information' using errcode = 'P0001';
  end if;

  select * into v_app from public.gate_pass_applications
   where id = p_application_id
   for update;
  if not found then
    raise exception 'Application not found' using errcode = 'P0001';
  end if;
  if v_app.status <> 'additional_info_required' then
    raise exception 'This application is not awaiting additional information' using errcode = 'P0001';
  end if;
  if char_length(p_text) = 0 or char_length(p_text) > 2000 then
    raise exception 'Answer must be 1–2000 characters' using errcode = 'P0001';
  end if;

  select * into v_step
  from public.approval_steps s
  where s.application_id = p_application_id and s.status = 'info_requested'
  order by s.step_order
  limit 1;
  if not found then
    raise exception 'No step is waiting for information — contact the administration' using errcode = 'P0001';
  end if;

  -- Reopening the step clears the previous decision columns: the step is
  -- actionable again, and the request itself stays in approval_actions.
  update public.approval_steps
     set status = 'pending', decided_by = null, decided_at = null
   where id = v_step.id;
  update public.gate_pass_applications
     set status = 'under_review', additional_info = p_text
   where id = p_application_id;

  insert into public.approval_actions (application_id, step_id, actor_id, action, remarks)
  values (p_application_id, v_step.id, v_uid, 'provide_info', p_text);

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (v_uid, 'application.info_provided', 'gate_pass_applications', p_application_id,
          jsonb_build_object('step', v_step.step_order));

  -- Inform the paused step's approver(s) that the answer arrived.
  insert into public.notifications (user_id, type, title, body, application_id)
  select p.id, 'info_received', 'Student answered your request',
         'The applicant provided additional information; your step is ready again.',
         p_application_id
  from public.profiles p
  where p.role = v_step.approver_role
    and p.department_id = v_step.department_id
    and (p.id = v_step.assigned_to or v_step.assigned_to is null);
end;
$$;
revoke execute on function public.fn_provide_info(uuid, text) from anon, public;
grant  execute on function public.fn_provide_info(uuid, text) to authenticated;

-- Repair rows the old body could have left behind before validating.
update public.approval_steps
   set decided_by = null, decided_at = null
 where status = 'pending'
   and (decided_by is not null or decided_at is not null);

-- 2) A step's status and its decision columns must agree --------------------
alter table public.approval_steps
  add constraint approval_steps_decision_state_check check (
    (status in ('pending', 'cancelled')
       and decided_by is null and decided_at is null)
    or (status in ('approved', 'rejected', 'info_requested')
       and decided_by is not null and decided_at is not null)
  );

-- 3) A terminal application must carry the time it was decided --------------
alter table public.gate_pass_applications
  add constraint gate_pass_applications_decided_state_check check (
    (status in ('submitted', 'under_review', 'additional_info_required')
       and decided_at is null)
    or (status in ('approved', 'rejected', 'completed')
       and decided_at is not null)
  );

-- 4) The table-level chain contract mirrors private.assert_rule_fields ------
-- (distinct roles from {faculty,hod}; emergency => ["hod"] stays in the
-- original chain check). Without this, a direct writer bypassing the admin
-- RPC could save a chain that fn_submit_application cannot turn into steps.
alter table public.approval_rules
  add constraint approval_rules_chain_roles_check check (
    chain <@ '["faculty","hod"]'::jsonb
    and (chain ->> 0) is distinct from (chain ->> 1)
  );

-- 5) One valid exit and one valid return per pass, enforced by the database -
-- fn_gate_record locks the pass row (0025), but the index is the hard
-- backstop: a future caller that forgets the lock cannot append a second
-- valid transition. Already_exited/already_returned rows are not affected.
create unique index gate_verification_logs_one_valid_exit_idx
  on public.gate_verification_logs (pass_id)
  where event = 'exit' and result = 'valid';

create unique index gate_verification_logs_one_valid_return_idx
  on public.gate_verification_logs (pass_id)
  where event = 'return' and result = 'valid';
