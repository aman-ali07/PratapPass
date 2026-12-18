-- State-machine QA fixture (QA_REPORT.md §34).
--
-- Every entity with more than one state is exercised here: the application
-- (app_status), its approval steps (step_status), the issued pass (window /
-- revocation / exit / return), and the append-only ledgers. All writes happen
-- in ONE transaction that is rolled back at the end, so the demo DB is unchanged.
--
-- Run: psql "$DB_URL" -X -q -t -A -v ON_ERROR_STOP=1 -f tests/fixtures/state-machine.sql
\set ON_ERROR_STOP on
begin;
\ir _helpers.sql
\ir _vars.sql

-- Two CSE applications: app1 takes the rejection branch, app2 the full approval
-- and gate branch. A third, ECE application provides a cross-department probe.
-- _submit_app.sql pins the CSE personal chain (faculty -> HOD) and sets
-- test.app_id; copy it out before the next submit overwrites it.
\ir _submit_app.sql
select set_config('test.app1', current_setting('test.app_id'), true) as _ \gset
reset role;
\ir _submit_app.sql
select set_config('test.app2', current_setting('test.app_id'), true) as _ \gset

reset role;
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentEce', 'role', 'authenticated')::text,
  true
) as _ \gset
select id as app_id
from public.fn_submit_application(
  'personal'::public.gate_reason,
  now() + interval '1 hour',
  now() + interval '5 hours',
  'state-machine QA: cross-department probe'
) \gset
select set_config('test.app3', :'app_id', true) as _ \gset
reset role;

-- ── 1. Initial state, valid/invalid transitions, permissions ───────────────
do $$
declare
  v_app2 uuid := current_setting('test.app2')::uuid;
  v_status text;
  v_count int;
begin
  select status::text into v_status from public.gate_pass_applications where id = v_app2;
  perform pg_temp.expect_eq(v_status, 'submitted', 'initial: application status');
  select count(*) into v_count from public.approval_steps where application_id = v_app2;
  perform pg_temp.expect_eq(v_count::text, '2', 'initial: two approval steps');
  select count(*) into v_count from public.approval_steps
   where application_id = v_app2 and status = 'pending';
  perform pg_temp.expect_eq(v_count::text, '2', 'initial: both steps pending');
  select count(*) into v_count from public.gate_passes where application_id = v_app2;
  perform pg_temp.expect_eq(v_count::text, '0', 'initial: no pass before approval');
  select count(*) into v_count from public.approval_actions where application_id = v_app2;
  perform pg_temp.expect_eq(v_count::text, '0', 'initial: no decision history');
end $$;

-- HOD cannot bypass the faculty step (out-of-order transition).
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'hodCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L)',
      current_setting('test.app2')::uuid, 'approve'),
    '%You are not the assigned approver for the current step%',
    'out-of-order: HOD cannot take the faculty step');
end $$;

-- A student and a cross-department approver cannot change state at all.
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentEce', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L)',
      current_setting('test.app2')::uuid, 'approve'),
    '%Only faculty, HOD or warden members may decide applications%',
    'unauthorized: a student cannot decide');
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L)',
      current_setting('test.app2')::uuid, 'approve'),
    '%Only faculty, HOD or warden members may decide applications%',
    'unauthorized: a foreign student cannot decide');
end $$;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L)',
      current_setting('test.app3')::uuid, 'approve'),
    '%This application belongs to another department%',
    'unauthorized: CSE faculty cannot decide an ECE application');
end $$;
reset role;

-- ── 2. request_info -> provide_info pause, repeated and out-of-order ───────
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
declare v_app2 uuid := current_setting('test.app2')::uuid;
begin
  -- Validation happens before the write: the state must not move.
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L, %L)', v_app2, 'request_info', ''),
    '%Remarks are required when rejecting, escalating or requesting information%',
    'request_info: remarks required');
end $$;
reset role;
do $$
declare
  v_app2 uuid := current_setting('test.app2')::uuid;
  v_status text;
  v_count int;
begin
  select status::text into v_status from public.gate_pass_applications where id = v_app2;
  perform pg_temp.expect_eq(v_status, 'submitted', 'validation: failed call did not write');
