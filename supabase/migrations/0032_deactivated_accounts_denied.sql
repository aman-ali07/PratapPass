-- 0032 (T-16 follow-up): deactivating an account revokes authorization now.
--
-- Authentication and authorization are separate concerns. A GoTrue ban stops
-- new sessions, but a JWT minted before the ban remains cryptographically valid
-- until it expires. Authorization therefore cannot be an artifact of login: it
-- is evaluated per request from public.profiles, which this migration makes the
-- single source of truth.
--
--   * get_user_role() returns NULL when is_active is false, so every RLS policy
--     and SECURITY DEFINER guard that derives the actor from it denies a
--     deactivated account immediately.
--   * applicant_eligibility() reports 'inactive' so the workflow names the real
--     reason instead of falling through as "eligible".
--   * fn_submit_application(), fn_decide_application(), fn_gate_record() and
--     fn_provide_info() fail closed on a NULL role rather than relying on
--     `not in (...)`, which is NULL-propagating.
--
-- Reactivation is the inverse: restoring is_active restores the role on the next
-- request. No token is trusted and no session had to be revoked first.

create or replace function public.get_user_role(uid uuid)
returns public.user_role
language sql
stable
security definer
set search_path = public
as $$
  select p.role
  from public.profiles p
  where p.id = uid
    and p.is_active
$$;

-- Recreate the private helper as an active-aware eligibility oracle. The
-- existing 'no_profile' fallback stays: a deleted account has no row at all.
--
-- This migration must replay on a checkout that does not carry the unmerged
-- residency workstream (no `private.eligibility_of`, no `profiles.residency`).
-- PostgreSQL validates a SQL-language body at CREATE time, so a static call to
-- that helper would make the file fail on a clean database. The delegation is
-- therefore resolved dynamically: when the helper is present the result is
-- exactly the same as calling it, and when it is absent the pre-residency rule
-- is restored (a student is an applicant; every other active role is not).
create or replace function private.applicant_eligibility(p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_active boolean;
  v_role   public.user_role;
  v_result text;
begin
  select p.is_active, p.role into v_active, v_role
    from public.profiles p
   where p.id = p_user_id;

  if not found then
    return 'no_profile';
  end if;

  if not v_active then
    return 'inactive';
  end if;

  if exists (
       select 1
         from pg_proc pr
         join pg_namespace ns on ns.oid = pr.pronamespace
        where ns.nspname = 'private'
          and pr.proname = 'eligibility_of'
     )
     and exists (
       select 1
         from information_schema.columns c
        where c.table_schema = 'public'
          and c.table_name = 'profiles'
          and c.column_name = 'residency'
     )
  then
    execute
      'select private.eligibility_of(p.role, p.residency)
         from public.profiles p
        where p.id = $1'
      into v_result
      using p_user_id;
  end if;

  return coalesce(v_result,
                  case when v_role = 'student' then 'eligible' else 'not_applicant' end);
end;
$$;

-- Fail closed when the role is NULL. `NULL = 'admin'` is NULL, and callers that
-- write `if not is_admin()` would skip the guard; a strict boolean keeps every
-- caller correct without changing its shape.
create or replace function public.is_admin(uid uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.get_user_role(uid) = 'admin', false)
$$;

CREATE OR REPLACE FUNCTION public.fn_decide_application(p_application_id uuid, p_action text, p_remarks text DEFAULT NULL::text)
 RETURNS approval_steps
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid     uuid := (select auth.uid());
  v_role    public.user_role := public.get_user_role(v_uid);
  v_dept    uuid             := public.get_user_department(v_uid);
  v_app     public.gate_pass_applications;
  v_step    public.approval_steps;
  v_remaining int;
begin
  -- NULL-safe: an inactive account resolves to NULL (migration 0032), and
  -- `NULL not in (...)` evaluates to NULL, which would skip this guard.
  if v_role is null or v_role not in ('faculty', 'hod') then
    raise exception 'Only faculty or HOD members may decide applications' using errcode = 'P0001';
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
  if v_app.department_id is distinct from v_dept then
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

  if v_step.approver_role is distinct from v_role
     or (v_step.assigned_to is not null and v_step.assigned_to is distinct from v_uid) then
    raise exception 'You are not the assigned approver for the current step'
      using errcode = 'P0001';
  end if;

  if p_action in ('reject', 'request_info') and coalesce(p_remarks, '') = '' then
    raise exception 'Remarks are required when rejecting or requesting information'
      using errcode = 'P0001';
  end if;
  if p_remarks is not null and char_length(p_remarks) > 1000 then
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

      -- Hand off to the next step's scope.
      insert into public.notifications (user_id, type, title, body, application_id)
      select p.id, 'review_required', 'Application awaiting your approval',
             format('A gate-pass request advanced to a %s step and needs your decision', v_role),
             p_application_id
      from public.approval_steps ns, public.profiles p
      where ns.application_id = p_application_id
        and ns.step_order = v_step.step_order + 1
        and p.role = ns.approver_role
        and p.department_id = ns.department_id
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
            format('Your gate-pass request was rejected: %s', p_remarks), p_application_id);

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
            format('%s requested more information: %s', (select full_name from public.profiles where id = v_uid), p_remarks),
            p_application_id);

  else
    raise exception 'Unknown action' using errcode = 'P0001';
  end if;

  insert into public.approval_actions (application_id, step_id, actor_id, action, remarks)
  values (p_application_id, v_step.id, v_uid,
          case p_action when 'approve' then 'approve'
                        when 'reject' then 'reject'
                        else 'request_info' end,
          p_remarks);

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (
    v_uid, 'application.decided', 'gate_pass_applications', p_application_id,
    jsonb_build_object('action', p_action, 'step', v_step.step_order, 'role', v_role,
                       'remarks', p_remarks is not null)
  );

  return v_step;
