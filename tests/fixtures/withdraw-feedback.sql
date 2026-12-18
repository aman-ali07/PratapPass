-- UX S-08 + S-17(c) regression fixture: student withdraws an in-flight request,
-- and the clarity-feedback row is written once and revised in place. Everything
-- runs in one transaction and is rolled back, so the demo DB is unchanged.
\set ON_ERROR_STOP on
begin;
\ir _helpers.sql
\ir _vars.sql
\ir _submit_app.sql

-- 0052 fixed the decided-state constraint: before that, the UPDATE inside
-- fn_withdraw_application failed its own CHECK and the transition never worked.
set local role authenticated;
select public.fn_withdraw_application(current_setting('test.app_id')::uuid) as _ \gset
reset role;

do $$
declare
  v_app_id     uuid := current_setting('test.app_id')::uuid;
  v_status     text;
  v_decided_at timestamptz;
  v_count      int;
begin
  select status::text, decided_at into v_status, v_decided_at
  from public.gate_pass_applications where id = v_app_id;
  perform pg_temp.expect_eq(v_status, 'withdrawn', 'withdraw: status');
  perform pg_temp.expect_eq((v_decided_at is not null)::text, 'true', 'withdraw: decided_at set');

  select count(*) into v_count
  from public.approval_steps where application_id = v_app_id and status <> 'cancelled';
  perform pg_temp.expect_eq(v_count::text, '0', 'withdraw: no step left pending');

  select count(*) into v_count
  from public.approval_actions where application_id = v_app_id and action = 'withdraw';
  perform pg_temp.expect_eq(v_count::text, '1', 'withdraw: action recorded');

  select count(*) into v_count
  from public.notifications
  where application_id = v_app_id and title = 'Application withdrawn';
  perform pg_temp.expect_eq(v_count::text, '1', 'withdraw: student notified');

  select count(*) into v_count
  from public.audit_logs
  where entity_id = v_app_id and action = 'application.withdrawn';
  perform pg_temp.expect_eq(v_count::text, '1', 'withdraw: audit written');
end $$;

-- Refusals -------------------------------------------------------------------
set local role authenticated;

-- 1) A second withdrawal cannot ride on a terminal state.
select pg_temp.expect_error(
  format('select public.fn_withdraw_application(%L)', current_setting('test.app_id')),
  'This request can no longer be withdrawn (withdrawn)',
  'withdraw twice is refused');

-- 2) Only the owner may withdraw. Run as the other seed student, whose read of
--    the row is not even RLS-visible — the function answers by ownership first.
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentEce', 'role', 'authenticated')::text,
  true
) as _ \gset
select pg_temp.expect_error(
  format('select public.fn_withdraw_application(%L)', current_setting('test.app_id')),
  'Only the applicant may withdraw this request',
  'non-owner cannot withdraw');

-- Feedback ------------------------------------------------------------------
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset

-- 3) Feedback is bound to an application the caller owns.
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentEce', 'role', 'authenticated')::text,
  true
) as _ \gset
select pg_temp.expect_error(
  format('select public.fn_submit_ux_feedback(%L, true)', current_setting('test.app_id')),
  'Application not found',
  'feedback cannot target another student''s application');

select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset

-- 4) Length limit is the function's, not only the form's.
select pg_temp.expect_error(
  format('select public.fn_submit_ux_feedback(%L, false, %L)',
    current_setting('test.app_id'), repeat('x', 1001)),
  'Keep feedback under 1000 characters',
  'feedback over 1000 chars is refused');

-- 5) One row per (student, application, surface): answering again revises it.
select public.fn_submit_ux_feedback(current_setting('test.app_id')::uuid, false, 'too many words') as _ \gset
select public.fn_submit_ux_feedback(current_setting('test.app_id')::uuid, true, null) as _ \gset
reset role;

do $$
declare
  v_rows     int;
  v_helpful  boolean;
  v_comment  text;
begin
  select count(*) into v_rows
  from public.ux_feedback
  where application_id = current_setting('test.app_id')::uuid;
  perform pg_temp.expect_eq(v_rows::text, '1', 'feedback: one row per application');

  select helpful, comment into v_helpful, v_comment
  from public.ux_feedback
  where application_id = current_setting('test.app_id')::uuid;
  perform pg_temp.expect_eq(v_helpful::text, 'true', 'feedback: revision wins');
  perform pg_temp.expect_eq(coalesce(v_comment, '<null>'), '<null>', 'feedback: cleared comment stored as null');
end $$;

rollback;
