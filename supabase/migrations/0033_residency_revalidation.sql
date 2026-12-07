-- 0033_residency_revalidation.sql ----------------------------------------------
-- KI-030 (re-validation half): residency was checked only at submission. A
-- student who was a day scholar when they applied could still leave campus
-- after an admin corrected the profile to hosteller — the approved application
-- and its issued pass were never revisited.
--
-- This migration makes the policy boundary continuous:
--   1) One authoritative rule (`private.eligibility_of`) shared by submission,
--      issuance and the gate.
--   2) `fn_issue_pass` refuses to mint a pass for an applicant who is no longer
--      eligible (a final approval rolls back rather than issuing a dead pass).
--   3) `fn_gate_record` refuses an EXIT for an ineligible applicant and revokes
--      the pass on the spot (defence in depth; a return is still recorded so a
--      student who is already off campus is not stranded).
--   4) A profile trigger retracts the state as soon as residency/role becomes
--      ineligible: in-flight applications are closed (steps cancelled), and
--      issued passes that have not been used for an exit are revoked.
--
-- Passes with a valid exit are deliberately left live until the return is
-- recorded: revoking them mid-trip would block the gate from completing the
-- return, and an exited pass cannot be reused for a second exit anyway.
--
-- The roster half of KI-030 (an authoritative institutional list) is unchanged
-- and still needs an owner-supplied source; see KNOWN_ISSUES.md.

-- 1) Notification vocabulary ---------------------------------------------------
alter table public.notifications
  drop constraint notifications_type_check;

alter table public.notifications
  add constraint notifications_type_check check (type in
    ('application_submitted', 'review_required', 'decision_made',
     'info_requested', 'info_received', 'pass_issued',
     'application_closed', 'pass_revoked'));

-- 2) The single eligibility rule ----------------------------------------------
-- Pure classifier: callers supply the role + residency they already hold, so
-- the same rule serves a row being updated (OLD/NEW), a stored profile, and a
-- submission request without re-reading the table.
create or replace function private.eligibility_of(
  p_role      public.user_role,
  p_residency public.residency
) returns text
language sql immutable
as $$
  select case
    when p_role is null then 'no_profile'
    when p_role in ('faculty', 'hod') then 'eligible'
    when p_role = 'student' and p_residency = 'day_scholar' then 'eligible'
    when p_role = 'student' and p_residency = 'hosteller' then 'hosteller'
    when p_role = 'student' then 'no_residency'
    else 'not_applicant'
  end
$$;

revoke execute on function private.eligibility_of(public.user_role, public.residency)
  from public, anon, authenticated;

create or replace function private.applicant_eligibility(p_user_id uuid)
returns text
language sql stable security definer
set search_path = public
as $$
  select coalesce(
    (select private.eligibility_of(p.role, p.residency)
       from public.profiles p
      where p.id = p_user_id),
    'no_profile'
  )
$$;

revoke execute on function private.applicant_eligibility(uuid)
  from public, anon, authenticated;

-- 3) Submission uses the shared rule (messages unchanged) ----------------------
create or replace function public.fn_submit_application(
  p_reason             public.gate_reason,
  p_departure_at       timestamptz,
  p_expected_return_at timestamptz,
  p_explanation        text,
  p_docs               jsonb default '[]'::jsonb,
  p_application_id     uuid  default null
) returns public.gate_pass_applications
language plpgsql security definer volatile
set search_path = public
as $$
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
$$;

revoke execute on function public.fn_submit_application(
  gate_reason, timestamptz, timestamptz, text, jsonb, uuid
) from anon, public;
grant execute on function public.fn_submit_application(
  gate_reason, timestamptz, timestamptz, text, jsonb, uuid
) to authenticated;

-- 4) Issuance re-checks eligibility -------------------------------------------
create or replace function public.fn_issue_pass(p_application_id uuid)
returns public.gate_passes
language plpgsql security definer volatile
set search_path = public, extensions   -- pgcrypto: digest / hmac / gen_random_bytes
as $$
declare
  v_app     public.gate_pass_applications;
  v_rule    public.approval_rules%rowtype;
  v_secret  text;
  v_id      uuid := gen_random_uuid();
  v_raw     text;
  v_code    text;
  v_pass    public.gate_passes;
  v_tries   int := 0;
