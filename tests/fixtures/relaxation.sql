-- 0056 attendance-relaxation fixture -------------------------------------------
-- One transaction, rolled back: the demo DB is unchanged.
--
-- Proves the whole request kind end to end:
--   * a student picks a faculty coordinator by name and the request lands on
--     that one step — no admin-configured chain decides who sees it;
--   * the assigned coordinator can read the row, its document and its history
--     even when they teach in another department (the case that motivated the
--     explicit-assignment policies);
--   * nobody else may decide it;
--   * `escalate` hands the final decision to the applicant's HOD;
--   * approving it never mints a gate pass, and the overdue rule and the
--     expiry sweep both leave it alone.
\set ON_ERROR_STOP on
begin;
\ir _helpers.sql
\ir _vars.sql
\ir _submit_app.sql

-- _submit_app leaves the session as `authenticated`; the seed identities below
-- are written as the owner.
reset role;

-- An ECE faculty member, so "the coordinator teaches elsewhere" is a real
-- identity rather than an argument. Same shape as supabase/seed.sql.
\set facultyEce '00000000-0000-0000-0000-000000000009'
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at, raw_user_meta_data)
values (:'facultyEce'::uuid, '00000000-0000-0000-0000-000000000000'::uuid,
        'authenticated', 'authenticated', 'faculty.ece@pratappass.test',
        crypt('DemoPassw0rd!', gen_salt('bf'))::text, now(), now(), now(),
        '{"full_name":"Prof. Ece Faculty"}'::jsonb)
on conflict (id) do nothing;

update public.profiles
   set role = 'faculty',
       department_id = :'deptEce',
       designation = 'Assistant Professor'
 where id = :'facultyEce';

-- 1) Submission ----------------------------------------------------------------
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset

select id as relax_app
from public.fn_submit_relaxation_request(
  now() - interval '5 days',
  now() - interval '3 days',
  'Viral fever with a doctor''s note for three days of absence.',
  :'facultyCse'::uuid,
  jsonb_build_array(jsonb_build_object(
    'storage_path', 'medical/2026/fever-note.pdf',
    'content_type', 'application/pdf',
    'byte_size', 51200,
    'label', 'Medical certificate'
  ))
) \gset

select set_config('test.relax_app', :'relax_app', true) as _ \gset
reset role;

do $$
declare
  -- Seed identities (supabase/seed.sql), repeated literally: psql does not
  -- interpolate its variables inside a dollar-quoted body.
  v_faculty_cse uuid := '00000000-0000-0000-0000-000000000003';
  v_dept_cse    uuid := '00000000-0000-0000-0000-000000000101';
  v_app   public.gate_pass_applications;
  v_step  public.approval_steps;
  v_count int;
begin
  select * into v_app from public.gate_pass_applications
   where id = current_setting('test.relax_app')::uuid;
  perform pg_temp.expect_eq(v_app.request_type::text, 'attendance_relaxation', 'submit: request type');
  perform pg_temp.expect_eq(v_app.coordinator_id::text, v_faculty_cse::text, 'submit: coordinator stored');
  perform pg_temp.expect_eq(v_app.status::text, 'submitted', 'submit: initial status');
  perform pg_temp.expect_eq(v_app.department_id::text, v_dept_cse::text, 'submit: applicant department snapshotted');

  select * into v_step from public.approval_steps
   where application_id = v_app.id;
  perform pg_temp.expect_eq(v_step.step_order::text, '1', 'submit: single step');
  perform pg_temp.expect_eq(v_step.approver_role::text, 'faculty', 'submit: step role');
  perform pg_temp.expect_eq(v_step.assigned_to::text, v_faculty_cse::text, 'submit: step assigned to the chosen coordinator');

  select count(*) into v_count from public.medical_documents where application_id = v_app.id;
  perform pg_temp.expect_eq(v_count::text, '1', 'submit: document recorded');

  select count(*) into v_count from public.gate_passes where application_id = v_app.id;
  perform pg_temp.expect_eq(v_count::text, '0', 'submit: no pass');

  select count(*) into v_count from public.notifications
   where application_id = v_app.id and type = 'review_required' and user_id = v_faculty_cse;
  perform pg_temp.expect_eq(v_count::text, '1', 'submit: coordinator notified');

  select count(*) into v_count from public.audit_logs
   where entity_id = v_app.id and action = 'application.submitted';
  perform pg_temp.expect_eq(v_count::text, '1', 'submit: audit written');
end $$;

-- 2) Only the chosen coordinator can act, and escalation needs a reason --------
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text,
  true
) as _ \gset

select pg_temp.expect_error(
  format('select public.fn_decide_application(%L, %L, %L)',
         current_setting('test.relax_app'), 'escalate', '   '),
  'Remarks are required when rejecting, escalating or requesting information',
  'escalate: blank reason refused');

-- A gate pass has no escalation path.
select pg_temp.expect_error(
  format('select public.fn_decide_application(%L, %L, %L)',
         current_setting('test.app_id'), 'escalate', 'please look'),
  'Only attendance-relaxation requests can be escalated',
  'escalate: refused for a gate pass');
