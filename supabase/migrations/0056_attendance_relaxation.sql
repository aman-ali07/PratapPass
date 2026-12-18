-- 0056_attendance_relaxation.sql -------------------------------------------------
-- Owner decision (2026-12-09): a student who missed classes for medical reasons
-- asks for an attendance relaxation instead of a gate pass. The request:
--   * carries a medical document (it is the only flow that does — a gate-pass
--     application is about leaving campus, not about attendance);
--   * goes to the faculty coordinator the student picks by name, so it must be
--     decidable by that faculty member even when they teach in another
--     department (explicit assignment, PRD AD-3);
--   * never produces a QR code or a gate pass, and never closes on a gate scan;
--   * can be forwarded by that coordinator to the applicant's HOD, who then
--     makes the final decision.
--
-- Storage: the workflow tables (approval_steps, approval_actions,
-- notifications, audit_logs) all hang off `gate_pass_applications`, and 0032
-- already widened that table for a second kind of applicant. A second request
-- type is therefore a column, not a parallel table — a new table would need its
-- own chain, history and notification machinery for no authorization gain.
--
-- The type is a brand-new enum, so it can be used in the same transaction;
-- no enum value is added to an existing type here (that needs its own
-- migration, as 0046/0053 record).

-- 1) The request kind -----------------------------------------------------------
create type public.request_kind as enum ('gate_pass', 'attendance_relaxation');

alter table public.gate_pass_applications
  add column request_type   public.request_kind not null default 'gate_pass',
  -- The faculty member the student chose. NULL for every gate pass.
  add column coordinator_id uuid references public.profiles (id);

alter table public.gate_pass_applications
  add constraint gate_pass_applications_request_kind_check check (
    (request_type = 'gate_pass' and coordinator_id is null)
    or (request_type = 'attendance_relaxation' and coordinator_id is not null)
  );

-- The coordinator's queue looks the request up by assignee on every load.
create index applications_coordinator_idx
  on public.gate_pass_applications (coordinator_id)
  where coordinator_id is not null;

-- 2) Escalation is a recorded action ------------------------------------------
-- The append-only action vocabulary gains one verb. An escalation is not an
-- approval: the requester's history must keep "forwarded to HOD" apart from
-- "approved", exactly as 0046 keeps "withdrawn" apart from "rejected".
-- The list is restated in full (withdraw and admin_override arrive from
-- 0046/0055) because the constraint is replaced, not extended.
alter table public.approval_actions
  drop constraint approval_actions_action_check;

alter table public.approval_actions
  add constraint approval_actions_action_check check (action in
    ('approve', 'reject', 'request_info', 'provide_info', 'withdraw',
     'admin_override', 'escalate'));

alter table public.notifications
  drop constraint notifications_type_check;

alter table public.notifications
  add constraint notifications_type_check check (type in
    ('application_submitted', 'review_required', 'decision_made',
     'info_requested', 'info_received', 'pass_issued',
     'application_closed', 'pass_revoked', 'escalated'));

-- 3) Document metadata validation, shared by the new submit path --------------
-- Body is the validation loop from fn_submit_application (0038/0050). It is a
-- helper rather than a fourth copy: the relaxation request is the second caller
-- with the same rules, and the existing submit function can adopt it in a
-- follow-up without changing behavior.
create or replace function private.validate_document_metadata(p_docs jsonb)
returns jsonb
language plpgsql
set search_path = public
as $function$
declare
  v_docs      jsonb;
  v_doc       jsonb;
  v_doc_path  text;
  v_doc_ctype text;
  v_doc_label text;
  v_doc_bytes bigint;
begin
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

    -- Sequential guards: SQL does not promise short-circuit evaluation, so the
    -- bigint cast below must never be reached with "abc".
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

  -- Compare the TRIMMED path: the insert stores `btrim(...)`, so " a.pdf" and
  -- "a.pdf" are the same object and must not slip past this check.
  if jsonb_array_length(v_docs) <> (
       select count(distinct btrim(d ->> 'storage_path'))
       from jsonb_array_elements(v_docs) d
     ) then
    raise exception 'Malformed document metadata' using errcode = 'P0001';
  end if;

  return v_docs;