end;
$function$;

CREATE OR REPLACE FUNCTION public.fn_gate_record(p_token_or_code text, p_event verification_event)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_uid   uuid   := (select auth.uid());
  v_role  public.user_role := public.get_user_role(v_uid);
  v_probe text := trim(coalesce(p_token_or_code, ''));
  v_has_hash boolean;
  v_pass public.gate_passes;
  v_applicant uuid;
  v_named jsonb;
  v_exit_ok boolean;
begin
  -- NULL-safe for deactivated accounts: see migration 0032.
  if v_role is null or v_role not in ('security', 'admin') then
    raise exception 'Only security staff may record gate events' using errcode = 'P0001';
  end if;
  if v_probe = '' then
    raise exception 'Provide the pass token or code' using errcode = 'P0001';
  end if;

  -- Does the probe look like a raw token (64 hex) or a human code (MPGI-…)?
  v_has_hash := v_probe ~ '^[0-9a-f]{64}$';

  select * into v_pass from public.gate_passes
  where (v_has_hash and token_hash = encode(digest(v_probe, 'sha256'), 'hex'))
     or (not v_has_hash
         and pass_code = upper(v_probe) and upper(v_probe) like 'MPGI-%')
  limit 1
  for update;   -- serialize concurrent scans of the same pass
  if not found then
    return jsonb_build_object('result', 'invalid_token');
  end if;

  select a.student_id into v_applicant
  from public.gate_pass_applications a
  where a.id = v_pass.application_id;

  v_named := jsonb_build_object(
    'pass_code', v_pass.pass_code,
    'holder', (select full_name from public.profiles where id = v_applicant),
    'valid_from', v_pass.valid_from,
    'expires_at', v_pass.expires_at,
    'revoked_at', v_pass.revoked_at
  );

  if v_pass.revoked_at is not null then
    v_named := jsonb_set(v_named, '{result}', '"revoked"'::jsonb);
    insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
    values (v_pass.id, v_uid, p_event, 'revoked');
    return v_named;
  end if;

  -- Defence in depth: the profile trigger retracts passes, but a direct writer
  -- or a race could still reach the gate with an ineligible holder.
  if p_event = 'exit'
     and private.applicant_eligibility(v_applicant) <> 'eligible' then
    update public.gate_passes set revoked_at = now() where id = v_pass.id;
    insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
    values (v_pass.id, v_uid, 'exit', 'revoked');
    insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
    values (v_uid, 'pass.revoked', 'gate_passes', v_pass.id,
            jsonb_build_object('reason', 'residency_ineligible',
                               'application', v_pass.application_id,
                               'code', v_pass.pass_code));
    v_named := jsonb_set(v_named, '{revoked_at}', to_jsonb(now()));
    v_named := jsonb_set(v_named, '{result}', '"revoked"'::jsonb);
    return v_named;
  end if;

  select exists (
    select 1 from public.gate_verification_logs
    where pass_id = v_pass.id and event = 'exit' and result = 'valid'
  ) into v_exit_ok;

  if p_event = 'exit' then
    if v_exit_ok then
      v_named := jsonb_set(v_named, '{result}', '"already_exited"'::jsonb);
      insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
      values (v_pass.id, v_uid, 'exit', 'already_exited');
      return v_named;
    end if;
    if now() < v_pass.valid_from or now() > v_pass.expires_at then
      v_named := jsonb_set(v_named, '{result}', '"expired"'::jsonb);
      insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
      values (v_pass.id, v_uid, 'exit', 'expired');
      return v_named;
    end if;
    v_named := jsonb_set(v_named, '{result}', '"valid"'::jsonb);
    insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
    values (v_pass.id, v_uid, 'exit', 'valid');
    return v_named;
  end if;

  if p_event = 'return' then
    if not v_exit_ok then
      -- Return without a recorded exit: guard must verify manually (§6 addendum).
      v_named := jsonb_set(v_named, '{result}', '"staff_rejected"'::jsonb);
      insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
      values (v_pass.id, v_uid, 'return', 'staff_rejected');
      return v_named;
    end if;
    if exists (
      select 1 from public.gate_verification_logs
      where pass_id = v_pass.id and event = 'return' and result = 'valid'
    ) then
      v_named := jsonb_set(v_named, '{result}', '"already_returned"'::jsonb);
      insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
      values (v_pass.id, v_uid, 'return', 'already_returned');
      return v_named;
    end if;
    -- Late returns (past expires_at) are still valid: rejecting a student who is
    -- COMING BACK would strand them at the gate and freeze the application.
    -- Strictness lives at the exit window; admins revoke if ever needed.
    v_named := jsonb_set(v_named, '{result}', '"valid"'::jsonb);
    insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
    values (v_pass.id, v_uid, 'return', 'valid');
    update public.gate_pass_applications set status = 'completed'
     where id = v_pass.application_id;
    return v_named;
  end if;

  -- p_event = 'rejection': a manual staff decision, no transition (§5).
  v_named := jsonb_set(v_named, '{result}', '"staff_rejected"'::jsonb);
  insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
  values (v_pass.id, v_uid, 'rejection', 'staff_rejected');
  return v_named;
