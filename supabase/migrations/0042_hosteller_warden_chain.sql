-- 0042_hosteller_warden_chain.sql ---------------------------------------------
-- S-02 of docs/ux/UX_STRATEGY.md (owner decisions C-2/C-3, see
-- docs/ux/PROJECT_UNDERSTANDING.md §9): hosteller students are legitimate
-- applicants. Their request is one `warden` step that EITHER a warden OR the
-- applicant's HOD may decide — whoever acts first. Day scholars keep the
-- admin-configured Faculty → HOD chain; emergency keeps its expedited HOD step.
--
-- The role label itself is in 0041 (an enum value must be committed before it
-- is used). This file changes the chain builder, the decision guard, and the
-- row scopes that let a warden see the hosteller requests they decide.
--
-- Warden is campus-wide (no department): one warden account can serve every
-- hostel. Per-hostel scoping would need a hostel column on profiles and is not
-- part of this change.

-- 1) A chain step may now name the warden --------------------------------
alter table public.approval_steps
  drop constraint approval_steps_approver_role_check;

alter table public.approval_steps
  add constraint approval_steps_approver_role_check
  check (approver_role in ('faculty', 'hod', 'warden'));

-- 2) Eligibility: a hosteller is a legitimate applicant -------------------
-- The classifier keeps its other outcomes (inactive is layered on top by
-- `applicant_eligibility`, 0037) so every caller of `= 'eligible'` — issuance,
-- the gate exit, the retraction trigger — treats hostellers exactly like day
-- scholars. There is no longer a 'hosteller' outcome.
create or replace function private.eligibility_of(
  p_role      public.user_role,
  p_residency public.residency
) returns text
language sql immutable
as $$
  select case
    when p_role is null then 'no_profile'
    when p_role in ('faculty', 'hod') then 'eligible'
    when p_role = 'student' and p_residency in ('day_scholar', 'hosteller') then 'eligible'
    when p_role = 'student' then 'no_residency'
    else 'not_applicant'
  end
$$;

revoke execute on function private.eligibility_of(public.user_role, public.residency)
  from public, anon, authenticated;

-- 3) Submission: hosteller chain + first-step notification scope ----------
-- Body is 0038's (validation hardening). Only the two policy blocks and the
-- notification scope change:
--   * `hosteller` is no longer refused;
--   * a hosteller's chain is replaced by one `warden` step (emergency keeps
--     its HOD override);
--   * a warden step notifies every warden (campus-wide) and the applicant's
--     HOD — both may decide it, so both must see it.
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

  -- Window sanity. NULLs would otherwise reach the NOT NULL constraint and a
  -- reversed window the table CHECK — both surface raw Postgres text.
  if p_departure_at is null or p_expected_return_at is null then
    raise exception 'Departure and expected return times are required' using errcode = 'P0001';
  end if;
  if p_expected_return_at <= p_departure_at then
    raise exception 'Expected return must be after departure' using errcode = 'P0001';
  end if;
  if p_departure_at < now() then
    raise exception 'Departure time must be in the future' using errcode = 'P0001';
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
  if v_role = 'student' and p_reason <> 'emergency' then
    select residency into v_residency from public.profiles where id = v_uid;
    if v_residency = 'hosteller' then
      v_rule.chain := '["warden"]'::jsonb;
    end if;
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
      v_app_id, v_uid, v_dept, p_reason, p_departure_at, p_expected_return_at, v_explanation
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

-- 4) Decision: warden-or-HOD step ---------------------------------------------
-- Body is 0038's. Changes:
--   * warden is a deciding role;
--   * a warden step accepts a warden or the applicant's HOD (department check
--     applies to the HOD, not to the campus-wide warden);
--   * the next-step notification uses the same warden-or-HOD scope.
create or replace function public.fn_decide_application(
  p_application_id uuid,
  p_action text,
  p_remarks text default null
) returns public.approval_steps
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid     uuid := (select auth.uid());
  v_role    public.user_role := public.get_user_role(v_uid);
  v_dept    uuid             := public.get_user_department(v_uid);
  v_app     public.gate_pass_applications;
  v_step    public.approval_steps;
  v_remaining int;
  -- Normalized once: whitespace-only remarks are "no remarks", and an
  -- approve's blank note is stored as NULL instead of a row of spaces.
  v_remarks text := nullif(btrim(coalesce(p_remarks, '')), '');
