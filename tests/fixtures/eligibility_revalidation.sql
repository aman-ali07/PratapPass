-- 0033 re-validation: residency is not just a submission-time check. When an
-- admin clears a student's residency (the record is withdrawn, so the student no
-- longer holds an eligible residency), unused passes are revoked and in-flight
-- applications are closed; issuance and the gate refuse an ineligible applicant.
-- 0042 made hostellers eligible, so a cleared record — not `hosteller` — is the
-- ineligible state this fixture exercises.
-- One transaction, rolled back — the demo database is unchanged.
\set ON_ERROR_STOP on
begin;
\ir _helpers.sql
\ir _vars.sql

-- ── A live pass for a day scholar, issued through the real chain ────────────
\ir _submit_app.sql
select set_config('test.pass_app', current_setting('test.app_id'), true) as _ \gset

set local role authenticated;
\ir _approve_app.sql
reset role;

select pg_temp.expect_eq(
  (select count(*)::text from public.gate_passes
    where application_id = current_setting('test.pass_app')::uuid
      and revoked_at is null),
  '1',
  'revalidation: pass issued and live');

-- ── A second application is still in flight from the same student ───────────
\ir _submit_app.sql
select set_config('test.pending_app', current_setting('test.app_id'), true) as _ \gset
reset role;

select pg_temp.expect_eq(
  (select status::text from public.gate_pass_applications
    where id = current_setting('test.pending_app')::uuid),
  'submitted',
  'revalidation: second application in flight');

-- ── Admin clears the student's residency ────────────────────────────────────
select pg_temp.expect_eq(
  private.applicant_eligibility(:'studentCse'),
  'eligible',
  'revalidation: student starts eligible');

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin', 'role', 'authenticated')::text,
  true
) as _ \gset

select public.fn_admin_update_user(
  p_user_id       => :'studentCse',
  p_full_name     => 'Aarav Demo',
  p_role          => 'student',
  p_department_id => :'deptCse',
  p_roll_number   => '24FAKE0001',
  p_designation   => null,
  p_residency     => null
);
reset role;

select pg_temp.expect_eq(
  private.applicant_eligibility(:'studentCse'),
  'no_residency',
  'revalidation: clearance applied');

-- The unused pass is revoked, the in-flight application is closed.
select pg_temp.expect_eq(
  (select (revoked_at is not null)::text from public.gate_passes
    where application_id = current_setting('test.pass_app')::uuid),
  'true',
  'revalidation: unused pass revoked');

select pg_temp.expect_eq(
  (select status::text from public.gate_pass_applications
    where id = current_setting('test.pending_app')::uuid),
  'rejected',
  'revalidation: in-flight application closed');
select pg_temp.expect_eq(
  (select (decided_at is not null)::text from public.gate_pass_applications
    where id = current_setting('test.pending_app')::uuid),
  'true',
  'revalidation: closed application has a decision time');
select pg_temp.expect_eq(
  (select count(*)::text from public.approval_steps
    where application_id = current_setting('test.pending_app')::uuid
      and status = 'cancelled'
      and decided_by is null and decided_at is null),
  '2',
  'revalidation: unreached steps cancelled without an actor');

-- The student is told, and the action is attributed to the admin.
select pg_temp.expect_eq(
  (select count(*)::text from public.notifications
    where application_id = current_setting('test.pass_app')::uuid
      and user_id = :'studentCse' and type = 'pass_revoked'),
  '1',
  'revalidation: student notified of revocation');
select pg_temp.expect_eq(
  (select count(*)::text from public.notifications
    where application_id = current_setting('test.pending_app')::uuid
      and user_id = :'studentCse' and type = 'application_closed'),
  '1',
  'revalidation: student notified of closure');
select pg_temp.expect_eq(
  (select actor_id::text from public.audit_logs
    where entity_id = (select id from public.gate_passes
                        where application_id = current_setting('test.pass_app')::uuid)
      and action = 'pass.revoked'
    order by created_at desc limit 1),
  :'admin',
  'revalidation: revocation attributed to the admin');
select pg_temp.expect_eq(
  (select metadata ->> 'reason' from public.audit_logs
    where entity_id = current_setting('test.pending_app')::uuid
      and action = 'application.cancelled'
    order by created_at desc limit 1),
  'residency_ineligible',
  'revalidation: closure records the reason');

-- ── The gate refuses the exit and records the refusal ───────────────────────
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'security', 'role', 'authenticated')::text,
  true
) as _ \gset

select current_setting('test.pass_code') as gate_code \gset
select public.fn_gate_record(:'gate_code', 'exit')->>'result' as gate_result \gset
reset role;

select pg_temp.expect_eq(
  :'gate_result',
  'revoked',
  'revalidation: gate refuses an ineligible exit');
select pg_temp.expect_eq(
  (select l.result::text from public.gate_verification_logs l
    join public.gate_passes p on p.id = l.pass_id
    where p.application_id = current_setting('test.pass_app')::uuid
    order by l.occurred_at desc limit 1),
  'revoked',
  'revalidation: refusal is logged');

