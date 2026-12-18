-- 0032 eligibility, revised by 0042: gate passes are for students and teaching
-- staff. A hosteller is admitted and routed to a single warden step (decidable
-- by a warden OR the HOD); a student with no recorded residency and
-- non-applicant staff are still refused. Applicant-owned rows stay readable for
-- every applicant role. One transaction, rolled back — the demo database is
-- unchanged.
\set ON_ERROR_STOP on
begin;
\ir _helpers.sql
\ir _vars.sql

-- ── A day-scholar student submits and reads their own row ───────────────────
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset

select id as app_id
from public.fn_submit_application(
  'personal'::public.gate_reason,
  now() + interval '1 hour',
  now() + interval '2 hours',
  '0032 eligibility: day scholar'
) \gset

select pg_temp.expect_eq(
  (select count(*)::text from public.gate_pass_applications where id = :'app_id'),
  '1',
  'day scholar reads own application');
reset role;

-- Audit rows are admin-only (read as the seed owner, not the applicant).
select pg_temp.expect_eq(
  (select metadata ->> 'applicant_role' from public.audit_logs
    where entity_id = :'app_id' and action = 'application.submitted'),
  'student',
  'submission audit records the applicant role');

-- ── Hosteller students are admitted, with a single warden step ───────────────
update public.profiles set residency = 'hosteller'
 where id = :'studentCse';

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset

select id as hostel_app
from public.fn_submit_application(
  'personal'::public.gate_reason,
  now() + interval '1 hour',
  now() + interval '2 hours',
  '0042 eligibility: hosteller'
) \gset

select pg_temp.expect_eq(
  (select count(*)::text from public.approval_steps
    where application_id = :'hostel_app'),
  '1',
  'hosteller has exactly one approval step');
select pg_temp.expect_eq(
  (select approver_role::text from public.approval_steps
    where application_id = :'hostel_app'),
  'warden',
  'the hosteller step is the warden');
reset role;

-- ── A student with no recorded residency is refused, not defaulted ─────────
update public.profiles set residency = null
 where id = :'studentCse';

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset

select pg_temp.expect_error(
  $q$select public.fn_submit_application('personal'::public.gate_reason,
       now() + interval '1 hour', now() + interval '2 hours', 'unknown residency probe')$q$,
  'Your residency is not on file — contact the administration before applying',
  'unknown residency blocked');
reset role;

-- ── Faculty and HOD submit under their own account ─────────────────────────
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text,
  true
) as _ \gset

select id as faculty_app
from public.fn_submit_application(
  'personal'::public.gate_reason,
  now() + interval '3 hours',
  now() + interval '5 hours',
  '0032 eligibility: faculty'
) \gset

select pg_temp.expect_eq(
  (select count(*)::text from public.gate_pass_applications where id = :'faculty_app'),
  '1',
  'faculty reads own application');
select pg_temp.expect_eq(
  (select student_id::text from public.gate_pass_applications where id = :'faculty_app'),
  :'facultyCse',
  'faculty application records the applicant');
reset role;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'hodCse', 'role', 'authenticated')::text,
  true
) as _ \gset

select id as hod_app
from public.fn_submit_application(
  'emergency'::public.gate_reason,
  now() + interval '1 hour',
  now() + interval '4 hours',
  '0032 eligibility: hod'
) \gset

reset role;

select pg_temp.expect_eq(
  (select metadata ->> 'applicant_role' from public.audit_logs
    where entity_id = :'hod_app' and action = 'application.submitted'),
  'hod',
  'HOD submission audit records the applicant role');

-- ── Security and admin are not applicants ──────────────────────────────────
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'security', 'role', 'authenticated')::text,
  true
) as _ \gset

select pg_temp.expect_error(
  $q$select public.fn_submit_application('personal'::public.gate_reason,
       now() + interval '1 hour', now() + interval '2 hours', 'security probe')$q$,
  'Only students and teaching staff may submit applications',
  'security blocked');
reset role;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin', 'role', 'authenticated')::text,
  true
) as _ \gset

select pg_temp.expect_error(
  $q$select public.fn_submit_application('personal'::public.gate_reason,
       now() + interval '1 hour', now() + interval '2 hours', 'admin probe')$q$,
  'Only students and teaching staff may submit applications',
  'admin blocked');
reset role;

-- ── Admin console can correct a student's residency ────────────────────────
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin', 'role', 'authenticated')::text,
  true
) as _ \gset

select public.fn_admin_update_user(
  p_user_id       => :'studentEce',
  p_full_name     => 'Isha Test',
  p_role          => 'student',
  p_department_id => :'deptEce',
  p_roll_number   => '24FAKE0002',
  p_designation   => null,
  p_residency     => 'hosteller'
);

select pg_temp.expect_eq(
  (select residency::text from public.profiles where id = :'studentEce'),
  'hosteller',
  'admin update stores residency');
select pg_temp.expect_eq(
  (select residency::text from public.fn_admin_list_users(p_user_id => :'studentEce')),
  'hosteller',
  'admin list exposes residency');
reset role;

rollback;