end;
$function$;

-- 4) Submitting the request ----------------------------------------------------
-- Separate from fn_submit_application: the gate-pass function is built around a
-- departure window, an admin-configured chain and a pass that follows approval.
-- None of those apply here, and overloading it would make both paths harder to
-- read. The shared parts (eligibility, document validation, audit shape) are
-- reused, not re-implemented.
create or replace function public.fn_submit_relaxation_request(
  p_absence_start_at timestamptz,
  p_absence_end_at   timestamptz,
  p_explanation      text,
  p_coordinator_id   uuid,
  p_docs             jsonb default '[]'::jsonb,
  p_application_id   uuid default null
) returns public.gate_pass_applications
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid       uuid            := (select auth.uid());
  v_role      public.user_role;
  v_eligibility text;
  v_dept      uuid;
  v_coord     public.profiles;
  v_app       public.gate_pass_applications;
  v_docs      jsonb;
  v_doc       jsonb;
  v_explanation text          := btrim(coalesce(p_explanation, ''));
  v_app_id    uuid            := coalesce(p_application_id, gen_random_uuid());
begin
  v_role := public.get_user_role(v_uid);
  v_eligibility := private.applicant_eligibility(v_uid);

  if v_eligibility = 'no_profile' then
    raise exception 'Sign in with a provisioned account to submit applications' using errcode = 'P0001';
  end if;
  if v_eligibility = 'inactive' then
    raise exception 'This account has been deactivated — contact the administration' using errcode = 'P0001';
  end if;
  -- Students only. Teaching staff request gate passes (P-04); an attendance
  -- relaxation is a student's remedy for missed classes, and it is the only
  -- flow that accepts a medical document.
  if v_role is distinct from 'student' then
    raise exception 'Only students may request attendance relaxation' using errcode = 'P0001';
  end if;
  -- `no_residency` is deliberately NOT refused: a relaxation request is about
  -- attendance, not about leaving campus, so hostellers and students whose
  -- residency is not yet recorded may still file one.

  v_dept := (select department_id from public.profiles where id = v_uid);
  if v_dept is null then
    raise exception 'Your profile is missing a department assignment — contact the administration' using errcode = 'P0001';
  end if;

  -- The window is the absence being explained. A retroactive request is the
  -- normal case (the student was ill last week), so the start may be in the
  -- past — unlike a gate pass, which must look forward.
  if p_absence_start_at is null or p_absence_end_at is null then
    raise exception 'The absence start and end are required' using errcode = 'P0001';
  end if;
  if p_absence_end_at <= p_absence_start_at then
    raise exception 'The absence end must be after its start' using errcode = 'P0001';
  end if;

  if char_length(v_explanation) < 3 or char_length(v_explanation) > 2000 then
    raise exception 'Explanation must be 3–2000 characters' using errcode = 'P0001';
  end if;

  -- The chosen coordinator must be an active faculty member. An HOD is not a
  -- coordinator: the escalation path exists so a coordinator can hand the final
  -- decision to the HOD.
  select * into v_coord from public.profiles where id = p_coordinator_id;
  if not found then
    raise exception 'Choose the faculty coordinator who should review this request' using errcode = 'P0001';
  end if;
  if v_coord.role <> 'faculty' or not v_coord.is_active then
    raise exception 'The chosen coordinator is not an active faculty member' using errcode = 'P0001';
  end if;

  v_docs := private.validate_document_metadata(p_docs);
  if jsonb_array_length(v_docs) = 0 then
    raise exception 'Attach the medical document that supports this request' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.gate_pass_applications where id = v_app_id) then
    raise exception 'This application was already submitted' using errcode = 'P0001';
  end if;

  begin
    insert into public.gate_pass_applications (
      id, student_id, department_id, reason, request_type, coordinator_id,
      departure_at, expected_return_at, explanation
    ) values (
      v_app_id, v_uid, v_dept, 'medical', 'attendance_relaxation', p_coordinator_id,
      p_absence_start_at, p_absence_end_at, v_explanation
    ) returning * into v_app;
  exception
    when unique_violation then
      raise exception 'This application was already submitted' using errcode = 'P0001';
  end;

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

  -- One step, explicitly assigned. The chain is not configured by an admin
  -- because the student chose the only approver this request has.
  insert into public.approval_steps (
    application_id, step_order, approver_role, department_id, assigned_to
  ) values (
    v_app.id, 1, 'faculty', v_dept, p_coordinator_id
  );

  insert into public.notifications (user_id, type, title, body, application_id)
  values (
    v_uid, 'application_submitted', 'Relaxation request submitted',
    format('Your attendance-relaxation request was sent to %s for review.', v_coord.full_name),
    v_app.id
  );

  insert into public.notifications (user_id, type, title, body, application_id)
  values (
    p_coordinator_id, 'review_required', 'Attendance-relaxation request to review',
    format('%s asked you to review a medical attendance relaxation (%s – %s).',
           (select full_name from public.profiles where id = v_uid),
           to_char(p_absence_start_at, 'DD Mon YYYY'),
           to_char(p_absence_end_at, 'DD Mon YYYY')),
    v_app.id
  );

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (
    v_uid, 'application.submitted', 'gate_pass_applications', v_app.id,
    jsonb_build_object('request_type', 'attendance_relaxation',
                       'department', v_dept, 'coordinator', p_coordinator_id,
                       'applicant_role', v_role)
  );

  return v_app;