begin
  -- NULL-safe: an inactive account resolves to NULL (migration 0037), and
  -- `NULL not in (...)` evaluates to NULL, which would skip this guard.
  if v_role is null or v_role not in ('faculty', 'hod', 'warden') then
    raise exception 'Only faculty, HOD or warden members may decide applications' using errcode = 'P0001';
  end if;

  select * into v_app from public.gate_pass_applications
   where id = p_application_id
   for update;
  if not found then
    raise exception 'Application not found' using errcode = 'P0001';
  end if;
  if v_app.status not in ('submitted', 'under_review') then
    raise exception using message = format('This application is not awaiting a decision (%s)', v_app.status),
      errcode = 'P0001';
  end if;
  -- A warden is campus-wide: the hostel, not the teaching department, owns the
  -- decision. Every other deciding role stays inside its department.
  if v_role <> 'warden' and v_app.department_id is distinct from v_dept then
    raise exception 'This application belongs to another department' using errcode = 'P0001';
  end if;

  -- Active step = lowest pending step_order (chain order, no bypass).
  select * into v_step
  from public.approval_steps s
  where s.application_id = p_application_id and s.status = 'pending'
  order by s.step_order
  limit 1;
  if not found then
    raise exception 'No pending approval step matches this application' using errcode = 'P0001';
  end if;

  if v_step.approver_role = 'warden' then
    if v_role not in ('warden', 'hod') then
      raise exception 'This step is decided by the warden or the HOD'
        using errcode = 'P0001';
    end if;
  elsif v_step.approver_role is distinct from v_role then
    raise exception 'You are not the assigned approver for the current step'
      using errcode = 'P0001';
  end if;
  if v_step.assigned_to is not null and v_step.assigned_to is distinct from v_uid then
    raise exception 'You are not the assigned approver for the current step'
      using errcode = 'P0001';
  end if;

  -- `v_remarks` is already trimmed, so "   " is rejected exactly like "". A
  -- rejection with a blank reason must never reach the student's inbox.
  if p_action in ('reject', 'request_info') and v_remarks is null then
    raise exception 'Remarks are required when rejecting or requesting information'
      using errcode = 'P0001';
  end if;
  if v_remarks is not null and char_length(v_remarks) > 1000 then
    raise exception 'Remarks must fit in 1000 characters' using errcode = 'P0001';
  end if;

  if p_action = 'approve' then
    update public.approval_steps
       set status = 'approved', decided_by = v_uid, decided_at = now()
     where id = v_step.id
     returning * into v_step;

    select count(*) into v_remaining
    from public.approval_steps s
    where s.application_id = p_application_id and s.status = 'pending';

    if v_remaining = 0 then
      -- Final approve → app flips to `approved`; the 0006 trigger issues the pass.
      update public.gate_pass_applications
         set status = 'approved', decided_at = now()
       where id = p_application_id;
    else
      if v_app.status = 'submitted' then
        update public.gate_pass_applications set status = 'under_review' where id = p_application_id;
      end if;

      -- Hand off to the next step's scope (warden steps reach the next HOD or
      -- warden; other steps keep the department scope).
      insert into public.notifications (user_id, type, title, body, application_id)
      select p.id, 'review_required', 'Application awaiting your approval',
             format('A gate-pass request advanced to a %s step and needs your decision', v_step.approver_role),
             p_application_id
      from public.approval_steps ns, public.profiles p
      where ns.application_id = p_application_id
        and ns.step_order = v_step.step_order + 1
        and (
              case
                when ns.approver_role = 'warden' then
                  p.role = 'warden'
                  or (p.role = 'hod' and p.department_id = ns.department_id)
                else
                  p.role = ns.approver_role and p.department_id = ns.department_id
              end
            )
        and (ns.assigned_to is null or p.id = ns.assigned_to);
    end if;

  elsif p_action = 'reject' then
    update public.approval_steps
       set status = 'rejected', decided_by = v_uid, decided_at = now()
     where id = v_step.id
     returning * into v_step;

    -- KI-019: the chain ends here. Cancel the steps that were never reached so
    -- no approver is handed a queue row without a possible action.
    update public.approval_steps
       set status = 'cancelled'
     where application_id = p_application_id
       and status = 'pending';

    update public.gate_pass_applications
       set status = 'rejected', decided_at = now()
     where id = p_application_id;

    insert into public.notifications (user_id, type, title, body, application_id)
    values (v_app.student_id, 'decision_made', 'Application rejected',
            format('Your gate-pass request was rejected: %s', v_remarks), p_application_id);

  elsif p_action = 'request_info' then
    update public.approval_steps
       set status = 'info_requested', decided_by = v_uid, decided_at = now()
     where id = v_step.id
     returning * into v_step;
    update public.gate_pass_applications
       set status = 'additional_info_required'
     where id = p_application_id;

    insert into public.notifications (user_id, type, title, body, application_id)
    values (v_app.student_id, 'info_requested', 'Additional information requested',
            format('%s requested more information: %s', (select full_name from public.profiles where id = v_uid), v_remarks),
            p_application_id);

  else
    raise exception 'Unknown action' using errcode = 'P0001';
  end if;

  insert into public.approval_actions (application_id, step_id, actor_id, action, remarks)
  values (p_application_id, v_step.id, v_uid,
          case p_action when 'approve' then 'approve'
                        when 'reject' then 'reject'
                        else 'request_info' end,
          v_remarks);

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (
    v_uid, 'application.decided', 'gate_pass_applications', p_application_id,
    jsonb_build_object('action', p_action, 'step', v_step.step_order, 'role', v_role,
                       'remarks', v_remarks is not null)
  );

  return v_step;