-- ── Issuance refuses an approved application without an eligible residency ───
update public.profiles set residency = null
 where id = :'studentHostel';

insert into public.gate_pass_applications (
  id, student_id, department_id, reason, departure_at, expected_return_at,
  explanation, status, submitted_at, decided_at
) values (
  '00000000-0000-0000-0000-00000000ed01',
  '00000000-0000-0000-0000-000000000007',
  :'deptCse', 'personal', now() + interval '1 hour', now() + interval '5 hours',
  '0033 issue refusal probe', 'approved', now(), now()
);

select pg_temp.expect_error(
  $q$select public.fn_issue_pass('00000000-0000-0000-0000-00000000ed01')$q$,
  'The applicant is no longer eligible for a gate pass — correct their residency or reject the application',
  'revalidation: issuance blocked');

-- ── Defence in depth: the gate itself refuses a live pass whose holder is
-- ineligible. A direct writer (or a race with the trigger) can leave a pass
-- live, so the gate re-checks and revokes on the spot. ────────────────────────
insert into public.gate_pass_applications (
  id, student_id, department_id, reason, departure_at, expected_return_at,
  explanation, status, submitted_at, decided_at
) values (
  '00000000-0000-0000-0000-00000000ed03',
  '00000000-0000-0000-0000-000000000007',
  :'deptCse', 'personal', now() - interval '5 minutes', now() + interval '2 hours',
  '0033 gate refusal probe', 'approved', now(), now()
);

insert into public.gate_passes (
  id, application_id, token_hash, pass_code, valid_from, expires_at
) values (
  '00000000-0000-0000-0000-00000000fd03',
  '00000000-0000-0000-0000-00000000ed03',
  repeat('a', 64), 'MPGI-ED03', now() - interval '5 minutes', now() + interval '2 hours'
);

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'security', 'role', 'authenticated')::text,
  true
) as _ \gset
select public.fn_gate_record('MPGI-ED03', 'exit')->>'result' as direct_result \gset
reset role;

select pg_temp.expect_eq(
  :'direct_result',
  'revoked',
  'revalidation: gate revokes a bypassing pass');
select pg_temp.expect_eq(
  (select (revoked_at is not null)::text from public.gate_passes
    where id = '00000000-0000-0000-0000-00000000fd03'),
  'true',
  'revalidation: gate refusal revokes the pass');
select pg_temp.expect_eq(
  (select count(*)::text from public.audit_logs
    where entity_id = '00000000-0000-0000-0000-00000000fd03'
      and action = 'pass.revoked'),
  '1',
  'revalidation: gate refusal is audited');

-- ── A hosteller's pass already used for an exit survives, so the return still
--    completes even if their residency record is corrected while outside ──────
-- The round trip needs a hosteller: a day scholar's exit is already terminal
-- (0051). Restore the residency the earlier probe cleared.
update public.profiles set residency = 'hosteller'
 where id = :'studentHostel';

insert into public.gate_pass_applications (
  id, student_id, department_id, reason, departure_at, expected_return_at,
  explanation, status, submitted_at, decided_at
) values (
  '00000000-0000-0000-0000-00000000ed02',
  :'studentHostel', :'deptCse', 'personal', now() - interval '5 minutes',
  now() + interval '2 hours', '0033 exited pass probe', 'approved', now(), now()
);

select p.pass_code as exited_code
from public.fn_issue_pass('00000000-0000-0000-0000-00000000ed02') p \gset

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'security', 'role', 'authenticated')::text,
  true
) as _ \gset
select public.fn_gate_record(:'exited_code', 'exit')->>'result' as exit_result \gset
reset role;
select pg_temp.expect_eq(:'exit_result', 'valid', 'revalidation: exit recorded');

-- Clear the hosteller's residency; the pass with a valid exit stays live.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin', 'role', 'authenticated')::text,
  true
) as _ \gset
select public.fn_admin_update_user(
  p_user_id       => :'studentHostel',
  p_full_name     => 'Ravi Hosteller',
  p_role          => 'student',
  p_department_id => :'deptCse',
  p_roll_number   => '24FAKE0003',
  p_designation   => null,
  p_residency     => null
);
reset role;

select pg_temp.expect_eq(
  (select (revoked_at is null)::text from public.gate_passes
    where application_id = '00000000-0000-0000-0000-00000000ed02'),
  'true',
  'revalidation: exited pass is not revoked');

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'security', 'role', 'authenticated')::text,
  true
) as _ \gset
select public.fn_gate_record(:'exited_code', 'return')->>'result' as return_result \gset
reset role;

select pg_temp.expect_eq(:'return_result', 'valid', 'revalidation: return still completes');
select pg_temp.expect_eq(
  (select status::text from public.gate_pass_applications
    where id = '00000000-0000-0000-0000-00000000ed02'),
  'completed',
  'revalidation: trip completed after the correction');

rollback;