end;
$function$;

revoke execute on function public.fn_submit_relaxation_request(
  timestamptz, timestamptz, text, uuid, jsonb, uuid
) from anon, public;
grant execute on function public.fn_submit_relaxation_request(
  timestamptz, timestamptz, text, uuid, jsonb, uuid
) to authenticated;

-- 5) Directory the student picks the coordinator from --------------------------
-- Students cannot read other profiles (0001/0009 scope that to the caller and
-- their department's students), and the choice is cross-department by design.
-- This helper returns the minimum the picker needs and nothing else.
create or replace function public.fn_faculty_directory()
returns table (
  id              uuid,
  full_name       text,
  designation     text,
  department_name text
)
language sql stable security definer
set search_path = public
as $$
  select p.id, p.full_name, p.designation, d.name
  from public.profiles p
  join public.departments d on d.id = p.department_id
  where p.role = 'faculty'
    and p.is_active
    and public.get_user_role((select auth.uid())) is not null
  order by p.full_name;
$$;

revoke execute on function public.fn_faculty_directory() from anon, public;
grant execute on function public.fn_faculty_directory() to authenticated;

-- 6) Review scope for the assigned coordinator --------------------------------
-- `applications_select_department_staff` requires the viewer's department; the
-- chosen coordinator may teach elsewhere. The step row already honors
-- `assigned_to` (steps_select_staff in 0004), and these policies extend the
-- same explicit-assignment scope to the row, its documents and its history —
-- nothing else is widened.
--
-- The lookups are SECURITY DEFINER helpers, not inline subqueries: a policy on
-- gate_pass_applications that reads approval_steps recurses, because
-- steps_select_applicant_own (0004) reads gate_pass_applications back. A
-- definer function is evaluated as the owner and breaks that cycle — the same
-- reason fn_application_has_warden_step (0042) exists.
create or replace function public.fn_application_assigned_to(
  p_application_id uuid,
  p_user_id        uuid default auth.uid()
) returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.approval_steps
    where application_id = p_application_id
      and assigned_to = p_user_id
  );
$$;

revoke execute on function public.fn_application_assigned_to(uuid, uuid) from anon, public;
grant execute on function public.fn_application_assigned_to(uuid, uuid) to authenticated;

-- The queue embeds the applicant's name; the assigned coordinator needs exactly
-- the applicants they hold a step for, and nothing more.
create or replace function public.fn_profile_is_assigned_applicant(
  p_profile_id uuid,
  p_user_id    uuid default auth.uid()
) returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.approval_steps s
    join public.gate_pass_applications a on a.id = s.application_id
    where s.assigned_to = p_user_id
      and a.student_id = p_profile_id
  );
$$;