end $$;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform public.fn_decide_application(current_setting('test.app2')::uuid,
    'request_info', 'Please upload the leave note');
end $$;
-- Repeat the same decision and try to skip the paused step.
do $$
declare v_app2 uuid := current_setting('test.app2')::uuid;
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L, %L)', v_app2, 'request_info', 'again'),
    '%This application is not awaiting a decision (additional_info_required)%',
    'repeated: a paused application cannot be paused again');
end $$;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'hodCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L)',
      current_setting('test.app2')::uuid, 'approve'),
    '%This application is not awaiting a decision (additional_info_required)%',
    'out-of-order: HOD cannot decide while info is outstanding');
end $$;
reset role;

do $$
declare
  v_app2 uuid := current_setting('test.app2')::uuid;
  v_status text;
  v_step public.approval_steps;
  v_count int;
begin
  select status::text into v_status from public.gate_pass_applications where id = v_app2;
  perform pg_temp.expect_eq(v_status, 'additional_info_required', 'request_info: application paused');
  select * into v_step from public.approval_steps
   where application_id = v_app2 and step_order = 1;
  perform pg_temp.expect_eq(v_step.status::text, 'info_requested', 'request_info: step paused');
  perform pg_temp.expect_eq((v_step.decided_by is not null)::text, 'true', 'request_info: step keeps actor');
  select count(*) into v_count from public.approval_steps
   where application_id = v_app2 and status = 'pending';
  perform pg_temp.expect_eq(v_count::text, '1', 'request_info: later step still pending');
  select count(*) into v_count from public.notifications
   where application_id = v_app2 and type = 'info_requested';
  perform pg_temp.expect_eq((v_count > 0)::text, 'true', 'request_info: student notified');
end $$;

-- The answer is owner-only; a foreign student's attempt writes nothing.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentEce', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_provide_info(%L, %L)', current_setting('test.app2')::uuid, 'not mine'),
    '%Only the owning applicant may provide information%',
    'unauthorized: foreign student cannot answer');
end $$;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform public.fn_provide_info(current_setting('test.app2')::uuid, 'Leave note uploaded');
end $$;
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_provide_info(%L, %L)', current_setting('test.app2')::uuid, 'again'),
    '%This application is not awaiting additional information%',
    'repeated: answer cannot be sent twice');
end $$;
reset role;

do $$
declare
  v_app2 uuid := current_setting('test.app2')::uuid;
  v_status text;
  v_step public.approval_steps;
  v_count int;
begin
  select status::text into v_status from public.gate_pass_applications where id = v_app2;
  perform pg_temp.expect_eq(v_status, 'under_review', 'provide_info: application resumed');
  select * into v_step from public.approval_steps
   where application_id = v_app2 and step_order = 1;
  perform pg_temp.expect_eq(v_step.status::text, 'pending', 'provide_info: step reopened');
  perform pg_temp.expect_eq((v_step.decided_by is null)::text, 'true',
    'provide_info: stale actor cleared');
  perform pg_temp.expect_eq((v_step.decided_at is null)::text, 'true',
    'provide_info: stale decision time cleared');
  select count(*) into v_count from public.approval_actions where application_id = v_app2;
  perform pg_temp.expect_eq(v_count::text, '2', 'provide_info: both actions in append-only history');
end $$;

-- ── 3. Approval chain, duplicate decisions, pass issuance ──────────────────
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform public.fn_decide_application(current_setting('test.app2')::uuid, 'approve');
end $$;
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L)',
      current_setting('test.app2')::uuid, 'approve'),
    '%You are not the assigned approver for the current step%',
    'repeated: the same approver cannot approve twice');
end $$;
reset role;
do $$
declare
  v_app2 uuid := current_setting('test.app2')::uuid;
  v_status text;
  v_count int;
begin
  select status::text into v_status from public.gate_pass_applications where id = v_app2;
  perform pg_temp.expect_eq(v_status, 'under_review', 'first approve: still under review');
  select count(*) into v_count from public.gate_passes where application_id = v_app2;
  perform pg_temp.expect_eq(v_count::text, '0', 'first approve: no pass yet');
