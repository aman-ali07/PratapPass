-- 0032_residency_and_staff_applicants.sql --------------------------------------
-- Policy change (PRD §2): a gate pass is issued to leave campus for
--   * students who live off campus (day scholars), and
--   * teaching staff (faculty and HOD),
-- at the same gate and under the same approval chain. Hosteller students are
-- NOT eligible: their hostel warden handles outings, so the college gate pass
-- would bypass that authority.
--
-- Consequences carried by this migration:
--   1) profiles.residency ('day_scholar' | 'hosteller'), captured at signup and
--      correctable by an administrator.
--   2) fn_submit_application accepts student + faculty + hod and fails closed on
--      a hosteller or a student whose residency is not on file.
--   3) The applicant's own-scope policies (applications/documents/steps/actions/
--      passes) and the QR/info functions treat faculty/HOD applicants as owners
--      of their own rows.
--   4) Department staff can read a staff applicant's identity in the queue.
--   5) Admin user create/update/list carry residency so a wrong signup choice
--      can be corrected without a database console.
--
-- Existing students predate the field: they are backfilled to day_scholar here
-- (pre-launch demo data only — see DATABASE.md §8) and an administrator can flip
-- an individual row to hosteller. A NULL residency is allowed at rest but never
-- enough to submit, so the backfill is the only path that grants eligibility.

-- 1) Residency ----------------------------------------------------------------
create type public.residency as enum ('day_scholar', 'hosteller');

alter table public.profiles add column residency public.residency;

update public.profiles set residency = 'day_scholar' where role = 'student';

-- Staff never carry a residency. A student MAY be NULL (admin-provisioned
-- account before the form is filled in) — fn_submit_application refuses that
-- state rather than guessing.
alter table public.profiles
  add constraint profiles_residency_role_check
  check (residency is null or role = 'student');

-- 2) Bootstrap trigger: accept the registration's residency claim ---------------
-- The value is read from raw_user_meta_data, which the signup action controls;
-- anything else is ignored (NULL), and the submit boundary still refuses.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_residency public.residency;
begin
  if new.raw_user_meta_data ->> 'residency' in ('day_scholar', 'hosteller') then
    v_residency := (new.raw_user_meta_data ->> 'residency')::public.residency;
  end if;

  insert into public.profiles (id, role, full_name, roll_number, residency)
  values (
    new.id,
    'student',
    coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), 'New User'),
    nullif(btrim(new.raw_user_meta_data ->> 'roll_number'), ''),
    v_residency
  );
  return new;
end;
$$;

-- 3) Submission eligibility (replaces 0008's body) ------------------------------
-- Only the eligibility block changes; the rest matches 0008 so the workflow
-- (rules, docs, chain, notifications, audit) is untouched.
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
  v_residency public.residency;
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
  if v_role is null then
    raise exception 'Sign in with a provisioned account to submit applications' using errcode = 'P0001';
  end if;
  if v_role not in ('student', 'faculty', 'hod') then
    raise exception 'Only day-scholar students and teaching staff may submit applications' using errcode = 'P0001';
  end if;

  -- The policy boundary: hosteller students are routed to their warden, and a
  -- student whose residency is unknown must not be granted a pass by default.
  if v_role = 'student' then
    select residency into v_residency from public.profiles where id = v_uid;
    if v_residency = 'hosteller' then
      raise exception 'Hosteller students are not eligible for gate passes' using errcode = 'P0001';
    end if;
    if v_residency is null then
      raise exception 'Your residency is not on file — contact the administration before applying' using errcode = 'P0001';
    end if;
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

-- 4) Own-scope reads cover every applicant role --------------------------------
-- The columns stay owned by `applicant_id`-in-spirit (`student_id` keeps its name
-- for history/schema compatibility), so widening the role list never widens the
-- row set: only the row where the caller IS the applicant.
drop policy applications_select_student_own on public.gate_pass_applications;
create policy applications_select_applicant_own
  on public.gate_pass_applications for select to authenticated
  using (
    student_id = (select auth.uid())
    and public.get_user_role((select auth.uid())) in ('student', 'faculty', 'hod')
  );

