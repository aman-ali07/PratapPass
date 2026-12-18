-- Adversarial negative-input fixture (QA_REPORT.md §37).
--
-- Drives the SECURITY DEFINER boundary directly — exactly what a browser can
-- reach with the public anon key + its own JWT via `/rest/v1/rpc/fn_*` — and
-- asserts that malformed input is refused with product copy (P0001), that
-- nothing is written on failure, and that accepted text is stored trimmed.
-- Everything runs in ONE transaction that is rolled back, so the demo DB is
-- unchanged.
--
-- Run: psql "$DB_URL" -X -q -t -A -v ON_ERROR_STOP=1 -f tests/fixtures/adversarial-input.sql
\set ON_ERROR_STOP on
begin;
\ir _helpers.sql
\ir _vars.sql

select set_config('test.student', :'studentCse', true) as _ \gset
select set_config('test.hosteller', :'studentHostel', true) as _ \gset
select set_config('test.faculty', :'facultyCse', true) as _ \gset

-- Deterministic rules for the probes below (rolled back with the transaction).
update public.approval_rules
   set chain = '["faculty","hod"]'::jsonb, pass_validity_hours = 12
 where department_id = :'deptCse' and reason = 'personal';
update public.approval_rules
   set requires_medical_document = true
 where department_id is null and reason = 'medical';

-- ── 1. Submission: text, time and document boundaries ──────────────────────
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset

do $$
declare
  v_id    uuid;
  v_app   public.gate_pass_applications;
  v_doc   public.medical_documents;
  v_free  uuid := '00000000-0000-0000-0000-000000000a01';
  v_docid uuid := '00000000-0000-0000-0000-000000000b01';