end $$;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'hodCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform public.fn_decide_application(current_setting('test.app2')::uuid, 'approve');
end $$;
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L)',
      current_setting('test.app2')::uuid, 'approve'),
    '%This application is not awaiting a decision (approved)%',
    'terminal: an approved application refuses decisions');
end $$;
reset role;

do $$
declare
  v_app2 uuid := current_setting('test.app2')::uuid;
  v_status text;
  v_decided timestamptz;
  v_count int;
  v_from timestamptz;
  v_to timestamptz;
begin
  select status::text, decided_at into v_status, v_decided
    from public.gate_pass_applications where id = v_app2;
  perform pg_temp.expect_eq(v_status, 'approved', 'final approve: approved');
  perform pg_temp.expect_eq((v_decided is not null)::text, 'true',
    'final approve: decided_at recorded');
  select count(*) into v_count from public.gate_passes where application_id = v_app2;
  perform pg_temp.expect_eq(v_count::text, '1', 'final approve: exactly one pass');
  select valid_from, expires_at into v_from, v_to from public.gate_passes
   where application_id = v_app2;
  perform pg_temp.expect_eq((v_from > now() and v_to > v_from)::text, 'true',
    'pass: window starts in the future and ends after it opens');
end $$;

-- Duplicate issuance and an unauthorized QR read are refused by the DB itself.
do $$
declare v_app2 uuid := current_setting('test.app2')::uuid;
begin
  perform pg_temp.expect_error(
    format('select public.fn_issue_pass(%L)', v_app2),
    '%Pass already issued for this application%',
    'duplicate: a second pass cannot be issued');
end $$;

select set_config('test.pass2', p.id::text, true)
  from public.gate_passes p
 where p.application_id = current_setting('test.app2')::uuid
\gset
select set_config('test.pass2_code', p.pass_code, true)
  from public.gate_passes p
 where p.id = current_setting('test.pass2')::uuid
\gset

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentEce', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_pass_qr_token(%L)', current_setting('test.pass2')::uuid),
    '%You cannot view this pass%',
    'unauthorized: a foreign student cannot mint the QR token');
end $$;
set local role anon;
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_pass_qr_token(%L)', current_setting('test.pass2')::uuid),
    '%permission denied for function fn_pass_qr_token%',
    'unauthorized: anonymous cannot mint the QR token');
end $$;
reset role;

-- ── 4. Rejection chain: terminal state, no dead queue rows, no pass ────────
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
declare v_app1 uuid := current_setting('test.app1')::uuid;
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L)', v_app1, 'reject'),
    '%Remarks are required when rejecting, escalating or requesting information%',
    'reject: remarks required');
  perform public.fn_decide_application(v_app1, 'reject', 'Missing supporting note');
end $$;
reset role;

do $$
declare
  v_app1 uuid := current_setting('test.app1')::uuid;
  v_status text;
  v_step public.approval_steps;
  v_count int;
begin
  select status::text into v_status from public.gate_pass_applications where id = v_app1;
  perform pg_temp.expect_eq(v_status, 'rejected', 'reject: application rejected');
  select * into v_step from public.approval_steps
   where application_id = v_app1 and step_order = 1;
  perform pg_temp.expect_eq(v_step.status::text, 'rejected', 'reject: active step rejected');
  perform pg_temp.expect_eq((v_step.decided_by is not null)::text, 'true',
    'reject: active step records its actor');
  select * into v_step from public.approval_steps
   where application_id = v_app1 and step_order = 2;
  perform pg_temp.expect_eq(v_step.status::text, 'cancelled', 'reject: later step cancelled');
  perform pg_temp.expect_eq((v_step.decided_by is null)::text, 'true',
    'reject: cancelled step has no actor');
  select count(*) into v_count from public.approval_steps
   where application_id = v_app1 and status = 'pending';
  perform pg_temp.expect_eq(v_count::text, '0', 'reject: no pending step remains');
  select count(*) into v_count from public.gate_passes where application_id = v_app1;
  perform pg_temp.expect_eq(v_count::text, '0', 'reject: rejected application never gets a pass');
  select count(*) into v_count from public.approval_actions where application_id = v_app1;
  perform pg_temp.expect_eq(v_count::text, '1',
    'reject: history records only the real decision');
