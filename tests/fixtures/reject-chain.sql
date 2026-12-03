-- KI-019 regression: rejecting at the first step of a two-step chain cancels the
-- steps the chain never reached, so the later approver's queue has no dead row.
-- Runs in one transaction and is rolled back; the demo DB is unchanged.
\set ON_ERROR_STOP on
begin;
\ir _helpers.sql
\ir _vars.sql
\ir _submit_app.sql

-- Faculty rejects the fresh CSE `personal` chain at step 1 (faculty → HOD).
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text,
  true
) as _ \gset
select public.fn_decide_application(
  current_setting('test.app_id')::uuid, 'reject', 'Missing supporting note'
) as _ \gset
reset role;

do $$
declare
  v_app_id      uuid := current_setting('test.app_id')::uuid;
  v_status      text;
  v_decided_by  uuid;
  v_decided_at  timestamptz;
  v_count       int;
begin
  select status::text into v_status
    from public.gate_pass_applications where id = v_app_id;
  perform pg_temp.expect_eq(v_status, 'rejected', 'reject: application status');

  select status::text, decided_by, decided_at
    into v_status, v_decided_by, v_decided_at
    from public.approval_steps where application_id = v_app_id and step_order = 1;
  perform pg_temp.expect_eq(v_status, 'rejected', 'reject: active step rejected');
  perform pg_temp.expect_eq((v_decided_by is not null)::text, 'true',
    'reject: active step records its actor');

  select status::text, decided_by, decided_at
    into v_status, v_decided_by, v_decided_at
    from public.approval_steps where application_id = v_app_id and step_order = 2;
  perform pg_temp.expect_eq(v_status, 'cancelled', 'reject: later step cancelled');
  perform pg_temp.expect_eq((v_decided_by is null)::text, 'true',
    'reject: cancelled step has no actor');
  perform pg_temp.expect_eq((v_decided_at is null)::text, 'true',
    'reject: cancelled step has no decision time');

  select count(*) into v_count from public.approval_steps
   where application_id = v_app_id and status = 'pending';
  perform pg_temp.expect_eq(v_count::text, '0', 'reject: no pending step remains');

  select count(*) into v_count from public.approval_steps
   where application_id = v_app_id and status = 'cancelled';
  perform pg_temp.expect_eq(v_count::text, '1', 'reject: exactly one cancelled step');

  select count(*) into v_count from public.approval_actions
   where application_id = v_app_id;
  perform pg_temp.expect_eq(v_count::text, '1',
    'reject: history records only the real decision');
end $$;

-- The HOD, who would have been step 2, gets no queue row and no decision path.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'hodCse', 'role', 'authenticated')::text,
  true
) as _ \gset
do $$
declare
  v_app_id uuid := current_setting('test.app_id')::uuid;
  v_count  int;
begin
  -- Same predicate the queue page uses: pending steps visible to the viewer.
  select count(*) into v_count
    from public.approval_steps
   where application_id = v_app_id and status = 'pending';
  perform pg_temp.expect_eq(v_count::text, '0', 'queue: HOD has no pending row');

  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L)', v_app_id, 'approve'),
    'This application is not awaiting a decision (rejected)',
    'queue: HOD decision refused');
end $$;

rollback;