begin
  -- Explanation: empty / whitespace / too short / too long are all refused.
  -- Before migration 0038 the first two were stored verbatim.
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', '', '[]'::jsonb)$q$,
    'Explanation must be 3–2000 characters', 'empty explanation');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', '     ', '[]'::jsonb)$q$,
    'Explanation must be 3–2000 characters', 'whitespace explanation');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'ab', '[]'::jsonb)$q$,
    'Explanation must be 3–2000 characters', 'two-character explanation');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', repeat('x', 2001), '[]'::jsonb)$q$,
    'Explanation must be 3–2000 characters', '2001-character explanation');

  -- Times: a NULL departure must not surface raw 23502 text. A NULL return is
  -- deliberately legal for a day scholar (0050 computes departure + 24h), so it
  -- is not a negative probe.
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', null, now() + interval '2 hours', 'valid explanation', '[]'::jsonb)$q$,
    'Departure time is required', 'NULL departure');

  -- The window check applies to applicants who state a return time. A day
  -- scholar never states one (0050 derives departure + 24h and overrides any
  -- supplied value), so this probe acts as the seeded hosteller and then puts
  -- the day-scholar claims back for the rest of the block.
  perform set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', current_setting('test.hosteller'),
                       'role', 'authenticated')::text,
    true);
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '2 hours', now() + interval '1 hour', 'valid explanation', '[]'::jsonb)$q$,
    'Expected return must be after departure', 'reversed window');
  perform set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', current_setting('test.student'),
                       'role', 'authenticated')::text,
    true);
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() - interval '1 hour', now() + interval '1 hour', 'valid explanation', '[]'::jsonb)$q$,
    'Departure time must be in the future', 'past departure');

  -- Document metadata: any shape the app would never send is refused even when
  -- the rule does not require a document (it used to be silently ignored), and
  -- every failure is copy rather than a constraint name.
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '{"a":1}'::jsonb)$q$,
    'Malformed document metadata', 'non-array docs');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '["x"]'::jsonb)$q$,
    'Malformed document metadata', 'non-object doc entry');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"content_type":"application/pdf","byte_size":10,"label":"x"}]'::jsonb)$q$,
    'Malformed document metadata', 'missing storage_path');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"   ","content_type":"application/pdf","byte_size":10,"label":"x"}]'::jsonb)$q$,
    'Malformed document metadata', 'blank storage_path');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"/etc/passwd","content_type":"application/pdf","byte_size":10,"label":"x"}]'::jsonb)$q$,
    'Malformed document metadata', 'absolute storage_path');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"../secret.pdf","content_type":"application/pdf","byte_size":10,"label":"x"}]'::jsonb)$q$,
    'Malformed document metadata', 'traversal storage_path');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"a//b.pdf","content_type":"application/pdf","byte_size":10,"label":"x"}]'::jsonb)$q$,
    'Malformed document metadata', 'double-slash storage_path');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"a/b/","content_type":"application/pdf","byte_size":10,"label":"x"}]'::jsonb)$q$,
    'Malformed document metadata', 'directory storage_path');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"a b.pdf","content_type":"application/pdf","byte_size":10,"label":"x"}]'::jsonb)$q$,
    'Malformed document metadata', 'space in storage_path');
  perform pg_temp.expect_error(
    format($q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"%s","content_type":"application/pdf","byte_size":10,"label":"x"}]'::jsonb)$q$, repeat('a', 513)),
    'Malformed document metadata', '513-character storage_path');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"a/b.html","content_type":"text/html","byte_size":10,"label":"x"}]'::jsonb)$q$,
    'Malformed document metadata', 'foreign content_type');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"a/b.pdf","content_type":"application/pdf","byte_size":"abc","label":"x"}]'::jsonb)$q$,
    'Malformed document metadata', 'non-numeric byte_size');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"a/b.pdf","content_type":"application/pdf","byte_size":1.5,"label":"x"}]'::jsonb)$q$,
    'Malformed document metadata', 'fractional byte_size');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"a/b.pdf","content_type":"application/pdf","byte_size":0,"label":"x"}]'::jsonb)$q$,
    'Malformed document metadata', 'zero byte_size');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"a/b.pdf","content_type":"application/pdf","byte_size":4194305,"label":"x"}]'::jsonb)$q$,
    'Malformed document metadata', 'byte_size over 4 MiB');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"a/b.pdf","content_type":"application/pdf","byte_size":10}]'::jsonb)$q$,
    'Malformed document metadata', 'missing label');
  perform pg_temp.expect_error(
    format($q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"a/b.pdf","content_type":"application/pdf","byte_size":10,"label":"%s"}]'::jsonb)$q$, repeat('x', 101)),
    'Malformed document metadata', '101-character label');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":"a/b.pdf","content_type":"application/pdf","byte_size":10,"label":"x"},{"storage_path":"a/b.pdf","content_type":"application/pdf","byte_size":10,"label":"y"}]'::jsonb)$q$,
    'Malformed document metadata', 'duplicate paths in one payload');
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('personal', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[{"storage_path":" a/b.pdf","content_type":"application/pdf","byte_size":10,"label":"x"},{"storage_path":"a/b.pdf","content_type":"application/pdf","byte_size":10,"label":"y"}]'::jsonb)$q$,
    'Malformed document metadata', 'duplicate paths that differ only by padding');

  -- The medical rule still requires a document (unchanged behaviour).
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('medical', now() + interval '1 hour', now() + interval '2 hours', 'valid explanation', '[]'::jsonb)$q$,
    'A medical document is required for this request type', 'medical rule requires a document');

  -- Boundary accept: 2000 characters after trimming, and a document whose path
  -- and label are stored trimmed.
  v_id := (public.fn_submit_application(
    'medical', now() + interval '3 hours', now() + interval '4 hours',
    '  ' || repeat('x', 2000) || '  ',
    format('[{"storage_path":"  %s/doc.pdf  ","content_type":"application/pdf","byte_size":10,"label":"  Medical document  "}]', v_docid)::jsonb
  )).id;
  select * into v_app from public.gate_pass_applications where id = v_id;
  perform pg_temp.expect_eq(char_length(v_app.explanation)::text, '2000', '2000-character explanation stored');
  perform pg_temp.expect_eq(v_app.explanation, repeat('x', 2000), 'explanation stored trimmed');
  select * into v_doc from public.medical_documents where application_id = v_id;
  perform pg_temp.expect_eq(v_doc.storage_path, v_docid::text || '/doc.pdf', 'storage_path stored trimmed');
  perform pg_temp.expect_eq(v_doc.label, 'Medical document', 'label stored trimmed');

  -- Special characters, Unicode, emoji and HTML-like text are data, never SQL;
  -- they must round-trip byte-for-byte.
  v_id := (public.fn_submit_application(
    'personal', now() + interval '5 hours', now() + interval '6 hours',
    $pl$<script>alert('x')</script> 😀 Ünïcode ''; drop table x;--$pl$,
    '[]'::jsonb
  )).id;
  select * into v_app from public.gate_pass_applications where id = v_id;
  perform pg_temp.expect_eq(
    v_app.explanation,
    $pl$<script>alert('x')</script> 😀 Ünïcode ''; drop table x;--$pl$,
    'special characters stored verbatim');

  -- A repeated application id is refused with copy, not the PK unique
  -- violation, and leaves exactly one row.
  perform public.fn_submit_application(
    'personal', now() + interval '7 hours', now() + interval '8 hours',
    'duplicate guard', '[]'::jsonb, v_free);
  perform pg_temp.expect_error(
    format($q$select public.fn_submit_application('personal', now() + interval '7 hours', now() + interval '8 hours', 'duplicate guard', '[]'::jsonb, %L)$q$, v_free),
    'This application was already submitted', 'repeated application id');
  perform pg_temp.expect_eq(
    (select count(*) from public.gate_pass_applications where id = v_free)::text,
    '1', 'repeated id wrote exactly one row');