end $$;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'hodCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
declare v_app1 uuid := current_setting('test.app1')::uuid;
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L, %L)', v_app1, 'approve', null),
    '%This application is not awaiting a decision (rejected)%',
    'terminal: a rejected application refuses decisions');
end $$;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
declare v_app1 uuid := current_setting('test.app1')::uuid;
begin
  perform pg_temp.expect_error(
    format('select public.fn_provide_info(%L, %L)', v_app1, 'too late'),
    '%This application is not awaiting additional information%',
    'terminal: a rejected application refuses an answer');
end $$;
reset role;

-- ── 5. Pass lifecycle: gate classifications, duplicates, refresh, replay ───
-- 1) Return before exit, plus a read-only verify (refresh during a transition).
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'security', 'role', 'authenticated')::text, true
) as _ \gset
do $$
declare
  v_code text := current_setting('test.pass2_code');
  v_result jsonb;
begin
  v_result := public.fn_gate_record(v_code, 'return');
  perform pg_temp.expect_eq(v_result->>'result', 'staff_rejected',
    'gate: return before exit rejected');

  v_result := public.fn_gate_verify(v_code);
  perform set_config('test.verify_result', v_result->>'result', true);
  perform public.fn_gate_verify(v_code);
end $$;

reset role;
do $$
declare
  v_pass uuid := current_setting('test.pass2')::uuid;
  v_app2 uuid := current_setting('test.app2')::uuid;
  v_status text;
  v_count int;
begin
  select status::text into v_status from public.gate_pass_applications where id = v_app2;
  perform pg_temp.expect_eq(v_status, 'approved', 'gate: app unchanged after staff rejection');
  perform pg_temp.expect_eq(current_setting('test.verify_result'), 'not_yet_valid',
    'gate: verify reports a not-yet-open window as not_yet_valid, not expired');
  select count(*) into v_count from public.gate_verification_logs
   where pass_id = v_pass and event = 'return' and result = 'staff_rejected';
  perform pg_temp.expect_eq(v_count::text, '1', 'gate: staff rejection is logged');
  select count(*) into v_count from public.gate_verification_logs where pass_id = v_pass;
  perform pg_temp.expect_eq(v_count::text, '1',
    'verify: repeated read-only scans write nothing');
end $$;

-- 1b) An exit attempt before the window opens is denied as `not_yet_valid`
--     (SM-03): the pass is early, not dead, and the log says so.
set local role authenticated;
do $$
declare v_code text := current_setting('test.pass2_code');
begin
  perform pg_temp.expect_eq(public.fn_gate_record(v_code, 'exit')->>'result',
    'not_yet_valid', 'gate: early exit refused as not_yet_valid');
  perform pg_temp.expect_eq(public.fn_gate_verify(v_code)->>'result',
    'not_yet_valid', 'gate: verify agrees the window has not opened');
end $$;
reset role;
do $$
declare
  v_pass uuid := current_setting('test.pass2')::uuid;
  v_count int;
begin
  select count(*) into v_count from public.gate_verification_logs
   where pass_id = v_pass and event = 'exit' and result = 'not_yet_valid';
  perform pg_temp.expect_eq(v_count::text, '1', 'gate: early exit is logged as not_yet_valid');
  select count(*) into v_count from public.gate_verification_logs
   where pass_id = v_pass and event = 'exit' and result = 'valid';
  perform pg_temp.expect_eq(v_count::text, '0', 'gate: an early attempt records no exit');
  select count(*) into v_count from public.gate_verification_logs
   where pass_id = v_pass and result = 'expired';
  perform pg_temp.expect_eq(v_count::text, '0',
    'gate: an early attempt is never classified expired');
end $$;

-- 2) Closed window refuses the exit and records `expired`.
update public.gate_passes
   set valid_from = now() - interval '2 hours', expires_at = now() - interval '1 hour'
 where id = current_setting('test.pass2')::uuid;
set local role authenticated;
do $$
begin
  perform pg_temp.expect_eq(
    public.fn_gate_record(current_setting('test.pass2_code'), 'exit')->>'result',
    'expired', 'gate: closed window refuses exit');