begin
  select * into v_app from public.gate_pass_applications where id = p_application_id;
  if not found then
    raise exception 'Application % does not exist', p_application_id using errcode = 'P0001';
  end if;
  if v_app.status is distinct from 'approved' then
    raise exception 'Passes are issued only for approved applications' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.gate_passes where application_id = p_application_id) then
    raise exception 'Pass already issued for this application' using errcode = 'P0001';
  end if;
  -- The applicant may have been corrected to hosteller while the chain ran.
  if private.applicant_eligibility(v_app.student_id) <> 'eligible' then
    raise exception 'The applicant is no longer eligible for a gate pass — correct their residency or reject the application'
      using errcode = 'P0001';
  end if;

  select value into v_secret from private.app_secrets where name = 'qr_token_secret';
  if v_secret is null then
    raise exception 'QR token secret is not configured — issuance blocked (contact the administration)'
      using errcode = 'P0001';
  end if;

  select * into v_rule
  from public.approval_rules r
  where r.reason = v_app.reason
    and (r.department_id = v_app.department_id or r.department_id is null)
  order by r.department_id nulls last
  limit 1;
  if not found then
    raise exception 'No approval rule found for this application' using errcode = 'P0001';
  end if;

  v_raw := encode(hmac(v_secret, v_id::text, 'sha256'), 'hex');

  -- Human pass code: MPGI-<6 hex>; retry on the (rare) partial-unique clash.
  loop
    v_tries := v_tries + 1;
    v_code := 'MPGI-' || upper(encode(gen_random_bytes(3), 'hex'));
    if v_tries > 10 then
      raise exception 'Could not allocate a pass code — try again' using errcode = 'P0001';
    end if;
    exit when not exists (select 1 from public.gate_passes where pass_code = v_code);
  end loop;

  insert into public.gate_passes (
    id, application_id, token_hash, pass_code,
    valid_from, expires_at
  ) values (
    v_id, p_application_id,
    encode(digest(v_raw, 'sha256'), 'hex'),
    v_code,
    v_app.departure_at,
    least(v_app.expected_return_at, v_app.departure_at + make_interval(hours => v_rule.pass_validity_hours))
  ) returning * into v_pass;

  insert into public.notifications (user_id, type, title, body, application_id)
  values (v_app.student_id, 'pass_issued', 'Gate pass issued',
          format('Your gate pass %s is ready — valid until %s', v_pass.pass_code, v_pass.expires_at),
          p_application_id);

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (null, 'pass.issued', 'gate_passes', v_pass.id,
          jsonb_build_object('application', p_application_id, 'code', v_pass.pass_code));

  return v_pass;
end;
$$;

revoke execute on function public.fn_issue_pass(uuid) from anon, authenticated, public;

-- 5) Gate re-checks eligibility for an EXIT -----------------------------------
-- A return is never refused on eligibility: a student who is already off
-- campus must be able to re-enter, and the pass will not open a second exit.
create or replace function public.fn_gate_record(
  p_token_or_code text,
  p_event         public.verification_event
) returns jsonb
language plpgsql security definer volatile
set search_path = public, extensions   -- pgcrypto: digest (token-hash compare)
as $$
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
  if v_role not in ('security', 'admin') then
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
$$;

revoke execute on function public.fn_gate_record(text, verification_event) from anon, public;
grant  execute on function public.fn_gate_record(text, verification_event) to authenticated;

-- 6) Retract state when a profile stops being eligible ------------------------
-- Runs after any role/residency edit (the admin RPC is the normal path). A
-- pass that has already recorded a valid exit is left for the return; every
-- other live pass is revoked. In-flight applications are closed so no approver
-- is left with a queue row whose final approval would fail.
create or replace function private.on_profile_eligibility_changed()
returns trigger
language plpgsql security definer volatile
set search_path = public
as $$
declare
  v_actor uuid := (select auth.uid());
  v_app   record;
  v_pass  record;
begin
  if private.eligibility_of(old.role, old.residency) = 'eligible'
     and private.eligibility_of(new.role, new.residency) <> 'eligible' then

    for v_app in
      select id
      from public.gate_pass_applications
      where student_id = new.id
        and status in ('submitted', 'under_review', 'additional_info_required')
    loop
      -- A paused info_requested step carries decision columns; a cancelled
      -- step must not (0024 decision-state check).
      update public.approval_steps
         set status = 'cancelled', decided_by = null, decided_at = null
       where application_id = v_app.id
         and status in ('pending', 'info_requested');

      update public.gate_pass_applications
         set status = 'rejected', decided_at = now()
       where id = v_app.id;

      insert into public.notifications (user_id, type, title, body, application_id)
      values (
        new.id, 'application_closed', 'Application closed',
        'Your gate-pass application was closed because your residency is no longer eligible. Contact the administration if this is incorrect.',
        v_app.id
      );

      insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
      values (
        v_actor, 'application.cancelled', 'gate_pass_applications', v_app.id,
        jsonb_build_object('reason', 'residency_ineligible',
                           'residency', new.residency, 'role', new.role)
      );
    end loop;

    for v_pass in
      select gp.id, gp.application_id, gp.pass_code
      from public.gate_passes gp
      join public.gate_pass_applications a on a.id = gp.application_id
      where a.student_id = new.id
        and gp.revoked_at is null
        and gp.expires_at > now()
        and not exists (
          select 1 from public.gate_verification_logs l
          where l.pass_id = gp.id and l.event = 'exit' and l.result = 'valid'
        )
    loop
      update public.gate_passes set revoked_at = now() where id = v_pass.id;

      insert into public.notifications (user_id, type, title, body, application_id)
      values (
        new.id, 'pass_revoked', 'Gate pass revoked',
        format('Your gate pass %s was revoked because your residency is no longer eligible.', v_pass.pass_code),
        v_pass.application_id
      );

      insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
      values (
        v_actor, 'pass.revoked', 'gate_passes', v_pass.id,
        jsonb_build_object('reason', 'residency_ineligible',
                           'application', v_pass.application_id,
                           'code', v_pass.pass_code)
      );
    end loop;
  end if;

  return new;
end;
$$;

revoke execute on function private.on_profile_eligibility_changed()
  from public, anon, authenticated;

drop trigger if exists profiles_revalidate_eligibility on public.profiles;
create trigger profiles_revalidate_eligibility
  after update of role, residency on public.profiles
  for each row
  execute function private.on_profile_eligibility_changed();