end $$;

-- ── 2. A refused submission writes nothing (no partial transaction) ────────
reset role;
select set_config('test.before', format('%s|%s|%s|%s|%s',
  (select count(*) from public.gate_pass_applications),
  (select count(*) from public.medical_documents),
  (select count(*) from public.approval_steps),
  (select count(*) from public.notifications),
  (select count(*) from public.audit_logs)), true) as _ \gset

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text,
  true
) as _ \gset
do $$
begin
  -- The first document is valid; the second is refused. Because validation is
  -- up-front and the whole call is one statement, neither row (nor the
  -- application, steps, notifications or audit entry) may survive.
  perform pg_temp.expect_error(
    $q$select public.fn_submit_application('medical', now() + interval '9 hours', now() + interval '10 hours', 'partial transaction probe', '[{"storage_path":"partial/ok.pdf","content_type":"application/pdf","byte_size":10,"label":"ok"},{"storage_path":"partial/bad.pdf","content_type":"text/html","byte_size":10,"label":"bad"}]'::jsonb)$q$,
    'Malformed document metadata', 'partial transaction');
end $$;

reset role;
select set_config('test.after', format('%s|%s|%s|%s|%s',
  (select count(*) from public.gate_pass_applications),
  (select count(*) from public.medical_documents),
  (select count(*) from public.approval_steps),
  (select count(*) from public.notifications),
  (select count(*) from public.audit_logs)), true) as _ \gset
do $$
begin
  perform pg_temp.expect_eq(current_setting('test.after'), current_setting('test.before'),
    'refused submission wrote no rows');
end $$;

-- ── 3. Decisions: whitespace remarks, length, trimming ─────────────────────
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text, true
) as _ \gset
select id as app1 from public.fn_submit_application(
  'personal', now() + interval '11 hours', now() + interval '12 hours',
  'remarks guard: rejection') \gset
select set_config('test.app1', :'app1', true) as _ \gset
reset role;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
declare
  v_app uuid := current_setting('test.app1')::uuid;