end $$;
reset role;
do $$
declare v_count int;
begin
  select count(*) into v_count from public.gate_verification_logs
   where pass_id = current_setting('test.pass2')::uuid
     and event = 'exit' and result = 'expired';
  perform pg_temp.expect_eq(v_count::text, '1', 'gate: expired exit is logged');
end $$;

-- 3) Open window: valid exit closes a one-way (day-scholar) trip.
update public.gate_passes
   set valid_from = now() - interval '1 hour', expires_at = now() + interval '1 hour'
 where id = current_setting('test.pass2')::uuid;
set local role authenticated;
do $$
declare
  v_code text := current_setting('test.pass2_code');
  v_result jsonb;
begin
  v_result := public.fn_gate_record(v_code, 'exit');
  perform pg_temp.expect_eq(v_result->>'result', 'valid', 'gate: exit valid');
  perform pg_temp.expect_eq((v_result ? 'reason')::text, 'false',
    'gate: payload never carries the reason');
  v_result := public.fn_gate_record(v_code, 'exit');
  perform pg_temp.expect_eq(v_result->>'result', 'already_exited', 'gate: duplicate exit');
  -- 0051: the holder is a day scholar, so the exit completed the application
  -- and the read-only view reports the trip as closed rather than exited.
  perform pg_temp.expect_eq(public.fn_gate_verify(v_code)->>'result',
    'already_returned', 'gate: verify sees the one-way trip as closed');
  perform pg_temp.expect_eq(public.fn_gate_verify(v_code)->>'exit_state',
    'returned', 'gate: one-way exit state is returned');
end $$;
reset role;
do $$
declare
  v_pass uuid := current_setting('test.pass2')::uuid;
  v_status text;
  v_count int;
begin
  select status::text into v_status from public.gate_pass_applications
   where id = current_setting('test.app2')::uuid;
  perform pg_temp.expect_eq(v_status, 'completed',
    'gate: a one-way exit completes the application');
  select count(*) into v_count from public.gate_verification_logs
   where pass_id = v_pass and event = 'exit' and result = 'valid';
  perform pg_temp.expect_eq(v_count::text, '1', 'gate: exactly one valid exit row');
  select count(*) into v_count from public.gate_verification_logs
   where pass_id = v_pass and event = 'exit' and result = 'already_exited';
  perform pg_temp.expect_eq(v_count::text, '1', 'gate: duplicate exit logged, not applied');
end $$;

-- 4) Revocation outranks every other classification.
update public.gate_passes set revoked_at = now() where id = current_setting('test.pass2')::uuid;
set local role authenticated;
do $$
declare v_code text := current_setting('test.pass2_code');
begin
  perform pg_temp.expect_eq(public.fn_gate_record(v_code, 'exit')->>'result',
    'revoked', 'gate: revoked refuses exit');
  perform pg_temp.expect_eq(public.fn_gate_verify(v_code)->>'result',
    'revoked', 'gate: verify reports revoked');
end $$;
reset role;
do $$
declare v_status text;
begin
  select status::text into v_status from public.gate_pass_applications
   where id = current_setting('test.app2')::uuid;
  perform pg_temp.expect_eq(v_status, 'completed',
    'gate: revocation after a one-way exit leaves the completed app closed');
end $$;

-- 5) Un-revoke; the one-way pass still refuses a return (0051).
update public.gate_passes set revoked_at = null where id = current_setting('test.pass2')::uuid;
set local role authenticated;
do $$
declare v_code text := current_setting('test.pass2_code');
begin
  perform pg_temp.expect_eq(public.fn_gate_record(v_code, 'return')->>'result',
    'staff_rejected', 'gate: one-way pass refuses a return');
end $$;
reset role;
do $$
declare
  v_count int;
begin
  select count(*) into v_count from public.gate_verification_logs
   where pass_id = current_setting('test.pass2')::uuid
     and event = 'return' and result = 'valid';
  perform pg_temp.expect_eq(v_count::text, '0', 'gate: no valid return on a one-way pass');
end $$;