end;
$function$;

CREATE OR REPLACE FUNCTION public.fn_provide_info(p_application_id uuid, p_text text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid  uuid := (select auth.uid());
  v_role public.user_role := public.get_user_role(v_uid);
  v_app  public.gate_pass_applications;
  v_step public.approval_steps;
begin
  -- NULL-safe for deactivated accounts: see migration 0032.
  if v_role is null or v_role not in ('student', 'faculty', 'hod') or not exists (
    select 1 from public.gate_pass_applications a
    where a.id = p_application_id and a.student_id = v_uid
  ) then
    raise exception 'Only the owning applicant may provide information' using errcode = 'P0001';
  end if;

  select * into v_app from public.gate_pass_applications
   where id = p_application_id
   for update;
  if not found then
    raise exception 'Application not found' using errcode = 'P0001';
  end if;
  if v_app.status <> 'additional_info_required' then
    raise exception 'This application is not awaiting additional information' using errcode = 'P0001';
  end if;
  if char_length(p_text) = 0 or char_length(p_text) > 2000 then
    raise exception 'Answer must be 1–2000 characters' using errcode = 'P0001';
  end if;

  select * into v_step
  from public.approval_steps s
  where s.application_id = p_application_id and s.status = 'info_requested'
  order by s.step_order
  limit 1;
  if not found then
    raise exception 'No step is waiting for information — contact the administration' using errcode = 'P0001';
  end if;

  -- Reopening the step clears the previous decision columns: the step is
  -- actionable again, and the request itself stays in approval_actions.
  update public.approval_steps
     set status = 'pending', decided_by = null, decided_at = null
   where id = v_step.id;
  update public.gate_pass_applications
     set status = 'under_review', additional_info = p_text
   where id = p_application_id;

  insert into public.approval_actions (application_id, step_id, actor_id, action, remarks)
  values (p_application_id, v_step.id, v_uid, 'provide_info', p_text);

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (v_uid, 'application.info_provided', 'gate_pass_applications', p_application_id,
          jsonb_build_object('step', v_step.step_order));

  -- Inform the paused step's approver(s) that the answer arrived.
  insert into public.notifications (user_id, type, title, body, application_id)
  select p.id, 'info_received', 'Applicant answered your request',
         'The applicant provided additional information; your step is ready again.',
         p_application_id
  from public.profiles p
  where p.role = v_step.approver_role
    and p.department_id = v_step.department_id
    and (p.id = v_step.assigned_to or v_step.assigned_to is null);
end;
$function$;

CREATE OR REPLACE FUNCTION public.fn_submit_application(p_reason gate_reason, p_departure_at timestamp with time zone, p_expected_return_at timestamp with time zone, p_explanation text, p_docs jsonb DEFAULT '[]'::jsonb, p_application_id uuid DEFAULT NULL::uuid)
 RETURNS gate_pass_applications
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid    uuid            := (select auth.uid());
  v_role   public.user_role;
  v_eligibility text;
  v_app    public.gate_pass_applications;
  v_rule   public.approval_rules%rowtype;
  v_dept   uuid;
  v_docs   jsonb;
  v_doc    jsonb;
  v_step   int;
  v_next_role text;
  v_app_id uuid            := coalesce(p_application_id, gen_random_uuid());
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
    raise exception 'Only day-scholar students and teaching staff may submit applications' using errcode = 'P0001';
  end if;
  -- The policy boundary: hosteller students are routed to their warden, and a
  -- student whose residency is unknown must not be granted a pass by default.
  if v_eligibility = 'hosteller' then
    raise exception 'Hosteller students are not eligible for gate passes' using errcode = 'P0001';
  end if;
  if v_eligibility = 'no_residency' then
    raise exception 'Your residency is not on file — contact the administration before applying' using errcode = 'P0001';
  end if;

  v_dept := (select department_id from public.profiles where id = v_uid);

  if v_dept is null then
    raise exception 'Your profile is missing a department assignment — contact the administration' using errcode = 'P0001';
  end if;

  -- Window sanity: the trip must start in the future; return must follow (the
  -- table CHECK guards the relation, this guards the past).
  if p_departure_at < now() then
    raise exception 'Departure time must be in the future' using errcode = 'P0001';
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

  -- Medical requirement is a rule decision (admin-set), enforced at submit.
  if v_rule.requires_medical_document then
    if jsonb_typeof(p_docs) is distinct from 'array' or jsonb_array_length(p_docs) = 0 then
      raise exception 'A medical document is required for this request type' using errcode = 'P0001';
    end if;
  end if;
  -- Shape-validate provided docs even when optional.
  if jsonb_typeof(p_docs) = 'array' then
    for v_doc in select * from jsonb_array_elements(p_docs) loop
      if v_doc ? 'storage_path' is not true or v_doc ? 'content_type' is not true
         or v_doc ? 'byte_size' is not true then
        raise exception 'Malformed document metadata' using errcode = 'P0001';
      end if;
    end loop;
  end if;

  -- Emergency is ALWAYS a single expedited hod step (D-007).
  if p_reason = 'emergency' then
    v_rule.chain := '["hod"]'::jsonb;
  end if;

  insert into public.gate_pass_applications (
    id, student_id, department_id, reason, departure_at, expected_return_at, explanation
  ) values (
    v_app_id, v_uid, v_dept, p_reason, p_departure_at, p_expected_return_at, p_explanation
  ) returning * into v_app;

  -- Document metadata rows: insert whatever was provided, and REQUIRE at least
  -- one when the rule demands a medical document (enforced above).
  v_docs := p_docs;
  if jsonb_typeof(v_docs) = 'array' and jsonb_array_length(v_docs) > 0 then
    for v_doc in select * from jsonb_array_elements(v_docs) loop
      insert into public.medical_documents (
        application_id, storage_path, content_type, byte_size, label, uploaded_by
      ) values (
        v_app.id,
        v_doc ->> 'storage_path',
        v_doc ->> 'content_type',
        (v_doc ->> 'byte_size')::bigint,
        v_doc ->> 'label',
        v_uid
      );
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

  -- Notify the first step's scope: every unassigned staff member of that role
  -- in the department; explicit assignees (PRD AD-3, via admin tooling) alone
  -- when an assignment exists.
  insert into public.notifications (user_id, type, title, body, application_id)
  select p.id, 'review_required', 'New application to review',
         format('%s submitted a %s gate-pass request for your approval',
                (select full_name from public.profiles where id = v_uid), p_reason),
         v_app.id
  from public.profiles p
  join lateral (
    select s.approver_role, s.assigned_to
    from public.approval_steps s
    where s.application_id = v_app.id and s.step_order = 1
  ) fs on true
  where p.role = fs.approver_role
    and p.department_id = v_dept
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