begin
  -- A blank reason must never reach the student's inbox.
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L, %L)', v_app, 'reject', '   '),
    'Remarks are required when rejecting, escalating or requesting information', 'whitespace rejection remarks');
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L, %L)', v_app, 'reject', ''),
    'Remarks are required when rejecting, escalating or requesting information', 'empty rejection remarks');
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L, %L)', v_app, 'reject', null),
    'Remarks are required when rejecting, escalating or requesting information', 'NULL rejection remarks');
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L, %L)', v_app, 'reject', repeat('x', 1001)),
    'Remarks must fit in 1000 characters', '1001-character remarks');

  -- Accepted remarks are stored trimmed.
  perform public.fn_decide_application(v_app, 'reject', '  Laptop left in the lab  ');
end $$;
reset role;
select set_config('test.reject_remarks',
  (select remarks from public.approval_actions
    where application_id = current_setting('test.app1')::uuid and action = 'reject'), true) as _ \gset
select set_config('test.reject_body',
  (select body from public.notifications
    where application_id = current_setting('test.app1')::uuid and type = 'decision_made'), true) as _ \gset
do $$
begin
  perform pg_temp.expect_eq(current_setting('test.reject_remarks'), 'Laptop left in the lab',
    'rejection remarks stored trimmed');
  perform pg_temp.expect_eq(current_setting('test.reject_body'),
    'Your gate-pass request was rejected: Laptop left in the lab',
    'rejection notification carries the trimmed reason');
end $$;

-- Approve with whitespace remarks: allowed, stored as NULL rather than spaces.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text, true
) as _ \gset
select id as app2 from public.fn_submit_application(
  'personal', now() + interval '13 hours', now() + interval '14 hours',
  'remarks guard: approval') \gset
select set_config('test.app2', :'app2', true) as _ \gset
reset role;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform public.fn_decide_application(current_setting('test.app2')::uuid, 'approve', '   ');
end $$;
reset role;
select set_config('test.approve_remarks',
  coalesce((select remarks from public.approval_actions
    where application_id = current_setting('test.app2')::uuid and action = 'approve'), '<null>'),
  true) as _ \gset
do $$
begin
  perform pg_temp.expect_eq(current_setting('test.approve_remarks'), '<null>',
    'blank approval note stored as NULL');
end $$;

-- ── 4. provide_info: NULL / blank / length / trimming ──────────────────────
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text, true
) as _ \gset
select id as app3 from public.fn_submit_application(
  'personal', now() + interval '15 hours', now() + interval '16 hours',
  'info guard') \gset
select set_config('test.app3', :'app3', true) as _ \gset
select set_config('test.student_ece', :'studentEce', true) as _ \gset
reset role;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'facultyCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
declare
  v_app uuid := current_setting('test.app3')::uuid;
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L, %L)', v_app, 'request_info', '   '),
    'Remarks are required when rejecting, escalating or requesting information', 'whitespace info request');
  perform public.fn_decide_application(v_app, 'request_info', '  Please attach the certificate.  ');
end $$;
reset role;
select set_config('test.info_body',
  (select body from public.notifications
    where application_id = current_setting('test.app3')::uuid and type = 'info_requested'), true) as _ \gset
do $$
begin
  perform pg_temp.expect_eq(current_setting('test.info_body'),
    'Dr. Demo Faculty requested more information: Please attach the certificate.',
    'info-request notification carries the trimmed reason');
end $$;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
declare
  v_app uuid := current_setting('test.app3')::uuid;
