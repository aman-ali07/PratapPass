-- Regression fixture for 0054 (overdue requests expire) and 0055 (an admin can
-- override a stuck chain). Everything runs in one transaction and is rolled
-- back, so the demo database is unchanged.
\set ON_ERROR_STOP on
begin;
\ir _helpers.sql
\ir _vars.sql
select set_config('test.admin', :'admin', true) as _ \gset

-- 1) A gate pass whose expected return has passed is dead ----------------------
-- Insert directly: fn_submit_application refuses a window in the past, and this
-- fixture needs a request that was legal when filed and is now overdue.
insert into public.gate_pass_applications
  (student_id, department_id, reason, departure_at, expected_return_at,
   explanation, status, submitted_at)
values (
  :'studentCse', :'deptCse', 'personal',
  now() - interval '2 days', now() - interval '1 day',
  'Expiry fixture — filed while legal, now overdue', 'submitted',
  now() - interval '3 days'
)
returning id as overdue_app \gset
select set_config('test.overdue_app', :'overdue_app', true) as _ \gset

insert into public.approval_steps
  (application_id, step_order, approver_role, department_id, status)
values (:'overdue_app', 1, 'faculty', :'deptCse', 'pending');

-- The faculty reviewer cannot approve it (trigger, 0054) …
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text,
  true
) as _ \gset
select pg_temp.expect_error(
  format('select public.fn_decide_application(%L, %L)', current_setting('test.overdue_app'), 'approve'),
  'This request passed its expected return time and can no longer be approved',
  'overdue: reviewer cannot approve');

-- … and neither can an administrator: an override changes who decides, never
-- when (0055 keeps the 0054 guard).
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin', 'role', 'authenticated')::text,
  true
) as _ \gset
select pg_temp.expect_error(
  format('select public.fn_admin_decide_application(%L, %L, %L)', current_setting('test.overdue_app'), 'approve', null),
  'This request passed its expected return time and can no longer be approved',
  'overdue: override cannot approve either');
reset role;

-- The sweep closes it: status expired, open step cancelled, student told,
-- audit written. A second run finds nothing (safe to re-run).
select public.fn_expire_stale_applications(500) as swept \gset
select set_config('test.swept', :'swept', true) as _ \gset
select public.fn_expire_stale_applications(500) as swept_again \gset
select set_config('test.swept_again', :'swept_again', true) as _ \gset

do $$
declare
  v_app_id uuid := current_setting('test.overdue_app')::uuid;
  v_status text;
  v_decided timestamptz;
  v_count int;
begin
  select status::text, decided_at into v_status, v_decided
  from public.gate_pass_applications where id = v_app_id;
  perform pg_temp.expect_eq(v_status, 'expired', 'sweep: status expired');
  perform pg_temp.expect_eq((v_decided is not null)::text, 'true', 'sweep: decided_at set');

  select count(*) into v_count
  from public.approval_steps where application_id = v_app_id and status <> 'cancelled';
  perform pg_temp.expect_eq(v_count::text, '0', 'sweep: no step left open');

  select count(*) into v_count
  from public.notifications
   where application_id = v_app_id and title = 'Application expired';
  perform pg_temp.expect_eq(v_count::text, '1', 'sweep: student notified');

  select count(*) into v_count
  from public.audit_logs
   where entity_id = v_app_id and action = 'application.cancelled'
     and metadata->>'reason' = 'expected_return_passed';
  perform pg_temp.expect_eq(v_count::text, '1', 'sweep: audit written');

  -- The seed database may already hold other stale requests, so the first sweep
  -- is "at least ours"; a second run must find nothing at all.
  if current_setting('test.swept')::int < 1 then
    raise exception 'ASSERT FAILED [sweep: closed our row]: swept % rows', current_setting('test.swept');
  end if;
  perform pg_temp.expect_eq(current_setting('test.swept_again'), '0', 'sweep: second run is a no-op');
end $$;

-- A reviewer may still reject an overdue request — cancellation must not stick.
insert into public.gate_pass_applications
  (student_id, department_id, reason, departure_at, expected_return_at,
   explanation, status, submitted_at)
values (
  :'studentCse', :'deptCse', 'personal',
  now() - interval '2 days', now() - interval '1 day',
  'Expiry fixture — rejected while overdue', 'submitted',
  now() - interval '3 days'
)
returning id as rejected_app \gset
select set_config('test.rejected_app', :'rejected_app', true) as _ \gset
insert into public.approval_steps
  (application_id, step_order, approver_role, department_id, status)