drop policy documents_select_student_own on public.medical_documents;
create policy documents_select_applicant_own
  on public.medical_documents for select to authenticated
  using (
    public.get_user_role((select auth.uid())) in ('student', 'faculty', 'hod')
    and exists (
      select 1 from public.gate_pass_applications a
      where a.id = application_id
        and a.student_id = (select auth.uid())
    )
  );

drop policy steps_select_student_own on public.approval_steps;
create policy steps_select_applicant_own
  on public.approval_steps for select to authenticated
  using (
    public.get_user_role((select auth.uid())) in ('student', 'faculty', 'hod')
    and exists (
      select 1 from public.gate_pass_applications a
      where a.id = application_id
        and a.student_id = (select auth.uid())
    )
  );

drop policy actions_select_student_own on public.approval_actions;
create policy actions_select_applicant_own
  on public.approval_actions for select to authenticated
  using (
    public.get_user_role((select auth.uid())) in ('student', 'faculty', 'hod')
    and exists (
      select 1 from public.gate_pass_applications a
      where a.id = application_id
        and a.student_id = (select auth.uid())
    )
  );

drop policy passes_select_student_own on public.gate_passes;
create policy passes_select_applicant_own
  on public.gate_passes for select to authenticated
  using (
    public.get_user_role((select auth.uid())) in ('student', 'faculty', 'hod')
    and exists (
      select 1 from public.gate_pass_applications a
      where a.id = application_id
        and a.student_id = (select auth.uid())
    )
  );

-- Reviewers need the applicant identity in the queue/detail views. 0009 scoped
-- this to student rows; staff applicants need the same visibility from their own
-- department. `phone` is not populated anywhere in this app, and roll_number is
-- NULL for staff, so the widened row set exposes name/designation only.
drop policy profiles_select_department_staff on public.profiles;
create policy profiles_select_department_staff
  on public.profiles for select to authenticated
  using (
    public.get_user_role((select auth.uid())) in ('faculty', 'hod')
    and role in ('student', 'faculty', 'hod')
    and department_id = public.get_user_department((select auth.uid()))
  );

-- 5) QR token + additional-info follow the owning applicant ---------------------
-- Same definition as 0010, with the owner check no longer student-only.
create or replace function public.fn_pass_qr_token(p_pass_id uuid)
returns text
language plpgsql security definer volatile
set search_path = public, extensions   -- pgcrypto: hmac / digest
as $$
declare
  v_pass   public.gate_passes;
  v_role   public.user_role := public.get_user_role((select auth.uid()));
  v_secret text;
  v_raw    text;
begin
  select * into v_pass from public.gate_passes where id = p_pass_id;
  if not found then
    raise exception 'Pass not found' using errcode = 'P0001';
  end if;

  if v_role in ('student', 'faculty', 'hod') then
    if not exists (
      select 1 from public.gate_pass_applications a
      where a.id = v_pass.application_id
        and a.student_id = (select auth.uid())
    ) then
      raise exception 'You cannot view this pass' using errcode = 'P0001';
    end if;
  elsif v_role is distinct from 'admin' then
    raise exception 'You cannot view this pass' using errcode = 'P0001';
  end if;

  select value into v_secret from private.app_secrets where name = 'qr_token_secret';
  if v_secret is null then
    raise exception 'QR token secret is not configured — contact the administration'
      using errcode = 'P0001';
  end if;

  v_raw := encode(hmac(v_secret, p_pass_id::text, 'sha256'), 'hex');
  if encode(digest(v_raw, 'sha256'), 'hex') is distinct from v_pass.token_hash then
    raise exception 'Pass token verification failed — QR secret appears rotated'
      using errcode = 'P0001';
  end if;

  return v_raw;
end;
$$;

revoke execute on function public.fn_pass_qr_token(uuid) from anon, public;
grant  execute on function public.fn_pass_qr_token(uuid) to authenticated;

-- Same definition as 0024, owner check widened to every applicant role.
create or replace function public.fn_provide_info(
  p_application_id uuid,
  p_text           text
) returns void
language plpgsql security definer volatile
set search_path = public
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_role public.user_role := public.get_user_role(v_uid);
  v_app  public.gate_pass_applications;
  v_step public.approval_steps;