begin
  -- NULL used to slip through because `char_length(NULL)` is NULL, writing
  -- additional_info = NULL and resuming the step.
  perform pg_temp.expect_error(
    format('select public.fn_provide_info(%L, %L)', v_app, null),
    'Answer must be 1–2000 characters', 'NULL answer');
  perform pg_temp.expect_error(
    format('select public.fn_provide_info(%L, %L)', v_app, ''),
    'Answer must be 1–2000 characters', 'empty answer');
  perform pg_temp.expect_error(
    format('select public.fn_provide_info(%L, %L)', v_app, '    '),
    'Answer must be 1–2000 characters', 'whitespace answer');
  perform pg_temp.expect_error(
    format('select public.fn_provide_info(%L, %L)', v_app, repeat('y', 2001)),
    'Answer must be 1–2000 characters', '2001-character answer');

  -- Still paused after every refusal.
  perform pg_temp.expect_eq(
    (select status::text from public.gate_pass_applications where id = v_app),
    'additional_info_required', 'refused answer leaves the application paused');

  -- 2001 → 2000 boundary, stored trimmed.
  perform public.fn_provide_info(v_app, '  ' || repeat('y', 2000) || '  ');
end $$;
reset role;
select set_config('test.answer',
  (select additional_info from public.gate_pass_applications
    where id = current_setting('test.app3')::uuid), true) as _ \gset
select set_config('test.answer_remarks',
  (select remarks from public.approval_actions
    where application_id = current_setting('test.app3')::uuid and action = 'provide_info'), true) as _ \gset
do $$
begin
  perform pg_temp.expect_eq(current_setting('test.answer'), repeat('y', 2000),
    '2000-character answer stored trimmed');
  perform pg_temp.expect_eq(current_setting('test.answer_remarks'), repeat('y', 2000),
    'answer audit row stores the same trimmed text');
  perform pg_temp.expect_eq(
    (select status::text from public.gate_pass_applications where id = current_setting('test.app3')::uuid),
    'under_review', 'accepted answer resumes the workflow');
end $$;

-- ── 5. Gate verification: garbage probes never crash or disclose ───────────
set local role anon;
select set_config('request.jwt.claims', '', true) as _ \gset
do $$
begin
  perform pg_temp.expect_eq(public.fn_gate_verify(null) ->> 'result', 'invalid_token', 'NULL gate probe');
  perform pg_temp.expect_eq(public.fn_gate_verify('') ->> 'result', 'invalid_token', 'empty gate probe');
  perform pg_temp.expect_eq(public.fn_gate_verify('   ') ->> 'result', 'invalid_token', 'whitespace gate probe');
  perform pg_temp.expect_eq(public.fn_gate_verify('not-a-pass') ->> 'result', 'invalid_token', 'garbage gate probe');
  perform pg_temp.expect_eq(public.fn_gate_verify(repeat('z', 10000)) ->> 'result', 'invalid_token', 'overlong gate probe');
  perform pg_temp.expect_eq(public.fn_gate_verify('MPGI-') ->> 'result', 'invalid_token', 'prefix-only gate probe');
  perform pg_temp.expect_eq(public.fn_gate_verify('<script>alert(1)</script>') ->> 'result', 'invalid_token', 'HTML gate probe');
end $$;

-- ── 6. Gate recording: role gate, blank probes, no log on garbage ──────────
-- Make the seeded pass's window deterministic (rolled back with everything).
-- Issue a fresh pass in-transaction so its history starts empty (the seeded
-- pass already ships an exit+return, and the log is append-only for every
-- role — deleting it is itself refused, by design). Rolled back below.
reset role;
-- Approving fires on_application_approved, which issues exactly one pass; the
-- direct fn_issue_pass call is not needed (and would be refused as a duplicate).
-- The seeded window may already be in the past, and 0054 refuses to approve an
-- overdue request, so pull it around "now" first (rolled back below).
update public.gate_pass_applications
   set departure_at = now() - interval '30 minutes',
       expected_return_at = now() + interval '1 hour'
 where id = :'appCseMedical';
update public.gate_pass_applications
   set status = 'approved', decided_at = now()
 where id = :'appCseMedical';
select pass_code as issued_code, id as issued_id
  from public.gate_passes where application_id = :'appCseMedical' \gset
select set_config('test.pass_code', :'issued_code', true) as _ \gset
select set_config('test.pass_id', :'issued_id', true) as _ \gset
-- Issuance ties validity to the application's departure window; pull it around
-- "now" so exit/return can be exercised.
update public.gate_passes
   set valid_from = now() - interval '1 hour',
       expires_at = now() + interval '1 hour'
 where id = :'issued_id';

