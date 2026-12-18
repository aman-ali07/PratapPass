-- 0050_day_scholar_one_scan.sql ------------------------------------------------
-- Owner decision (2026-12-09): a day scholar leaves campus and comes back on
-- their own; there is no gate scan on re-entry, so the application is complete
-- the moment a valid exit is recorded. A hosteller's leave is a round trip and
-- the return scan is what closes it.
--
-- Consequences enforced here:
--   * a day scholar does not type a return time. The server fixes it at
--     departure + 24 h (the rule the UI promises), overriding any value a
--     direct RPC caller supplied. Staff and hostellers must still state theirs
--     explicitly.
--   * a day-scholar submission's stored `expected_return_at` is therefore the
--     expiry of a pass that was never used; it is kept because the column is
--     NOT NULL and because the pending-expiry sweep needs a horizon.
--
-- Body is 0042's. The chain/notification logic is unchanged; only the window
-- resolution moves ahead of the guards and gains the day-scholar branch.
create or replace function public.fn_submit_application(
  p_reason public.gate_reason,
  p_departure_at timestamptz,
  p_expected_return_at timestamptz,
  p_explanation text,
  p_docs jsonb default '[]'::jsonb,
  p_application_id uuid default null
) returns public.gate_pass_applications
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid    uuid            := (select auth.uid());
  v_role   public.user_role;
  v_eligibility text;
  v_residency public.residency;
  v_app    public.gate_pass_applications;
  v_rule   public.approval_rules%rowtype;
  v_dept   uuid;
  v_docs   jsonb;
  v_doc    jsonb;
  v_step   int;
  v_next_role text;
  v_app_id uuid            := coalesce(p_application_id, gen_random_uuid());
  v_explanation text       := btrim(coalesce(p_explanation, ''));
  v_expected_return timestamptz;
  v_doc_path   text;
  v_doc_ctype  text;
  v_doc_label  text;
  v_doc_bytes  bigint;