revoke execute on function public.fn_profile_is_assigned_applicant(uuid, uuid) from anon, public;
grant execute on function public.fn_profile_is_assigned_applicant(uuid, uuid) to authenticated;

create policy applications_select_assigned
  on public.gate_pass_applications for select to authenticated
  using (
    public.get_user_role((select auth.uid())) = 'faculty'
    and public.fn_application_assigned_to(id)
  );

create policy documents_select_assigned
  on public.medical_documents for select to authenticated
  using (
    public.get_user_role((select auth.uid())) = 'faculty'
    and public.fn_application_assigned_to(application_id)
  );

create policy actions_select_assigned
  on public.approval_actions for select to authenticated
  using (
    public.get_user_role((select auth.uid())) = 'faculty'
    and public.fn_application_assigned_to(application_id)
  );

create policy profiles_select_assigned_applicant
  on public.profiles for select to authenticated
  using (
    public.get_user_role((select auth.uid())) = 'faculty'
    and public.fn_profile_is_assigned_applicant(id)
  );

-- 7) The pass pipeline ignores relaxation rows ---------------------------------
-- "Approved" is shared by both request kinds, so every consumer that assumed
-- "approved means a pass follows" has to be scoped explicitly. Missing one of
-- these would mint a QR for a request that has no trip.

-- 7a) Approval no longer implies issuance for every kind.
create or replace function public.on_application_approved()
returns trigger
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if new.status = 'approved'
     and old.status is distinct from 'approved'
     and new.request_type = 'gate_pass' then
    perform public.fn_issue_pass(new.id);
  end if;
  return new;
end;
$$;

revoke execute on function public.on_application_approved() from anon, authenticated, public;

-- 7b) Defence in depth: no pass row may exist for a relaxation request, even
-- through a direct writer that bypasses the trigger guard.
create or replace function private.refuse_pass_for_relaxation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if exists (
    select 1 from public.gate_pass_applications a
    where a.id = new.application_id
      and a.request_type <> 'gate_pass'
  ) then
    raise exception 'Attendance-relaxation requests do not produce a gate pass'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists gate_passes_refuse_relaxation on public.gate_passes;

create trigger gate_passes_refuse_relaxation
  before insert on public.gate_passes
  for each row execute function private.refuse_pass_for_relaxation();

-- 7c) "Overdue" is a gate-pass rule: a relaxation request explains an absence
-- that has already happened, so its end date passing must not freeze it.
create or replace function private.block_overdue_approval()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status = 'approved'
     and old.status is distinct from 'approved'
     and new.request_type = 'gate_pass'
     and old.expected_return_at <= now() then
    raise exception
      'This request passed its expected return time and can no longer be approved'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- 7d) The sweep closes gate passes that ran out of time; a relaxation request
-- has no pass to expire and must stay decidable.
create or replace function public.fn_expire_stale_applications(p_limit int default 500)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 500), 1), 2000);
  v_app   public.gate_pass_applications;
  v_count int := 0;
begin
  for v_app in
    select * from public.gate_pass_applications
     where request_type = 'gate_pass'
       and status in ('submitted', 'under_review', 'additional_info_required')
       and expected_return_at <= now()
     order by expected_return_at
     limit v_limit
     for update skip locked
  loop
    update public.approval_steps
       set status = 'cancelled', decided_by = null, decided_at = null
     where application_id = v_app.id
       and status in ('pending', 'info_requested');

    update public.gate_pass_applications
       set status = 'expired', decided_at = now()
     where id = v_app.id;

    insert into public.notifications (user_id, type, title, body, application_id)
    values (
      v_app.student_id, 'application_closed', 'Application expired',
      'Your gate-pass application expired because its expected return time passed before it was approved. Submit a new request if you still need one.',
      v_app.id
    );

    insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
    values (
      null, 'application.cancelled', 'gate_pass_applications', v_app.id,
      jsonb_build_object('reason', 'expected_return_passed')
    );

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function public.fn_expire_stale_applications(int) from public, anon, authenticated;
grant execute on function public.fn_expire_stale_applications(int) to service_role;