-- 5b) A hosteller round trip: exit leaves the app approved, the return closes
--     it. The pass is created directly because this block isolates the gate
--     state machine from the approval chain (already covered above).
insert into public.gate_pass_applications (
  id, student_id, department_id, reason, departure_at, expected_return_at,
  explanation, status, submitted_at, decided_at
) values (
  '00000000-0000-0000-0000-00000000ab02',
  :'studentHostel', :'deptCse', 'personal', now() - interval '1 hour',
  now() + interval '2 hours', 'state-machine QA: hosteller round trip', 'approved',
  now(), now()
);

select p.pass_code as round_pass_code
from public.fn_issue_pass('00000000-0000-0000-0000-00000000ab02') p \gset
select set_config('test.round_pass_code', :'round_pass_code', true) as _ \gset

do $$
declare
  v_app uuid := '00000000-0000-0000-0000-00000000ab02';
begin
  perform pg_temp.expect_eq(
    (select status::text from public.gate_pass_applications where id = v_app),
    'approved', 'gate: hosteller round-trip starts approved');
end $$;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'security', 'role', 'authenticated')::text, true
) as _ \gset
do $$
declare
  v_code text := current_setting('test.round_pass_code', true);
begin
  perform pg_temp.expect_eq(public.fn_gate_record(v_code, 'exit')->>'result',
    'valid', 'gate: hosteller exit valid');
  perform pg_temp.expect_eq(public.fn_gate_verify(v_code)->>'result',
    'already_exited', 'gate: hosteller verify sees the exit');
  perform pg_temp.expect_eq(public.fn_gate_verify(v_code)->>'exit_state',
    'exited', 'gate: hosteller exit state is exited');
  perform pg_temp.expect_eq(public.fn_gate_record(v_code, 'return')->>'result',
    'valid', 'gate: hosteller return valid');
  perform pg_temp.expect_eq(public.fn_gate_record(v_code, 'return')->>'result',
    'already_returned', 'gate: duplicate hosteller return');
end $$;
reset role;
do $$
declare
  v_status text;
  v_count int;
begin
  select status::text into v_status from public.gate_pass_applications
   where id = '00000000-0000-0000-0000-00000000ab02';
  perform pg_temp.expect_eq(v_status, 'completed', 'gate: hosteller return completes the app');
  select count(*) into v_count from public.gate_verification_logs
   where pass_id = (select id from public.gate_passes
                    where application_id = '00000000-0000-0000-0000-00000000ab02')
     and event = 'return' and result = 'valid';
  perform pg_temp.expect_eq(v_count::text, '1', 'gate: exactly one valid return row');
end $$;

-- 6) Terminal-state replay: a completed application accepts no decision and a
-- read-only verify remains side-effect free.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'hodCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L)',
      current_setting('test.app2')::uuid, 'approve'),
    '%This application is not awaiting a decision (completed)%',
    'terminal: completed app refuses decisions');
end $$;
set local role anon;
do $$
begin
  perform pg_temp.expect_eq(
    public.fn_gate_verify(current_setting('test.pass2_code'))->>'result',
    'invalid_token', 'unauthorized: anon cannot scan by pass code');
end $$;
reset role;

-- ── 6. Append-only ledgers: no UPDATE/DELETE path for any state ────────────
do $$
declare v_app2 uuid := current_setting('test.app2')::uuid;
begin
  perform pg_temp.expect_error(
    format('delete from public.approval_actions where application_id = %L', v_app2),
    '%approval_actions is append-only: DELETE denied%',
    'append-only: approval_actions cannot be deleted');
  perform pg_temp.expect_error(
    format('update public.approval_actions set remarks = %L where application_id = %L',
      'rewritten', v_app2),
    '%approval_actions is append-only: UPDATE denied%',
    'append-only: approval_actions cannot be updated');
  perform pg_temp.expect_error(
    'delete from public.gate_verification_logs',
    '%gate_verification_logs is append-only: DELETE denied%',
    'append-only: gate logs cannot be deleted');
  perform pg_temp.expect_error(
    'delete from public.audit_logs',
    '%audit_logs is append-only: DELETE denied%',
    'append-only: audit logs cannot be deleted');
end $$;

rollback;