begin
  v_role := public.get_user_role(v_uid);
  v_eligibility := private.applicant_eligibility(v_uid);

  if v_eligibility = 'no_profile' then
    raise exception 'Sign in with a provisioned account to submit applications' using errcode = 'P0001';
  end if;
  -- Deactivation is an authorization fact, not just a GoTrue ban: a token minted
  -- before the account was suspended stays valid until it expires, so the
  -- workflow must refuse the write while the profile row says inactive.
  if v_eligibility = 'inactive' then
    raise exception 'This account has been deactivated — contact the administration' using errcode = 'P0001';
  end if;
  if v_eligibility = 'not_applicant' then
    raise exception 'Only students and teaching staff may submit applications' using errcode = 'P0001';
  end if;
  if v_eligibility = 'no_residency' then
    raise exception 'Your residency is not on file — contact the administration before applying' using errcode = 'P0001';
  end if;

  v_dept := (select department_id from public.profiles where id = v_uid);

  if v_dept is null then
    raise exception 'Your profile is missing a department assignment — contact the administration' using errcode = 'P0001';
  end if;

  -- Residency decides the window rule below and the chain rule further down.
  -- Read once here so both use the same snapshot.
  select residency into v_residency from public.profiles where id = v_uid;

  -- Window resolution. NULLs would otherwise reach the NOT NULL constraint and
  -- a reversed window the table CHECK — both surface raw Postgres text.
  if p_departure_at is null then
    raise exception 'Departure time is required' using errcode = 'P0001';
  end if;
  if p_departure_at < now() then
    raise exception 'Departure time must be in the future' using errcode = 'P0001';
  end if;

  -- A day scholar leaves and comes back without a return scan, so the trip has
  -- a fixed 24-hour horizon that the student never types. The value is computed
  -- here (not trusted from the caller) to keep the rule in one authority.
  if v_role = 'student' and v_residency = 'day_scholar' then
    v_expected_return := p_departure_at + interval '24 hours';
  else
    if p_expected_return_at is null then
      raise exception 'Expected return time is required' using errcode = 'P0001';
    end if;
    if p_expected_return_at <= p_departure_at then
      raise exception 'Expected return must be after departure' using errcode = 'P0001';
    end if;
    v_expected_return := p_expected_return_at;
  end if;

  -- Mirror of `applicationSchema`: trim, then 3–2000 characters. The stored
  -- value is the trimmed one, so the app and a direct RPC caller can never
  -- disagree about what the row contains.
  if char_length(v_explanation) < 3 or char_length(v_explanation) > 2000 then
    raise exception 'Explanation must be 3–2000 characters' using errcode = 'P0001';
  end if;

  -- Rules lookup: department-specific rule wins over the global default.
  select * into v_rule
  from public.approval_rules r
  where r.reason = p_reason
    and (r.department_id = v_dept or r.department_id is null)
  order by r.department_id nulls last   -- non-null (department) row first
  limit 1;
  if not found then
    raise exception 'No approval rule is configured for this request type — contact the administration' using errcode = 'P0001';
  end if;

  -- Document metadata is validated here rather than at the table, because a
  -- CHECK failure reaches the browser as a constraint name. NULL means "no
  -- documents"; anything that is not an array is a malformed request (it used
  -- to be silently ignored when the rule did not require a document).
  if p_docs is not null and jsonb_typeof(p_docs) is distinct from 'array' then
    raise exception 'Malformed document metadata' using errcode = 'P0001';
  end if;
  v_docs := coalesce(p_docs, '[]'::jsonb);

  for v_doc in select * from jsonb_array_elements(v_docs) loop
    if jsonb_typeof(v_doc) is distinct from 'object' then
      raise exception 'Malformed document metadata' using errcode = 'P0001';
    end if;

    v_doc_path  := btrim(coalesce(v_doc ->> 'storage_path', ''));
    v_doc_ctype := coalesce(v_doc ->> 'content_type', '');
    v_doc_label := btrim(coalesce(v_doc ->> 'label', ''));

    -- Sequential guards (not one big OR): SQL does not promise short-circuit
    -- evaluation, so the bigint cast below must never be reached with "abc".
    if char_length(v_doc_path) = 0 or char_length(v_doc_path) > 512 then
      raise exception 'Malformed document metadata' using errcode = 'P0001';
    end if;
    if v_doc_path !~ '^[A-Za-z0-9][A-Za-z0-9._/-]*$'
       or v_doc_path ~ '(^|/)\.\.(/|$)'
       or v_doc_path ~ '//'
       or right(v_doc_path, 1) = '/' then
      raise exception 'Malformed document metadata' using errcode = 'P0001';
    end if;
    if v_doc_ctype not in ('application/pdf', 'image/jpeg', 'image/png') then
      raise exception 'Malformed document metadata' using errcode = 'P0001';
    end if;
    if char_length(v_doc_label) = 0 or char_length(v_doc_label) > 100 then
      raise exception 'Malformed document metadata' using errcode = 'P0001';
    end if;
    if coalesce(v_doc ->> 'byte_size', '') !~ '^[0-9]{1,8}$' then
      raise exception 'Malformed document metadata' using errcode = 'P0001';
    end if;
    v_doc_bytes := (v_doc ->> 'byte_size')::bigint;
    if v_doc_bytes < 1 or v_doc_bytes > 4194304 then
      raise exception 'Malformed document metadata' using errcode = 'P0001';
    end if;
  end loop;

  -- Duplicate paths in one payload would otherwise hit the table's unique
  -- constraint mid-insert (a raw error, and a confusing one). Compare the
  -- TRIMMED value: the insert stores `btrim(...)`, so " a.pdf" and "a.pdf" are
  -- the same object and must not slip past this check.
  if jsonb_array_length(v_docs) <> (
       select count(distinct btrim(d ->> 'storage_path'))
       from jsonb_array_elements(v_docs) d
     ) then
    raise exception 'Malformed document metadata' using errcode = 'P0001';
  end if;

  -- Medical requirement is a rule decision (admin-set), enforced at submit.
  if v_rule.requires_medical_document and jsonb_array_length(v_docs) = 0 then
    raise exception 'A medical document is required for this request type' using errcode = 'P0001';
  end if;

  -- Emergency is ALWAYS a single expedited hod step (D-007).
  if p_reason = 'emergency' then
    v_rule.chain := '["hod"]'::jsonb;
  end if;

  -- A hosteller's applicant side is the hostel, not the teaching department:
  -- one warden step, decidable by a warden or the HOD (either is enough). The
  -- admin-configured chain still applies to everyone else, including staff.
  if v_role = 'student' and p_reason <> 'emergency' and v_residency = 'hosteller' then
    v_rule.chain := '["warden"]'::jsonb;
  end if;

  -- A retried/duplicated request must not leak the PK unique violation. The
  -- nested block closes the race between the existence check and the insert.
  if exists (select 1 from public.gate_pass_applications where id = v_app_id) then
    raise exception 'This application was already submitted' using errcode = 'P0001';
  end if;

  begin
    insert into public.gate_pass_applications (
      id, student_id, department_id, reason, departure_at, expected_return_at, explanation
    ) values (
      v_app_id, v_uid, v_dept, p_reason, p_departure_at, v_expected_return, v_explanation
    ) returning * into v_app;
  exception
    when unique_violation then
      raise exception 'This application was already submitted' using errcode = 'P0001';
  end;

  -- Document metadata rows: insert whatever was provided and validated above.
  -- `medical_documents.storage_path` is globally unique (one object, one owning
  -- application); a path that already exists — another application's document —
  -- must not surface the constraint name or confirm that the path is in use, so
  -- it collapses into the same validation error as any other bad metadata.
  if jsonb_array_length(v_docs) > 0 then
    for v_doc in select * from jsonb_array_elements(v_docs) loop
      begin
        insert into public.medical_documents (
          application_id, storage_path, content_type, byte_size, label, uploaded_by
        ) values (
          v_app.id,
          btrim(v_doc ->> 'storage_path'),
          v_doc ->> 'content_type',
          (v_doc ->> 'byte_size')::bigint,
          btrim(v_doc ->> 'label'),
          v_uid
        );
      exception
        when unique_violation then
          raise exception 'Malformed document metadata' using errcode = 'P0001';
      end;
    end loop;
  end if;

  v_step := 1;
  for v_next_role in select value::text from jsonb_array_elements_text(v_rule.chain) loop
    insert into public.approval_steps (
      application_id, step_order, approver_role, department_id
    ) values (
      v_app.id, v_step, v_next_role::public.user_role, v_dept
    );
    v_step := v_step + 1;
  end loop;

  insert into public.notifications (user_id, type, title, body, application_id)
  values (
    v_uid, 'application_submitted', 'Application submitted',
    'Your gate-pass application was received and is awaiting approval.', v_app.id
  );

  -- Notify the first step's scope. A warden step is open to every warden
  -- (campus-wide) and the applicant's HOD; every other step keeps the
  -- department scope. An explicit assignee (PRD AD-3) narrows it.
  insert into public.notifications (user_id, type, title, body, application_id)
  select p.id, 'review_required', 'New application to review',
         format('%s submitted a %s gate-pass request for your approval',
                (select full_name from public.profiles where id = v_uid), p_reason),
         v_app.id
  from public.profiles p
  join lateral (
    select s.approver_role, s.assigned_to, s.department_id
    from public.approval_steps s
    where s.application_id = v_app.id and s.step_order = 1
  ) fs on true
  where (
          case
            when fs.approver_role = 'warden' then
              p.role = 'warden'
              or (p.role = 'hod' and p.department_id = fs.department_id)
            else
              p.role = fs.approver_role and p.department_id = fs.department_id
          end
        )
    and (fs.assigned_to is null or p.id = fs.assigned_to);

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (
    v_uid, 'application.submitted', 'gate_pass_applications', v_app.id,
    jsonb_build_object('reason', p_reason, 'department', v_dept, 'steps', v_step - 1,
                       'applicant_role', v_role)
  );

  return v_app;
end;
$function$;

revoke execute on function public.fn_submit_application(
  public.gate_reason, timestamptz, timestamptz, text, jsonb, uuid
) from anon, public;
grant execute on function public.fn_submit_application(
  public.gate_reason, timestamptz, timestamptz, text, jsonb, uuid
) to authenticated;