reset role;

-- 3) Forward to the HOD -------------------------------------------------------
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text,
  true
) as _ \gset
select public.fn_decide_application(
  current_setting('test.relax_app')::uuid, 'escalate',
  'The note covers two of the three days — the HOD should decide.'
) as _ \gset
reset role;

do $$
declare
  v_dept_cse uuid := '00000000-0000-0000-0000-000000000101';
  v_app    public.gate_pass_applications;
  v_fac    public.approval_steps;
  v_hod    public.approval_steps;
  v_count  int;
begin
  select * into v_app from public.gate_pass_applications
   where id = current_setting('test.relax_app')::uuid;
  perform pg_temp.expect_eq(v_app.status::text, 'under_review', 'escalate: still in review');

  select * into v_fac from public.approval_steps
   where application_id = v_app.id and approver_role = 'faculty';
  perform pg_temp.expect_eq(v_fac.status::text, 'cancelled', 'escalate: coordinator step cancelled');
  perform pg_temp.expect_eq((v_fac.decided_by is null)::text, 'true', 'escalate: cancelled step carries no decider');

  select * into v_hod from public.approval_steps
   where application_id = v_app.id and approver_role = 'hod';
  perform pg_temp.expect_eq(v_hod.status::text, 'pending', 'escalate: HOD step opened');
  perform pg_temp.expect_eq(v_hod.department_id::text, v_dept_cse::text, 'escalate: HOD step scoped to the applicant''s department');

  select count(*) into v_count from public.approval_actions
   where application_id = v_app.id and action = 'escalate';
  perform pg_temp.expect_eq(v_count::text, '1', 'escalate: recorded in history');

  select count(*) into v_count from public.notifications
   where application_id = v_app.id and type = 'escalated' and user_id = '00000000-0000-0000-0000-000000000001';
  perform pg_temp.expect_eq(v_count::text, '1', 'escalate: student told');
end $$;

-- 4) The coordinator is no longer the decider --------------------------------
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text,
  true
) as _ \gset
select pg_temp.expect_error(
  format('select public.fn_decide_application(%L, %L, %L)',
         current_setting('test.relax_app'), 'approve', null),
  'You are not the assigned approver for the current step',
  'escalate: coordinator cannot decide after forwarding');
reset role;

-- 5) The HOD's decision is final and issues no pass --------------------------
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'hodCse', 'role', 'authenticated')::text,
  true
) as _ \gset
select public.fn_decide_application(
  current_setting('test.relax_app')::uuid, 'approve', 'Approved for three days.'
) as _ \gset
reset role;

do $$
declare
  v_status text;
  v_count  int;
begin
  select status::text into v_status from public.gate_pass_applications
   where id = current_setting('test.relax_app')::uuid;
  perform pg_temp.expect_eq(v_status, 'approved', 'hod: approved');

  select count(*) into v_count from public.gate_passes
   where application_id = current_setting('test.relax_app')::uuid;
  perform pg_temp.expect_eq(v_count::text, '0', 'hod: approval issued no pass');

  select count(*) into v_count from public.notifications
   where application_id = current_setting('test.relax_app')::uuid and type = 'pass_issued';
  perform pg_temp.expect_eq(v_count::text, '0', 'hod: no pass notification');

  -- Defence in depth: even a direct writer cannot mint a pass for it.
  perform pg_temp.expect_error(
    format($q$insert into public.gate_passes
               (id, application_id, token_hash, issued_at, valid_from, expires_at)
             values (gen_random_uuid(), %L, repeat('a', 64), now(), now(), now() + interval '1 hour')$q$,
           current_setting('test.relax_app')),
    'Attendance-relaxation requests do not produce a gate pass',
    'pass: direct insert refused');
end $$;

-- 6) Cross-department assignment -------------------------------------------
-- The ECE student picks the ECE faculty member; the CSE faculty member must not
-- reach it, and the assignee must — that is the whole point of AD-3.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentEce', 'role', 'authenticated')::text,
  true
) as _ \gset
select id as cross_app
from public.fn_submit_relaxation_request(
  now() - interval '2 days',
  now() - interval '1 day',
  'Migraine — clinic slip attached.',
  :'facultyEce'::uuid,
  jsonb_build_array(jsonb_build_object(
    'storage_path', 'medical/2026/migraine.jpg',
    'content_type', 'image/jpeg',
    'byte_size', 204800,
    'label', 'Clinic slip'
  ))
) \gset
select set_config('test.cross_app', :'cross_app', true) as _ \gset
reset role;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text,
  true
) as _ \gset
select pg_temp.expect_error(
  format('select public.fn_decide_application(%L, %L, %L)',
         current_setting('test.cross_app'), 'approve', null),
  'This application belongs to another department',
  'cross-dept: unrelated faculty cannot decide');
reset role;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyEce', 'role', 'authenticated')::text,
  true
) as _ \gset

-- The assignee can read the row, its document and its history across departments.
do $$
declare
  v_student_ece uuid := '00000000-0000-0000-0000-000000000002';
  v_count int;