-- A human pass code is staff-only input: the same code that a guard can read
-- must stay invisible to an anonymous visitor.
set local role anon;
select set_config('request.jwt.claims', '', true) as _ \gset
do $$
begin
  perform pg_temp.expect_eq(
    public.fn_gate_verify(current_setting('test.pass_code')) ->> 'result',
    'invalid_token', 'anon cannot resolve a valid pass code');
  perform pg_temp.expect_eq(
    public.fn_gate_verify(current_setting('test.pass_code')) ->> 'holder',
    null, 'anon gets no holder detail');
  perform pg_temp.expect_error(
    format('select public.fn_gate_record(%L, %L)', current_setting('test.pass_code'), 'exit'),
    'permission denied%', 'anon cannot record a gate event');
end $$;

-- A student is authenticated but still outside the gate scope.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_gate_record(%L, %L)', current_setting('test.pass_code'), 'exit'),
    'Only security staff may record gate events', 'student cannot record a gate event');
end $$;

-- Security: the staff role can read and record, but blank/garbage probes are
-- refused without changing the log. Counts are taken with RLS bypassed (owner
-- role) so the assertion measures the table, not the caller's row visibility.
reset role;
select set_config('test.logs_before', (select count(*)::text from public.gate_verification_logs), true) as _ \gset
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'security', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform pg_temp.expect_error(
    'select public.fn_gate_record(null, ''exit'')',
    'Provide the pass token or code', 'NULL gate record probe');
  perform pg_temp.expect_error(
    'select public.fn_gate_record(''   '', ''exit'')',
    'Provide the pass token or code', 'blank gate record probe');
  perform pg_temp.expect_eq(
    public.fn_gate_record('MPGI-000000', 'exit') ->> 'result',
    'invalid_token', 'unknown human code');
  perform pg_temp.expect_eq(
    public.fn_gate_record(repeat('a', 64), 'return') ->> 'result',
    'invalid_token', 'unknown 64-hex token');
  perform pg_temp.expect_eq(
    public.fn_gate_verify(current_setting('test.pass_code')) ->> 'result',
    'valid', 'staff can resolve the issued code');
  perform pg_temp.expect_eq(
    public.fn_gate_record(current_setting('test.pass_code'), 'return') ->> 'result',
    'staff_rejected', 'return without a recorded exit is refused');
  perform pg_temp.expect_eq(
    public.fn_gate_record(current_setting('test.pass_code'), 'exit') ->> 'result',
    'valid', 'first exit inside the window is accepted');
  perform pg_temp.expect_eq(
    public.fn_gate_record(current_setting('test.pass_code'), 'exit') ->> 'result',
    'already_exited', 'second exit is refused');
  perform pg_temp.expect_eq(
    public.fn_gate_record(current_setting('test.pass_code'), 'return') ->> 'result',
    'staff_rejected', 'a one-way pass refuses the return after the exit');
  perform pg_temp.expect_eq(
    public.fn_gate_record(current_setting('test.pass_code'), 'return') ->> 'result',
    'staff_rejected', 'repeated one-way return stays refused');
end $$;
reset role;
select set_config('test.logs_after', (select count(*)::text from public.gate_verification_logs), true) as _ \gset
do $$
begin
  -- Only the five accepted/staff-refused probes wrote rows; the four garbage
  -- probes must not have logged anything at all.
  perform pg_temp.expect_eq(
    (current_setting('test.logs_after')::int - current_setting('test.logs_before')::int)::text,
    '5', 'garbage gate probes wrote no log rows');
  perform pg_temp.expect_eq(
    (select status::text from public.gate_pass_applications
      where id = (select application_id from public.gate_passes
                   where id = current_setting('test.pass_id', true)::uuid)),
    'completed', 'a recorded return completes the application');
end $$;

