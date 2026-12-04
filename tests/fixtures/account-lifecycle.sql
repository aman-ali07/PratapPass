-- Account lifecycle contract (migration 0031).
--
-- Three halves, all required:
--   1. a freshly provisioned account with no history can be deleted — that is
--      what the admin provisioning rollback in app/admin/users/actions.ts does;
--   2. an account that owns workflow rows (applications, approvals, gate scans,
--      uploaded documents) cannot be deleted, and the failure is the named guard
--      message rather than an arbitrary foreign-key violation;
--   3. the audit branch of the guard is real: an audit entry alone also pins the
--      account, because audit_logs.actor_id is ON DELETE RESTRICT (0014).
--
-- Runs in one transaction and is rolled back; the demo DB is unchanged. The two
-- throwaway auth users exist only inside the transaction, which is why this
-- fixture — unlike the rest of the suite — creates identities.
\set ON_ERROR_STOP on
begin;
\ir _helpers.sql
\ir _vars.sql

select set_config('test.student_cse', :'studentCse', true) as _ \gset

-- 1) Positive control: brand-new sign-in account, no history.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
  email_change, confirmation_token, recovery_token, email_change_token_new
) values (
  '00000000-0000-0000-0000-00000000f001'::uuid,
  '00000000-0000-0000-0000-000000000000'::uuid,
  'authenticated', 'authenticated',
  'delete.probe@pratappass.test',
  crypt('DemoPassw0rd!', gen_salt('bf'))::text,
  now(), now(), now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  '{"full_name":"Delete Probe"}'::jsonb,
  '', '', '', ''
);

select pg_temp.expect_eq(
  (select count(*)::text from public.profiles
    where id = '00000000-0000-0000-0000-00000000f001'),
  '1', 'fresh account is provisioned a profile');

delete from auth.users where id = '00000000-0000-0000-0000-00000000f001';

select pg_temp.expect_eq(
  (select count(*)::text from public.profiles
    where id = '00000000-0000-0000-0000-00000000f001'),
  '0', 'history-free account is deletable (provisioning rollback path)');

-- 2) Contract: the seeded student owns applications and an uploaded medical
--    document, so their sign-in account must be refused by name. Counts are
--    captured rather than hard-coded so this stays true regardless of how many
--    rows the seed happens to create for that student.
select count(*)::text as apps_before
from public.gate_pass_applications
where student_id = current_setting('test.student_cse')::uuid \gset
select count(*)::text as docs_before
from public.medical_documents
where uploaded_by = current_setting('test.student_cse')::uuid \gset

select pg_temp.expect_error(
  format('delete from auth.users where id = %L', current_setting('test.student_cse')),
  'This account has workflow history and cannot be deleted%',
  'history-bearing account is refused by the named guard');

select pg_temp.expect_eq(
  (select count(*)::text from public.profiles
    where id = current_setting('test.student_cse')::uuid),
  '1', 'refused delete leaves the profile in place');

select pg_temp.expect_eq(
  (select count(*)::text from public.gate_pass_applications
    where student_id = current_setting('test.student_cse')::uuid),
  :'apps_before', 'refused delete leaves the application history in place');

select pg_temp.expect_eq(
  (select count(*)::text from public.medical_documents
    where uploaded_by = current_setting('test.student_cse')::uuid),
  :'docs_before', 'refused delete leaves the uploaded document in place');

-- 3) Audit branch: a history-free account that is only referenced by an audit
--    entry is still pinned — the trail must keep its actor (0014 RESTRICT).
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
  email_change, confirmation_token, recovery_token, email_change_token_new
) values (
  '00000000-0000-0000-0000-00000000f002'::uuid,
  '00000000-0000-0000-0000-000000000000'::uuid,
  'authenticated', 'authenticated',
  'audit.probe@pratappass.test',
  crypt('DemoPassw0rd!', gen_salt('bf'))::text,
  now(), now(), now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  '{"full_name":"Audit Probe"}'::jsonb,
  '', '', '', ''
);

insert into public.audit_logs (actor_id, action, entity_type, entity_id)
values ('00000000-0000-0000-0000-00000000f002', 'audit.probe', 'profile',
        '00000000-0000-0000-0000-00000000f002');

select pg_temp.expect_error(
  $$delete from auth.users where id = '00000000-0000-0000-0000-00000000f002'$$,
  'This account has workflow history and cannot be deleted%',
  'an audit entry alone pins the account');

select pg_temp.expect_eq(
  (select count(*)::text from public.audit_logs
    where actor_id = '00000000-0000-0000-0000-00000000f002'),
  '1', 'refused delete leaves the audit entry in place');

rollback;