-- 8) Decisions: escalation + explicit-assignment scope ------------------------
-- Body is 0042's. Changes:
--   * the department guard runs AFTER the active step is loaded, and an
--     explicit assignee is exempt from it (AD-3): the coordinator a student
--     chose may teach in another department;
--   * `escalate`: the coordinator cancels their own step and opens an HOD step
--     for the applicant's department — the final decision is the HOD's;
--   * notification copy names the request kind instead of "gate-pass" for a
--     relaxation request.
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
  v_label   text;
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

  v_label := case when v_app.request_type = 'attendance_relaxation'
                  then 'attendance-relaxation request'
                  else 'gate-pass request' end;

  -- Active step = lowest pending step_order (chain order, no bypass).
  select * into v_step
  from public.approval_steps s
  where s.application_id = p_application_id and s.status = 'pending'
  order by s.step_order
  limit 1;
  if not found then
    raise exception 'No pending approval step matches this application' using errcode = 'P0001';
  end if;

  -- A warden is campus-wide: the hostel, not the teaching department, owns the
  -- decision. An explicit assignee (the coordinator the student chose) owns
  -- their step wherever they teach. Every other deciding role stays inside its
  -- department.
  if v_role <> 'warden'
     and v_step.assigned_to is distinct from v_uid
     and v_app.department_id is distinct from v_dept then
    raise exception 'This application belongs to another department' using errcode = 'P0001';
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
  -- rejection or escalation with a blank reason must never reach the inbox.
  if p_action in ('reject', 'request_info', 'escalate') and v_remarks is null then
    raise exception 'Remarks are required when rejecting, escalating or requesting information'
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
      -- Final approve → app flips to `approved`. For a gate pass the 0006
      -- trigger issues the pass; for a relaxation request the trigger skips
      -- issuance (0055 §7).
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
             format('A %s advanced to a %s step and needs your decision', v_label, v_step.approver_role),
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
            format('Your %s was rejected: %s', v_label, v_remarks), p_application_id);

  elsif p_action = 'escalate' then
    -- Only the coordinator's own step can be forwarded. An HOD step already is
    -- the final decision, and a gate pass has no escalation path at all.
    if v_app.request_type <> 'attendance_relaxation' then
      raise exception 'Only attendance-relaxation requests can be escalated'
        using errcode = 'P0001';
    end if;
    if v_step.approver_role <> 'faculty' then
      raise exception 'This request has already reached the HOD'
        using errcode = 'P0001';
    end if;

    -- A cancelled step carries no decision columns (0024). The escalation
    -- itself is preserved in approval_actions, which is append-only.
    update public.approval_steps
       set status = 'cancelled', decided_by = null, decided_at = null
     where id = v_step.id
     returning * into v_step;

    insert into public.approval_steps (
      application_id, step_order, approver_role, department_id
    ) values (
      p_application_id, v_step.step_order + 1, 'hod', v_app.department_id
    );

    if v_app.status = 'submitted' then
      update public.gate_pass_applications set status = 'under_review' where id = p_application_id;
    end if;

    insert into public.notifications (user_id, type, title, body, application_id)
    select p.id, 'review_required', 'Attendance-relaxation request escalated',
           format('%s forwarded a request for the HOD''s final decision: %s',
                  (select full_name from public.profiles where id = v_uid), v_remarks),
           p_application_id
    from public.profiles p
    where p.role = 'hod'
      and p.is_active
      and p.department_id = v_app.department_id;

    insert into public.notifications (user_id, type, title, body, application_id)
    values (v_app.student_id, 'escalated', 'Request forwarded to the HOD',
            format('Your coordinator forwarded your request to the HOD for the final decision: %s', v_remarks),
            p_application_id);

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
                        when 'escalate' then 'escalate'
                        else 'request_info' end,
          v_remarks);

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (
    v_uid, 'application.decided', 'gate_pass_applications', p_application_id,
    jsonb_build_object('action', p_action, 'step', v_step.step_order, 'role', v_role,
                       'request_type', v_app.request_type, 'remarks', v_remarks is not null)
  );

  return v_step;
end;
$function$;

revoke execute on function public.fn_decide_application(uuid, text, text)
  from anon, public;
grant execute on function public.fn_decide_application(uuid, text, text)
  to authenticated;