-- ── 7. Admin console data entry: field, enum and rule-shape negatives ──────
reset role;
select set_config('test.departments', (select count(*)::text from public.departments), true) as _ \gset
select set_config('test.rules', (select count(*)::text from public.approval_rules), true) as _ \gset
select set_config('test.profiles', (select count(*)::text from public.profiles), true) as _ \gset
select set_config('test.dept', :'deptCse', true) as _ \gset
select set_config('test.student_id', :'studentCse', true) as _ \gset
set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  -- Departments: blank/too-short names and malformed codes.
  perform pg_temp.expect_error(
    'select public.fn_admin_create_department(''  '', ''CSE'')',
    'Department name must be 2-80 characters', 'blank department name');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_department(%L, ''CSE'')', 'A'),
    'Department name must be 2-80 characters', 'one-character department name');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_department(%L, ''CSE'')', repeat('x', 81)),
    'Department name must be 2-80 characters', '81-character department name');
  perform pg_temp.expect_error(
    'select public.fn_admin_create_department(''Civil Engineering'', ''cse!'')',
    'Department code must be 2-12 characters (A-Z, 0-9, hyphen)', 'malformed department code');
  perform pg_temp.expect_error(
    'select public.fn_admin_create_department(''Civil Engineering'', ''A'')',
    'Department code must be 2-12 characters (A-Z, 0-9, hyphen)', 'one-character department code');
  perform pg_temp.expect_error(
    'select public.fn_admin_create_department(''Civil Engineering'', ''ABCDEFGHIJKLM'')',
    'Department code must be 2-12 characters (A-Z, 0-9, hyphen)', '13-character department code');
  perform pg_temp.expect_error(
    'select public.fn_admin_create_department(''Demo CSE'', ''CSE'')',
    'A department with this name or code already exists', 'duplicate department code');

  -- Rules: chain shape, roles, repetition, validity bounds, emergency routing.
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_rule(%L, ''personal'', ''[]''::jsonb, false, 12)', current_setting('test.dept')),
    'Approval chain must have one or two steps', 'empty approval chain');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_rule(%L, ''personal'', ''["faculty","faculty"]''::jsonb, false, 12)', current_setting('test.dept')),
    'Approval chain cannot repeat a role', 'repeated approval role');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_rule(%L, ''personal'', ''["admin"]''::jsonb, false, 12)', current_setting('test.dept')),
    'Approval chain roles must be faculty or hod', 'invalid approval role');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_rule(%L, ''personal'', ''{"a":1}''::jsonb, false, 12)', current_setting('test.dept')),
    'Approval chain must be an array of roles', 'non-array approval chain');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_rule(%L, null, ''["faculty"]''::jsonb, false, 12)', current_setting('test.dept')),
    'Choose a request type', 'NULL request type');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_rule(%L, ''personal'', ''["faculty"]''::jsonb, null, 12)', current_setting('test.dept')),
    'Choose whether a medical document is required', 'NULL medical flag');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_rule(%L, ''personal'', ''["faculty"]''::jsonb, false, 0)', current_setting('test.dept')),
    'Pass validity must be between 1 and 720 hours', 'zero pass validity');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_rule(%L, ''personal'', ''["faculty"]''::jsonb, false, 721)', current_setting('test.dept')),
    'Pass validity must be between 1 and 720 hours', '721-hour pass validity');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_rule(%L, ''emergency'', ''["faculty"]''::jsonb, false, 12)', current_setting('test.dept')),
    'Emergency requests always route directly to the HOD', 'emergency chain bypass');
  perform pg_temp.expect_error(
    'select public.fn_admin_create_rule(''00000000-0000-0000-0000-0000000009ff'', ''personal'', ''["faculty"]''::jsonb, false, 12)',
    'Department not found', 'unknown department id');

  -- Users: name/roll/department requirements from normalize_user_fields.
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_user(%L, ''  '', ''student'', %L, ''DEMO24001'', null, ''day_scholar'')', current_setting('test.student_id'), current_setting('test.dept')),
    'Full name must be 2-80 characters', 'blank user name');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_user(%L, ''Demo Student'', ''student'', %L, null, null, ''day_scholar'')', current_setting('test.student_id'), current_setting('test.dept')),
    'Students need a roll number', 'student without roll number');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_user(%L, ''Demo Student'', ''student'', %L, ''a-b!'', null, ''day_scholar'')', current_setting('test.student_id'), current_setting('test.dept')),
    'Roll number must be 3-20 letters or digits', 'malformed roll number');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_user(%L, ''Demo Student'', ''student'', null, ''DEMO24001'', null, ''day_scholar'')', current_setting('test.student_id')),
    'Students need a department assignment', 'student without department');
  perform pg_temp.expect_error(
    format('select public.fn_admin_create_user(%L, ''Demo Faculty'', ''faculty'', null, null, ''Lecturer'')', current_setting('test.student_id')),
    'Faculty and HOD accounts need a department', 'faculty without department');
  perform pg_temp.expect_error(
    'select public.fn_admin_create_user(''00000000-0000-0000-0000-0000000009ff'', ''Demo User'', ''student'', ''00000000-0000-0000-0000-000000000101'', ''DEMO24001'', null, ''day_scholar'')',
    'User account not found - create the sign-in account first', 'unknown user id');