begin
  if v_role not in ('student', 'faculty', 'hod') or not exists (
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
$$;
revoke execute on function public.fn_provide_info(uuid, text) from anon, public;
grant  execute on function public.fn_provide_info(uuid, text) to authenticated;

-- 6) Admin console carries residency ------------------------------------------
-- RETURNS TABLE shapes cannot be changed with CREATE OR REPLACE, so the list is
-- dropped/recreated (same pattern as 0019). The signature stays identical.
drop function if exists public.fn_admin_list_users(text, public.user_role, uuid);

create function public.fn_admin_list_users(
  p_search  text default null,
  p_role    public.user_role default null,
  p_user_id uuid default null
) returns table (
  id              uuid,
  email           text,
  full_name       text,
  role            public.user_role,
  roll_number     text,
  residency       public.residency,
  department_id   uuid,
  department_code text,
  department_name text,
  designation     text,
  is_active       boolean,
  created_at      timestamptz,
  updated_at      timestamptz,
  total_count     bigint
)
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
begin
  if public.is_admin() is not true then
    raise exception 'Only administrators may manage users' using errcode = 'P0001';
  end if;

  return query
  select
    p.id,
    coalesce(u.email, '')::text,
    p.full_name,
    p.role,
    p.roll_number,
    p.residency,
    p.department_id,
    d.code,
    d.name,
    p.designation,
    p.is_active,
    p.created_at,
    p.updated_at,
    count(*) over () as total_count
  from public.profiles p
  join auth.users u on u.id = p.id
  left join public.departments d on d.id = p.department_id
  where (p_user_id is null or p.id = p_user_id)
    and (p_role is null or p.role = p_role)
    and (
      v_search is null
      or position(lower(v_search) in lower(p.full_name)) > 0
      or position(lower(v_search) in lower(coalesce(p.roll_number, ''))) > 0
      or position(lower(v_search) in lower(coalesce(u.email, ''))) > 0
    )
  order by p.role, p.full_name
  limit 100;
end;
$$;

revoke execute on function public.fn_admin_list_users(text, public.user_role, uuid)
  from anon, public;
grant execute on function public.fn_admin_list_users(text, public.user_role, uuid)
  to authenticated;

-- fn_admin_create_user: the auth user exists; store the admin's residency pick.
-- Dropped first because a defaulted parameter creates a second overload rather
-- than replacing the six-argument identity.
drop function if exists public.fn_admin_create_user(
  uuid, text, public.user_role, uuid, text, text
);

create function public.fn_admin_create_user(
  p_user_id       uuid,
  p_full_name     text,
  p_role          public.user_role,
  p_department_id uuid,
  p_roll_number   text,
  p_designation   text,
  p_residency     public.residency default null
) returns public.profiles
language plpgsql security definer volatile
set search_path = public
as $$
declare
  v_name        text;
  v_roll        text;
  v_designation text;
  v_residency   public.residency := case when p_role = 'student' then p_residency else null end;
  v_profile     public.profiles;
begin
  if public.is_admin() is not true then
    raise exception 'Only administrators may manage users' using errcode = 'P0001';
  end if;

  if not exists (select 1 from public.profiles where id = p_user_id) then
    raise exception 'User account not found - create the sign-in account first'
      using errcode = 'P0001';
  end if;

  select n.full_name, n.roll_number, n.designation
    into v_name, v_roll, v_designation
    from private.normalize_user_fields(
      p_role, p_full_name, p_roll_number, p_department_id, p_designation
    ) n;

  update public.profiles
     set role          = p_role,
         full_name     = v_name,
         roll_number   = v_roll,
         department_id = p_department_id,
         designation   = v_designation,
         residency     = v_residency
   where id = p_user_id
  returning * into v_profile;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (
    (select auth.uid()),
    'admin.user_created',
    'user',
    v_profile.id,
    jsonb_build_object('role', v_profile.role, 'department_id', v_profile.department_id,
                       'residency', v_profile.residency)
  );

  return v_profile;
exception
  when unique_violation then
    raise exception 'This roll number is already registered' using errcode = 'P0001';
  when foreign_key_violation then
    raise exception 'Department not found' using errcode = 'P0001';
end;
$$;

revoke execute on function public.fn_admin_create_user(
  uuid, text, public.user_role, uuid, text, text, public.residency
) from anon, public;
grant execute on function public.fn_admin_create_user(
  uuid, text, public.user_role, uuid, text, text, public.residency
) to authenticated;