begin
  select count(*) into v_count from public.gate_pass_applications
   where id = current_setting('test.cross_app')::uuid;
  perform pg_temp.expect_eq(v_count::text, '1', 'cross-dept: assignee reads the request');

  select count(*) into v_count from public.medical_documents
   where application_id = current_setting('test.cross_app')::uuid;
  perform pg_temp.expect_eq(v_count::text, '1', 'cross-dept: assignee reads the document');

  select count(*) into v_count from public.profiles
   where id = v_student_ece;
  perform pg_temp.expect_eq(v_count::text, '1', 'cross-dept: assignee reads the applicant name');
end $$;

select public.fn_decide_application(
  current_setting('test.cross_app')::uuid, 'approve', 'Noted.'
) as _ \gset
reset role;

do $$
declare
  v_status text;
  v_count  int;
begin
  select status::text into v_status from public.gate_pass_applications
   where id = current_setting('test.cross_app')::uuid;
  perform pg_temp.expect_eq(v_status, 'approved', 'cross-dept: assignee approved');

  select count(*) into v_count from public.gate_passes
   where application_id = current_setting('test.cross_app')::uuid;
  perform pg_temp.expect_eq(v_count::text, '0', 'cross-dept: no pass issued');
end $$;

-- 7) Input guards -----------------------------------------------------------
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset

select pg_temp.expect_error(
  format($q$select public.fn_submit_relaxation_request(
             now(), now() + interval '1 day', %L, %L, %L::jsonb)$q$,
         'No document attached.',
         :'facultyCse',
         '[]'),
  'Attach the medical document that supports this request',
  'submit: document required');

select pg_temp.expect_error(
  format($q$select public.fn_submit_relaxation_request(
             now(), now() + interval '1 day', %L, %L, %L::jsonb)$q$,
         'Sent to the HOD directly.',
         :'hodCse',
         '[{"storage_path":"medical/2026/y.pdf","content_type":"application/pdf","byte_size":1024,"label":"Note"}]'),
  'The chosen coordinator is not an active faculty member',
  'submit: HOD is not a coordinator');

select pg_temp.expect_error(
  format($q$select public.fn_submit_relaxation_request(
             now() + interval '2 days', now() + interval '1 day', %L, %L, %L::jsonb)$q$,
         'Window reversed.',
         :'facultyCse',
         '[{"storage_path":"medical/2026/z.pdf","content_type":"application/pdf","byte_size":1024,"label":"Note"}]'),
  'The absence end must be after its start',
  'submit: reversed window refused');

select pg_temp.expect_error(
  format($q$select public.fn_submit_relaxation_request(
             now(), now() + interval '1 day', %L, %L, %L::jsonb)$q$,
         'Traversal attempt.',
         :'facultyCse',
         '[{"storage_path":"medical/../../secret.pdf","content_type":"application/pdf","byte_size":1024,"label":"Note"}]'),
  'Malformed document metadata',
  'submit: traversal path refused');
reset role;

-- Faculty cannot file one: the medical document belongs to the student flow.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text,
  true
) as _ \gset
select pg_temp.expect_error(
  format($q$select public.fn_submit_relaxation_request(
             now(), now() + interval '1 day', %L, %L, %L::jsonb)$q$,
         'Faculty attempt.',
         :'facultyCse',
         '[{"storage_path":"medical/2026/f.pdf","content_type":"application/pdf","byte_size":1024,"label":"Note"}]'),
  'Only students may request attendance relaxation',
  'submit: faculty refused');
reset role;

-- 8) The overdue rule and the sweep ignore relaxation requests ----------------
-- A retroactive request is the normal case, so an absence that ended before
-- today must stay decidable, and the gate-pass sweep must not touch it.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset
select id as past_app
from public.fn_submit_relaxation_request(
  now() - interval '20 days',
  now() - interval '10 days',
  'Was hospitalised last month.',
  :'facultyCse'::uuid,
  jsonb_build_array(jsonb_build_object(
    'storage_path', 'medical/2026/discharge.pdf',
    'content_type', 'application/pdf',
    'byte_size', 40960,
    'label', 'Discharge summary'
  ))
) \gset
select set_config('test.past_app', :'past_app', true) as _ \gset
reset role;

-- The sweep is granted to service_role only; run it as the owner.
select public.fn_expire_stale_applications(500) as _ \gset

do $$
declare
  v_status text;
begin
  select status::text into v_status from public.gate_pass_applications
   where id = current_setting('test.past_app')::uuid;
  perform pg_temp.expect_eq(v_status, 'submitted', 'sweep: relaxation request left alone');
end $$;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text,
  true
) as _ \gset
select public.fn_decide_application(
  current_setting('test.past_app')::uuid, 'approve', 'Documentation accepted.'
) as _ \gset
reset role;

do $$
declare
  v_status text;
begin
  select status::text into v_status from public.gate_pass_applications
   where id = current_setting('test.past_app')::uuid;
  perform pg_temp.expect_eq(v_status, 'approved', 'overdue rule: relaxation approvable after its window');
end $$;

rollback;
