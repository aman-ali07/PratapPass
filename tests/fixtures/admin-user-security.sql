-- KI-013 / KI-015 / KI-016 regressions for migration 0019 and 0020.
-- Runs in one transaction and is rolled back; the demo DB is unchanged.
\set ON_ERROR_STOP on
begin;
\ir _helpers.sql
\ir _vars.sql

-- Scenario precondition: the demo admin must be the only active administrator,
-- otherwise "last active admin" cannot be exercised. A dev stack can also hold
-- a manually created or smoke-seeded admin; park any extra one for the duration
-- of this transaction (the ROLLBACK restores it, so the demo DB is unchanged).
update public.profiles
   set is_active = false
 where role = 'admin'
   and is_active
   and id <> :'admin';

select set_config('test.admin', :'admin', true) as _ \gset
select set_config('test.student_cse', :'studentCse', true) as _ \gset
select set_config('test.student_ece', :'studentEce', true) as _ \gset
select set_config('test.dept_cse', :'deptCse', true) as _ \gset

-- One stored session per target exists before any revocation runs. The local
-- stack may already hold sessions for the demo users (recorded logins), so the
-- assertions below compare against the pre-state rather than an absolute count.
insert into auth.sessions (id, user_id)
values (gen_random_uuid(), current_setting('test.student_cse')::uuid),
       (gen_random_uuid(), current_setting('test.student_ece')::uuid);

select set_config('test.cse_sessions_before',
  (select count(*)::text from auth.sessions
    where user_id = current_setting('test.student_cse')::uuid), true) as _ \gset
select set_config('test.ece_sessions_before',
  (select count(*)::text from auth.sessions
    where user_id = current_setting('test.student_ece')::uuid), true) as _ \gset

-- 1) Students cannot reach the admin account/session operations (0019).
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset
do $$
declare
  v_student uuid := current_setting('test.student_cse')::uuid;
begin
  perform pg_temp.expect_error(
    format('select public.fn_admin_set_user_active(%L, false)', v_student),
    'Only administrators%',
    'status: non-admin refused');
  perform pg_temp.expect_error(
    format('select public.fn_admin_revoke_sessions(%L)', v_student),
    'Only administrators%',
    'sessions: non-admin refused');
end $$;

-- 2) As the admin: the console must never strand itself with no usable admin.
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin', 'role', 'authenticated')::text,
  true
) as _ \gset
do $$
declare
  v_admin uuid := current_setting('test.admin')::uuid;
begin
  perform pg_temp.expect_error(
    format('select public.fn_admin_set_user_active(%L, false)', v_admin),
    'The last active administrator cannot be deactivated%',
    'status: last active admin protected');
end $$;

-- 3) Deactivation keeps the row and its history; reactivation is symmetric.
do $$
declare
  v_student uuid := current_setting('test.student_cse')::uuid;
  v_active  boolean;
  v_count   int;
begin
  perform public.fn_admin_set_user_active(v_student, false);
  select is_active into v_active from public.profiles where id = v_student;
  perform pg_temp.expect_eq(v_active::text, 'false', 'status: student deactivated');
  select count(*) into v_count from public.audit_logs
   where action = 'admin.user_deactivated' and entity_id = v_student;
  perform pg_temp.expect_eq(v_count::text, '1', 'status: deactivation audited');

  perform public.fn_admin_set_user_active(v_student, true);
  select is_active into v_active from public.profiles where id = v_student;
  perform pg_temp.expect_eq(v_active::text, 'true', 'status: student reactivated');
  select count(*) into v_count from public.audit_logs
   where action = 'admin.user_activated' and entity_id = v_student;
  perform pg_temp.expect_eq(v_count::text, '1', 'status: activation audited');
end $$;

-- 4) Revoking sessions drops the rows the refresh flow depends on.
do $$
declare
  v_ece   uuid := current_setting('test.student_ece')::uuid;
  v_count int;
begin
  v_count := public.fn_admin_revoke_sessions(v_ece);
  perform pg_temp.expect_eq(v_count::text, current_setting('test.ece_sessions_before'),
    'sessions: every target session revoked');
  select count(*) into v_count from public.audit_logs
   where action = 'admin.user_sessions_revoked' and entity_id = v_ece;
  perform pg_temp.expect_eq(v_count::text, '1', 'sessions: revocation audited');
end $$;

reset role;
do $$
declare
  v_count int;
begin
  select count(*) into v_count from auth.sessions
   where user_id = current_setting('test.student_ece')::uuid;
  perform pg_temp.expect_eq(v_count::text, '0', 'sessions: deleted for the target only');

  select count(*) into v_count from auth.sessions
   where user_id = current_setting('test.student_cse')::uuid;
  perform pg_temp.expect_eq(v_count::text, current_setting('test.cse_sessions_before'),
    'sessions: other users untouched');
end $$;

-- 5) Rule lookups are rule-driven, department-scoped, and leak no chain (0020).
--    A CSE override with distinct values proves the override wins over the
--    global default without exposing CSE rules to another department.
update public.approval_rules
   set requires_medical_document = true,
       pass_validity_hours = 24
 where department_id = current_setting('test.dept_cse')::uuid
   and reason = 'personal';

-- Remove the global `other` rule so the unconfigured path is exercised too.
delete from public.approval_rules
 where department_id is null and reason = 'other';

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset
do $$
declare
  v_doc    boolean;
  v_hours  int;
  v_count  int;
begin
  perform pg_temp.expect_eq(
    (select count(*) from public.fn_rule_for_reason('other'))::text, '0',
    'rules: unconfigured reason returns no rule');

  select requires_medical_document, pass_validity_hours
    into v_doc, v_hours
    from public.fn_rule_for_reason('medical');
  perform pg_temp.expect_eq(v_doc::text, 'true', 'rules: global medical requires a document');
  perform pg_temp.expect_eq(v_hours::text, '12', 'rules: global medical validity');

  select requires_medical_document, pass_validity_hours
    into v_doc, v_hours
    from public.fn_rule_for_reason('personal');
  perform pg_temp.expect_eq(v_doc::text, 'true', 'rules: CSE override wins');
  perform pg_temp.expect_eq(v_hours::text, '24', 'rules: CSE override values');

  perform pg_temp.expect_error(
    $sql$select chain from public.fn_rule_for_reason('medical')$sql$,
    'column "chain" does not exist',
    'rules: approval chain never exposed');

  select count(*) into v_count
    from public.fn_student_rules() r
   where r.reason = 'personal' and r.requires_medical_document;
  perform pg_temp.expect_eq(v_count::text, '1', 'rules: form sees the CSE override');
end $$;

select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentEce', 'role', 'authenticated')::text,
  true
) as _ \gset
do $$
declare
  v_doc   boolean;
  v_count int;
begin
  select requires_medical_document into v_doc
    from public.fn_rule_for_reason('personal');
  perform pg_temp.expect_eq(v_doc::text, 'false', 'rules: ECE keeps the global personal rule');

  select count(*) into v_count
    from public.fn_student_rules() r
   where r.reason = 'personal' and r.requires_medical_document;
  perform pg_temp.expect_eq(v_count::text, '0', 'rules: ECE never sees the CSE override');
end $$;

rollback;