end $$;
reset role;
do $$
begin
  perform pg_temp.expect_eq(
    (select count(*)::text from public.departments), current_setting('test.departments'),
    'refused admin writes created no department');
  perform pg_temp.expect_eq(
    (select count(*)::text from public.approval_rules), current_setting('test.rules'),
    'refused admin writes created no rule');
  perform pg_temp.expect_eq(
    (select count(*)::text from public.profiles), current_setting('test.profiles'),
    'refused admin writes changed no profile');
end $$;

-- ── 8. Actor scope: wrong role / wrong owner / wrong step are refused ──────
-- The role and ownership guards run before status and payload checks, so an
-- outsider gets an authorization message instead of a leak of the target
-- row's state. None of these refusals may move the application.
reset role;
select set_config('test.app_ece', :'appEcePersonal', true) as _ \gset
select set_config('test.status_before',
  (select status::text from public.gate_pass_applications
    where id = current_setting('test.app3')::uuid), true) as _ \gset

set local role authenticated;
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', current_setting('test.student_ece'), 'role', 'authenticated')::text, true
) as _ \gset
do $$
declare
  v_app uuid := current_setting('test.app3')::uuid;
begin
  perform pg_temp.expect_error(
    format('select public.fn_provide_info(%L, %L)', v_app, 'let me in'),
    'Only the owning applicant may provide information',
    'another department''s student cannot answer this application');
end $$;

select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'hodCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L, null)',
      current_setting('test.app_ece'), 'approve'),
    'This application belongs to another department',
    'cross-department HOD cannot decide');
end $$;

-- The CSE application is back on its faculty step (the answer reopened the same
-- step). The HOD is a valid approver in this department but the wrong role for
-- this step, so the step guard must refuse rather than skip ahead. The HOD
-- claims are still active from the cross-department probe above.
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L, null)',
      current_setting('test.app3'), 'approve'),
    'You are not the assigned approver for the current step',
    'approver cannot skip the active step');
end $$;

-- A student is authenticated but never an approver.
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'studentCse', 'role', 'authenticated')::text, true
) as _ \gset
do $$
begin
  perform pg_temp.expect_error(
    format('select public.fn_decide_application(%L, %L, null)',
      current_setting('test.app3'), 'approve'),
    'Only faculty, HOD or warden members may decide applications',
    'student cannot decide an application');
end $$;
reset role;
do $$
begin
  perform pg_temp.expect_eq(
    (select status::text from public.gate_pass_applications
      where id = current_setting('test.app3')::uuid),
    current_setting('test.status_before'),
    'refused actors changed no application state');
end $$;

rollback;