drop function if exists public.fn_admin_update_user(
  uuid, text, public.user_role, uuid, text, text
);

create function public.fn_admin_update_user(
  p_user_id       uuid,
  p_full_name     text,
  p_role          public.user_role,
  p_department_id uuid,
  p_roll_number   text,
  p_designation   text,
  p_residency     public.residency default null
) returns public.profiles
language plpgsql security definer volatile
set search_path = public
as $$
declare
  v_actor       uuid := (select auth.uid());
  v_target      public.profiles;
  v_name        text;
  v_roll        text;
  v_designation text;
  v_residency   public.residency := case when p_role = 'student' then p_residency else null end;
  v_profile     public.profiles;
  v_other_admins bigint;
  v_assigned    bigint;
  v_unassigned  bigint;
  v_open_apps   bigint;
begin
  -- 730421 is the admin-console lock namespace (D-019).
  perform pg_advisory_xact_lock(730421);

  if public.is_admin() is not true then
    raise exception 'Only administrators may manage users' using errcode = 'P0001';
  end if;

  select * into v_target from public.profiles where id = p_user_id;
  if not found then
    raise exception 'User not found' using errcode = 'P0001';
  end if;

  if p_user_id = v_actor and p_role is distinct from v_target.role then
    raise exception 'You cannot change your own role' using errcode = 'P0001';
  end if;

  if v_target.role = 'admin' and p_role is distinct from 'admin'::public.user_role then
    select count(*) into v_other_admins
    from public.profiles
    where role = 'admin' and id <> p_user_id;
    if v_other_admins = 0 then
      raise exception 'The last administrator cannot be demoted - promote another administrator first'
        using errcode = 'P0001';
    end if;
  end if;

  if v_target.role in ('faculty', 'hod')
     and (p_role is distinct from v_target.role
          or p_department_id is distinct from v_target.department_id) then
    select count(*) into v_assigned
    from public.approval_steps
    where assigned_to = p_user_id and status = 'pending';

    select count(*) into v_unassigned
    from public.approval_steps
    where assigned_to is null
      and status = 'pending'
      and approver_role = v_target.role
      and department_id = v_target.department_id;

    if v_assigned + v_unassigned > 0 then
      raise exception
        'This approver still has % pending approval step(s) - reassign or resolve them before changing the role or department',
        v_assigned + v_unassigned
        using errcode = 'P0001';
    end if;
  end if;

  if v_target.role = 'student' and p_role is distinct from 'student'::public.user_role then
    select count(*) into v_open_apps
    from public.gate_pass_applications
    where student_id = p_user_id
      and status not in ('completed', 'rejected');
    if v_open_apps > 0 then
      raise exception
        'This student has % application(s) in progress - resolve them before changing the role',
        v_open_apps
        using errcode = 'P0001';
    end if;
  end if;

  select n.full_name, n.roll_number, n.designation
    into v_name, v_roll, v_designation
    from private.normalize_user_fields(
      p_role, p_full_name, p_roll_number, p_department_id, p_designation
    ) n;

  update public.profiles
     set role          = p_role,
         full_name     = v_name,
         roll_number   = v_roll,
         department_id = p_department_id,
         designation   = v_designation,
         residency     = v_residency
   where id = p_user_id
  returning * into v_profile;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (
    v_actor,
    'admin.user_updated',
    'user',
    v_profile.id,
    jsonb_build_object(
      'role', v_profile.role,
      'previous_role', v_target.role,
      'department_id', v_profile.department_id,
      'previous_department_id', v_target.department_id,
      'residency', v_profile.residency,
      'previous_residency', v_target.residency
    )
  );

  return v_profile;
exception
  when unique_violation then
    raise exception 'This roll number is already registered' using errcode = 'P0001';
  when foreign_key_violation then
    raise exception 'Department not found' using errcode = 'P0001';
end;
$$;

revoke execute on function public.fn_admin_update_user(
  uuid, text, public.user_role, uuid, text, text, public.residency
) from anon, public;
grant execute on function public.fn_admin_update_user(
  uuid, text, public.user_role, uuid, text, text, public.residency
) to authenticated;
