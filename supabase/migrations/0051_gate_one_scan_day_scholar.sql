-- 0051_gate_one_scan_day_scholar.sql -------------------------------------------
-- The gate half of 0050. A day scholar (and any staff applicant) is not scanned
-- back in:
--   * a valid EXIT completes the application, so nothing is left "exited"
--     forever waiting for a return that will never be scanned;
--   * a return attempt is refused and logged as `staff_rejected` instead of
--     silently completing a trip that had no return.
-- A hosteller is unchanged: exit, then return, then complete.
--
-- `fn_gate_verify` also reports residency so the gate page can hide the return
-- action and explain the one-way pass instead of offering a dead button.
--
-- Bodies are 0036's; the only additions are the residency lookup and the two
-- branches marked "0051".

create or replace function public.fn_gate_verify(p_token_or_code text)
returns jsonb
language plpgsql security definer stable
set search_path = public, extensions
as $$
declare
  v_role       public.user_role := public.get_user_role((select auth.uid()));
  v_probe      text := trim(coalesce(p_token_or_code, ''));
  v_has_hash   boolean;
  v_pass       public.gate_passes;
  v_exit_state text;
  v_residency  public.residency;
  v_result     text;
begin
  if v_probe = '' then
    return jsonb_build_object('result', 'invalid_token');
  end if;

  v_has_hash := v_probe ~ '^[0-9a-f]{64}$';

  -- Public callers: token shape required (NULL role must fail this check —
  -- `NOT IN` alone would be NULL, i.e. pass-through, for anon).
  if not v_has_hash
     and (v_role is null or v_role not in ('security', 'admin')) then
    return jsonb_build_object('result', 'invalid_token');
  end if;

  select * into v_pass from public.gate_passes
  where (v_has_hash and token_hash = encode(digest(v_probe, 'sha256'), 'hex'))
     or (not v_has_hash
         and pass_code = upper(v_probe) and upper(v_probe) like 'MPGI-%')
  limit 1;
  if not found then
    return jsonb_build_object('result', 'invalid_token');
  end if;

  select residency into v_residency
  from public.profiles
  where id = (select a.student_id from public.gate_pass_applications a
              where a.id = v_pass.application_id);

  select case
    when exists (
      select 1 from public.gate_verification_logs
      where pass_id = v_pass.id and event = 'return' and result = 'valid'
    ) then 'returned'
    when exists (
      select 1 from public.gate_verification_logs
      where pass_id = v_pass.id and event = 'exit' and result = 'valid'
    ) then 'exited'
    else 'not_exited'
  end into v_exit_state;

  -- 0051: a non-hosteller has no return scan, so a valid exit already closed
  -- the trip. Reporting `returned` (not `exited`) keeps every consumer honest:
  -- the gate page, the anonymous classifier and the "scan next" flow all agree
  -- that this pass has nothing left to record.
  if v_exit_state = 'exited' and v_residency is distinct from 'hosteller' then
    v_exit_state := 'returned';
  end if;

  -- Scan-time classification. Event-specific refusals (already_exited on an
  -- exit attempt, staff_rejected on a return without exit) belong to
  -- fn_gate_record; the read-only view reports where the pass stands.
  -- "Before valid_from" is `not_yet_valid`, never `expired`: the window is
  -- still ahead, so the pass is not dead.
  v_result := case
    when v_pass.revoked_at is not null then 'revoked'
    when v_exit_state = 'returned' then 'already_returned'
    when v_exit_state = 'exited' then 'already_exited'
    when now() < v_pass.valid_from then 'not_yet_valid'
    when now() > v_pass.expires_at then 'expired'
    else 'valid'
  end;

  return jsonb_build_object(
    'result', v_result,
    'pass_code', v_pass.pass_code,
    'holder', (
      select p.full_name from public.profiles p
      where p.id = (select a.student_id from public.gate_pass_applications a
                    where a.id = v_pass.application_id)
    ),
    'department', (
      select d.name from public.departments d
      where d.id = (select a.department_id from public.gate_pass_applications a
                    where a.id = v_pass.application_id)
    ),
    'valid_from', v_pass.valid_from,
    'expires_at', v_pass.expires_at,
    'revoked_at', v_pass.revoked_at,
    'exit_state', v_exit_state,
    -- 0051: lets the gate page hide the return action for a one-way pass.
    'residency', v_residency::text
  );
end;
$$;

revoke execute on function public.fn_gate_verify(text) from public;
grant  execute on function public.fn_gate_verify(text) to anon, authenticated;

create or replace function public.fn_gate_record(p_token_or_code text, p_event verification_event)
returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_uid   uuid   := (select auth.uid());
  v_role  public.user_role := public.get_user_role(v_uid);
  v_probe text := trim(coalesce(p_token_or_code, ''));
  v_has_hash boolean;
  v_pass public.gate_passes;
  v_applicant uuid;
  v_residency public.residency;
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

  -- 0051: the residency decides whether this pass has a return leg at all.
  select residency into v_residency
  from public.profiles where id = v_applicant;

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
    -- Early exit attempt: the window has not opened. Denied either way; the
    -- log says `not_yet_valid` so nothing reads it as a dead pass.
    if now() < v_pass.valid_from then
      v_named := jsonb_set(v_named, '{result}', '"not_yet_valid"'::jsonb);
      insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
      values (v_pass.id, v_uid, 'exit', 'not_yet_valid');
      return v_named;
    end if;
    if now() > v_pass.expires_at then
      v_named := jsonb_set(v_named, '{result}', '"expired"'::jsonb);
      insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
      values (v_pass.id, v_uid, 'exit', 'expired');
      return v_named;
    end if;
    v_named := jsonb_set(v_named, '{result}', '"valid"'::jsonb);
    insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
    values (v_pass.id, v_uid, 'exit', 'valid');
    -- 0051: a non-hosteller has no return scan, so the valid exit is the end of
    -- the trip. Completing here keeps the application from sitting "approved"
    -- for a return that can never be recorded.
    if v_residency is distinct from 'hosteller' then
      update public.gate_pass_applications set status = 'completed'
       where id = v_pass.application_id;
    end if;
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
    -- 0051: only a round trip has a return leg. A one-way pass was closed by
    -- its exit (the application is `completed`), so this attempt is refused and
    -- logged instead of completing a trip whose return was never scanned.
    --
    -- The application state — not the current residency — is the authority
    -- here. 0033 deliberately keeps an exited pass alive when the holder's
    -- residency is corrected while they are outside: refusing the return at
    -- that point would strand them off campus. A hosteller's application is
    -- still `approved` after the exit, so the return is allowed; a one-way
    -- application is already closed.
    if not exists (
      select 1 from public.gate_pass_applications
      where id = v_pass.application_id and status = 'approved'
    ) then
      v_named := jsonb_set(v_named, '{result}', '"staff_rejected"'::jsonb);
      insert into public.gate_verification_logs (pass_id, gate_user_id, event, result)
      values (v_pass.id, v_uid, 'return', 'staff_rejected');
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

revoke execute on function public.fn_gate_record(text, public.verification_event) from anon, public;
grant  execute on function public.fn_gate_record(text, public.verification_event) to authenticated;