end;
$function$;

revoke execute on function public.fn_decide_application(uuid, text, text)
  from anon, public;
grant execute on function public.fn_decide_application(uuid, text, text)
  to authenticated;

-- 5) Row scopes for the warden ------------------------------------------------
-- A warden sees the hosteller applications whose warden step they decide, the
-- applicant's name (profiles), the step/action timeline, and — because the step
-- is theirs to decide — the medical document metadata on those applications.
-- They get nothing outside that set. HODs already reach the same rows through
-- the department policies.

create policy applications_select_warden
  on public.gate_pass_applications for select to authenticated
  using (
    public.get_user_role((select auth.uid())) = 'warden'
    and exists (
      select 1 from public.approval_steps s
      where s.application_id = public.gate_pass_applications.id
        and s.approver_role = 'warden'
    )
  );

create policy documents_select_warden
  on public.medical_documents for select to authenticated
  using (
    public.get_user_role((select auth.uid())) = 'warden'
    and exists (
      select 1
      from public.gate_pass_applications a
      join public.approval_steps s on s.application_id = a.id
      -- Qualify the outer table: an unqualified `application_id` would bind to
      -- `approval_steps.application_id` inside this subquery and broaden the
      -- policy to every document on campus.
      where a.id = public.medical_documents.application_id
        and s.approver_role = 'warden'
    )
  );

create policy steps_select_warden
  on public.approval_steps for select to authenticated
  using (
    public.get_user_role((select auth.uid())) = 'warden'
    and approver_role = 'warden'
  );

create policy actions_select_warden
  on public.approval_actions for select to authenticated
  using (
    public.get_user_role((select auth.uid())) = 'warden'
    and exists (
      select 1
      from public.gate_pass_applications a
      join public.approval_steps s on s.application_id = a.id
      where a.id = public.approval_actions.application_id
        and s.approver_role = 'warden'
    )
  );

-- The queue embeds the applicant's name/roll via `student:profiles(...)`.
-- Warden sees hosteller students only — the minimum the decision needs.
create policy profiles_select_warden_hostellers
  on public.profiles for select to authenticated
  using (
    public.get_user_role((select auth.uid())) = 'warden'
    and role = 'student'
    and residency = 'hosteller'
  );
