-- 0057 faculty self-registration fixture ---------------------------------------
-- One transaction, rolled back: the demo DB is unchanged.
--
-- Proves the boundary between "I typed faculty at signup" and "the roster says
-- I teach here":
--   * a self-declared faculty signup becomes an unverified applicant — no roll
--     number, no residency, no decision authority;
--   * metadata cannot mint an approver/admin role;
--   * an unverified claim is invisible to the coordinator picker and refused by
--     `fn_decide_application` before any step is even loaded;
--   * an administrator's verification turns those two things on, and nobody
--     else can grant it.
\set ON_ERROR_STOP on
begin;
\ir _helpers.sql
\ir _vars.sql

reset role;

-- 1) A faculty signup, exactly as GoTrue would write it ------------------------
\set newFaculty '00000000-0000-0000-0000-0000000000fa'
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at, raw_user_meta_data)
values (:'newFaculty'::uuid, '00000000-0000-0000-0000-000000000000'::uuid,
        'authenticated', 'authenticated', 'prof.selffaculty@pratappass.test',
        crypt('DemoPassw0rd!', gen_salt('bf'))::text, now(), now(), now(),
        jsonb_build_object(
          'role', 'faculty',
          'full_name', 'Prof. Self Registered',
          'department_id', :'deptCse'
        ));

select pg_temp.expect_eq(
  (select role::text from public.profiles where id = :'newFaculty'),
  'faculty', 'self-declared faculty keeps the applicant role');
select pg_temp.expect_eq(
  (select coalesce(is_verified::text, 'null') from public.profiles where id = :'newFaculty'),
  'false', 'self-declared faculty starts unverified');
select pg_temp.expect_eq(
  (select coalesce(roll_number, '<null>') from public.profiles where id = :'newFaculty'),
  '<null>', 'a faculty signup does not invent a roll number');
select pg_temp.expect_eq(
  (select coalesce(residency::text, '<null>') from public.profiles where id = :'newFaculty'),
  '<null>', 'a faculty signup carries no student residency');

-- An admin-provisioned account stays verified: the default is not a regression.
select pg_temp.expect_eq(
  (select is_verified::text from public.profiles where id = :'facultyCse'),
  'true', 'existing faculty rows keep full authority');

-- 2) Metadata cannot escalate past the applicant role --------------------------
\set newAdmin '00000000-0000-0000-0000-0000000000fb'
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at, raw_user_meta_data)
values (:'newAdmin'::uuid, '00000000-0000-0000-0000-000000000000'::uuid,
        'authenticated', 'authenticated', 'self.appointed.admin@pratappass.test',
        crypt('DemoPassw0rd!', gen_salt('bf'))::text, now(), now(), now(),
        '{"role":"admin","full_name":"Self Appointed Admin","department_id":"00000000-0000-0000-0000-000000000101"}'::jsonb);

select pg_temp.expect_eq(
  (select role::text from public.profiles where id = :'newAdmin'),
  'student', 'metadata role=admin degrades to student');

\set newHod '00000000-0000-0000-0000-0000000000fc'
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at, raw_user_meta_data)
values (:'newHod'::uuid, '00000000-0000-0000-0000-000000000000'::uuid,
        'authenticated', 'authenticated', 'self.appointed.hod@pratappass.test',
        crypt('DemoPassw0rd!', gen_salt('bf'))::text, now(), now(), now(),
        '{"role":"hod","full_name":"Self Appointed Hod","department_id":"00000000-0000-0000-0000-000000000101"}'::jsonb);

select pg_temp.expect_eq(
  (select role::text from public.profiles where id = :'newHod'),
  'student', 'metadata role=hod degrades to student');

-- 3) Unverified: invisible to the picker, refused as a decider -----------------
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset

select pg_temp.expect_eq(
  (select count(*)::text from public.fn_faculty_directory() where id = :'newFaculty'),
  '0', 'an unverified faculty claim is not offered as a coordinator');
select pg_temp.expect_eq(
  (select count(*)::text from public.fn_faculty_directory() where id = :'facultyCse'),
  '1', 'a verified faculty member is still offered');

select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'newFaculty', 'role', 'authenticated')::text,
  true
) as _ \gset

-- The bogus id is deliberate: the verification guard must fire before the
-- function loads an application, otherwise "not found" would mask it.
select pg_temp.expect_error(
  $$select * from public.fn_decide_application('00000000-0000-0000-0000-000000009999'::uuid, 'approve')$$,
  '%not verified yet%',
  'an unverified faculty member cannot decide a step');

-- And the queue read is closed too: the unverified claim sees no department
-- rows even though the department has applications.
set local role authenticated;
select pg_temp.expect_eq(
  (select count(*)::text from public.gate_pass_applications),
  '0', 'an unverified faculty claim reads no department applications');

-- 4) Only an administrator may verify ----------------------------------------
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'newFaculty', 'role', 'authenticated')::text,
  true
) as _ \gset

select pg_temp.expect_error(
  format($$select public.fn_admin_set_user_verified(%L::uuid, true)$$, :'newFaculty'),
  '%Only administrators may verify staff accounts%',
  'a faculty member cannot verify themselves');

-- 5) The administrator's verification turns authority on ----------------------
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin', 'role', 'authenticated')::text,
  true
) as _ \gset

select pg_temp.expect_error(
  format($$select public.fn_admin_set_user_verified(%L::uuid, true)$$, :'studentCse'),
  '%Only a faculty claim carries a verification flag%',
  'verification only applies to a faculty claim');

select pg_temp.expect_eq(
  (select public.fn_admin_set_user_verified(:'newFaculty'::uuid, true)) ->> 'changed',
  'true', 'the administrator verifies the faculty claim');
select pg_temp.expect_eq(
  (select is_verified::text from public.profiles where id = :'newFaculty'),
  'true', 'the flag is now set');

select pg_temp.expect_eq(
  (select count(*)::text from public.audit_logs
    where action = 'user.verification_changed'
      and entity_id = :'newFaculty'),
  '1', 'the verification is audited');

-- Verified: the picker offers them, and a decision now gets past the
-- verification guard (it stops at the bogus application instead).
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset
select pg_temp.expect_eq(
  (select count(*)::text from public.fn_faculty_directory() where id = :'newFaculty'),
  '1', 'a verified faculty member is offered as a coordinator');

select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'newFaculty', 'role', 'authenticated')::text,
  true
) as _ \gset
select pg_temp.expect_error(
  $$select * from public.fn_decide_application('00000000-0000-0000-0000-000000009999'::uuid, 'approve')$$,
  '%Application not found%',
  'verification is what the guard was blocking');

rollback;