values (:'rejected_app', 1, 'faculty', :'deptCse', 'pending');

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text,
  true
) as _ \gset
select public.fn_decide_application(
  current_setting('test.rejected_app')::uuid, 'reject', 'Trip window has passed.'
) as _ \gset
reset role;

do $$
declare
  v_status text;
begin
  select status::text into v_status from public.gate_pass_applications
   where id = current_setting('test.rejected_app')::uuid;
  perform pg_temp.expect_eq(v_status, 'rejected', 'overdue: rejection still allowed');
end $$;

-- 2) An administrator can end a stuck chain, and it is unmistakable ------------
\ir _submit_app.sql
select set_config('test.override_app', current_setting('test.app_id'), true) as _ \gset

-- A reviewer must NOT be able to reach the override surface.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text,
  true
) as _ \gset
select pg_temp.expect_error(
  format('select public.fn_admin_decide_application(%L, %L, %L)', current_setting('test.override_app'), 'approve', null),
  'Only an administrator may override the approval chain',
  'override: non-admin refused');

-- Only approve/reject exist on this surface.
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin', 'role', 'authenticated')::text,
  true
) as _ \gset
select pg_temp.expect_error(
  format('select public.fn_admin_decide_application(%L, %L, %L)', current_setting('test.override_app'), 'escalate', 'x'),
  'An administrator may approve or reject a request',
  'override: unknown action refused');

select public.fn_admin_decide_application(
  current_setting('test.override_app')::uuid, 'approve', 'Approver left; chain cleared.'
) as _ \gset
reset role;

do $$
declare
  v_app_id uuid := current_setting('test.override_app')::uuid;
  v_status text;
  v_count int;
  v_pass public.gate_passes;
begin
  select status::text into v_status from public.gate_pass_applications where id = v_app_id;
  perform pg_temp.expect_eq(v_status, 'approved', 'override: approve ends the request');

  select count(*) into v_count
  from public.approval_steps where application_id = v_app_id and status = 'approved';
  perform pg_temp.expect_eq(v_count::text, '0', 'override: no step claims an approval');

  select count(*) into v_count
  from public.approval_steps where application_id = v_app_id and status <> 'cancelled';
  perform pg_temp.expect_eq(v_count::text, '0', 'override: every open step cancelled');

  select * into v_pass from public.gate_passes where application_id = v_app_id;
  perform pg_temp.expect_eq((v_pass.id is not null)::text, 'true', 'override: the 0006 trigger issued a pass');

  select count(*) into v_count
  from public.approval_actions
   where application_id = v_app_id and action = 'admin_override'
     and actor_id = current_setting('test.admin')::uuid;
  perform pg_temp.expect_eq(v_count::text, '1', 'override: recorded in the timeline as an override');

  select count(*) into v_count
  from public.audit_logs
   where entity_id = v_app_id and action = 'application.admin_override'
     and metadata->>'decision' = 'approve'
     and metadata->>'previous_status' in ('submitted', 'under_review')
     and (metadata->>'steps_closed')::int >= 1;
  perform pg_temp.expect_eq(v_count::text, '1', 'override: audit carries the prior state and steps closed');
end $$;

-- Reject on a second stuck request notifies the student instead of minting a pass.
\ir _submit_app.sql
select set_config('test.override_reject', current_setting('test.app_id'), true) as _ \gset

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin', 'role', 'authenticated')::text,
  true
) as _ \gset
select public.fn_admin_decide_application(
  current_setting('test.override_reject')::uuid, 'reject', 'Not eligible after review.'
) as _ \gset
reset role;

do $$
declare
  v_app_id uuid := current_setting('test.override_reject')::uuid;
  v_status text;
  v_count int;
begin
  select status::text into v_status from public.gate_pass_applications where id = v_app_id;
  perform pg_temp.expect_eq(v_status, 'rejected', 'override: reject ends the request');

  select count(*) into v_count
  from public.gate_passes where application_id = v_app_id;
  perform pg_temp.expect_eq(v_count::text, '0', 'override: reject issues no pass');

  select count(*) into v_count
  from public.notifications
   where application_id = v_app_id and title = 'Application rejected';
  perform pg_temp.expect_eq(v_count::text, '1', 'override: student told why');
end $$;

rollback;
