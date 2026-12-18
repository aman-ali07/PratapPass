-- 0057_faculty_self_registration.sql -----------------------------------------
-- Faculty can register themselves like students and file their own gate-pass
-- request, but registration grants the *applicant* half of the role only. The
-- power to decide a step stays with an administrator-verified staff record.
--
-- Why the gate exists: a self-registered account is an unauthenticated claim.
-- `handle_new_user` copies the role from client-supplied sign-up metadata, so
-- without a verification flag anyone could type "faculty" and inherit a
-- department's queue, its students' names and their medical documents. The
-- flag is the boundary between "I say I teach here" and "the roster says so".
--
-- Shape:
--   * `profiles.is_verified` defaults to true, so every existing and every
--     admin-provisioned account is unchanged.
--   * `handle_new_user` accepts only `student` or `faculty` from metadata and
--     marks a self-declared faculty member unverified. It never accepts
--     `hod`, `warden`, `security` or `admin` — those must be provisioned.
--   * an unverified faculty member is invisible to the coordinator picker
--     (`fn_faculty_directory`), cannot read a department queue (RLS) and
--     cannot decide a step (`fn_decide_application`). They can still submit
--     their own gate pass, which the HOD chain decides.
--   * `fn_admin_set_user_verified` is the only way to flip the flag; it is
--     admin-only and writes an audit row.

-- 1) The flag -----------------------------------------------------------------
-- Existing rows keep full authority: true is the conservative default because
-- every account already in the table was provisioned or vetted out of band.
alter table public.profiles
  add column if not exists is_verified boolean not null default true;

comment on column public.profiles.is_verified is
  'False for a self-registered faculty claim until an administrator matches it to the staff roster (0057).';

-- 2) Registration trigger ------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_residency  public.residency;
  v_department uuid;
  v_role       public.user_role := 'student';
  v_verified   boolean := true;
begin
  -- Client-controlled metadata, so the value is whitelisted rather than cast:
  -- only an applicant role may arrive this way. `hod`/`warden`/`security`/
  -- `admin` fall through to the safe student default (and are provisioned).
  if (new.raw_user_meta_data ->> 'role') = 'faculty' then
    v_role := 'faculty';
    -- No decision authority until an administrator verifies the roster record.
    v_verified := false;
  end if;

  if v_role = 'student'
     and (new.raw_user_meta_data ->> 'residency') in ('day_scholar', 'hosteller') then
    v_residency := (new.raw_user_meta_data ->> 'residency')::public.residency;
  end if;

  select d.id into v_department
  from public.departments d
  where d.id::text = new.raw_user_meta_data ->> 'department_id';

  insert into public.profiles (
    id, role, full_name, roll_number, residency, department_id, is_verified
  ) values (
    new.id,
    v_role,
    coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), 'New User'),
    -- An employee id is not a roll number: staff identifiers are recorded by
    -- the administration, so a faculty signup leaves this NULL.
    case when v_role = 'student'
         then nullif(btrim(new.raw_user_meta_data ->> 'roll_number'), '')
         else null end,
    v_residency,
    v_department,
    v_verified
  );
  return new;
end;
$$;

-- 3) Coordinator picker excludes unverified claims -----------------------------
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
    and p.is_verified
    and public.get_user_role((select auth.uid())) is not null
  order by p.full_name;
$$;

revoke execute on function public.fn_faculty_directory() from anon, public;
grant execute on function public.fn_faculty_directory() to authenticated;

-- 4) One helper the queue policies share --------------------------------------
-- The department-staff policies in 0004 name the reviewing roles; they now
-- also require a verified record. A definer function keeps the check in one
-- place and cannot recurse (it reads only `profiles`, which does not read the
-- policy tables back).
create or replace function public.fn_profile_is_verified(
  p_user_id uuid default auth.uid()
) returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce(
    (select p.is_verified and p.is_active from public.profiles p where p.id = p_user_id),
    false
  );
$$;

revoke execute on function public.fn_profile_is_verified(uuid) from anon, public;
grant execute on function public.fn_profile_is_verified(uuid) to authenticated;

-- 5) Department review scope requires verification ----------------------------
-- Read access is the leak that matters: an unverified claim must not see a
-- department's applications, their medical documents, the approval history or
-- the student directory behind them.
drop policy if exists applications_select_department_staff on public.gate_pass_applications;
create policy applications_select_department_staff
  on public.gate_pass_applications for select to authenticated
  using (
    public.get_user_role((select auth.uid())) in ('faculty', 'hod')
    and public.fn_profile_is_verified((select auth.uid()))
    and department_id = public.get_user_department((select auth.uid()))
  );

drop policy if exists documents_select_department_staff on public.medical_documents;
create policy documents_select_department_staff
  on public.medical_documents for select to authenticated
  using (
    public.get_user_role((select auth.uid())) in ('faculty', 'hod')
    and public.fn_profile_is_verified((select auth.uid()))
    and exists (
      select 1 from public.gate_pass_applications a
      where a.id = application_id
        and a.department_id = public.get_user_department((select auth.uid()))
    )
  );

drop policy if exists steps_select_staff on public.approval_steps;
create policy steps_select_staff
  on public.approval_steps for select to authenticated
  using (
    public.get_user_role((select auth.uid())) in ('faculty', 'hod')
    and public.fn_profile_is_verified((select auth.uid()))
    and (
      assigned_to = (select auth.uid())
      or (
        assigned_to is null
        and department_id = public.get_user_department((select auth.uid()))
      )
    )
  );

drop policy if exists actions_select_department_staff on public.approval_actions;
create policy actions_select_department_staff
  on public.approval_actions for select to authenticated
  using (
    public.get_user_role((select auth.uid())) in ('faculty', 'hod')
    and public.fn_profile_is_verified((select auth.uid()))
    and exists (
      select 1 from public.gate_pass_applications a
      where a.id = application_id
        and a.department_id = public.get_user_department((select auth.uid()))
    )
  );

drop policy if exists profiles_select_department_staff on public.profiles;
create policy profiles_select_department_staff
  on public.profiles for select to authenticated
  using (
    public.get_user_role((select auth.uid())) in ('faculty', 'hod')
    and public.fn_profile_is_verified((select auth.uid()))
    and role in ('student', 'faculty', 'hod')
    and department_id = public.get_user_department((select auth.uid()))
  );

-- 6) A decision requires a verified record ------------------------------------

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

  -- P-04: a self-registered faculty member carries no decision authority until
  -- the administration has checked the staff record. Without this guard the
  -- `faculty` role alone would be enough to decide a department's steps.
  if coalesce(
       (select p.is_verified from public.profiles p where p.id = v_uid),
       false
     ) is not true then
    raise exception 'Your account is not verified yet — an administrator must confirm your staff record before you can decide requests'
      using errcode = 'P0001';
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

-- 7) The console reads the flag, and only an administrator can flip it --------
-- `fn_admin_list_users` returns a fixed column list, and CREATE OR REPLACE
-- cannot widen it, so the function is recreated exactly as 0044 defined it
-- plus `is_verified`.
drop function if exists public.fn_admin_list_users(
  text, public.user_role, uuid, uuid, boolean, integer, integer
);

create function public.fn_admin_list_users(
  p_search              text default null,
  p_role                public.user_role default null,
  p_user_id             uuid default null,
  p_department_id       uuid default null,
  p_unassigned_department boolean default false,
  p_limit               integer default 100,
  p_offset              integer default 0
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
  is_verified     boolean,
  created_at      timestamptz,
  updated_at      timestamptz,
  total_count     bigint
)
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  -- Clamp rather than raise: a malformed page in the URL degrades to the first
  -- page instead of erroring the console. 1000 is the bulk-assignment ceiling.
  v_limit  int := least(greatest(coalesce(p_limit, 100), 1), 1000);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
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
    p.is_verified,
    p.created_at,
    p.updated_at,
    count(*) over () as total_count
  from public.profiles p
  join auth.users u on u.id = p.id
  left join public.departments d on d.id = p.department_id
  where (p_user_id is null or p.id = p_user_id)
    and (p_role is null or p.role = p_role)
    and (not coalesce(p_unassigned_department, false) or p.department_id is null)
    and (p_department_id is null or p.department_id = p_department_id)
    and (
      v_search is null
      or position(lower(v_search) in lower(p.full_name)) > 0
      or position(lower(v_search) in lower(coalesce(p.roll_number, ''))) > 0
      or position(lower(v_search) in lower(coalesce(u.email, ''))) > 0
    )
  -- id breaks ties so a page boundary can never repeat or skip a row.
  order by p.role, p.full_name, p.id
  limit v_limit offset v_offset;
end;
$$;

revoke execute on function public.fn_admin_list_users(
  text, public.user_role, uuid, uuid, boolean, integer, integer
) from anon, public;
grant execute on function public.fn_admin_list_users(
  text, public.user_role, uuid, uuid, boolean, integer, integer
) to authenticated;

-- Verification is its own write because it is its own authorisation decision:
-- `fn_admin_update_user` edits a profile, this one grants the right to decide.
-- Refusing to unverify someone who still owns an open step keeps every pending
-- queue row decidable; the alternative is a step nobody may act on.
create or replace function public.fn_admin_set_user_verified(
  p_user_id  uuid,
  p_verified boolean
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role     public.user_role;
  v_previous boolean;
  v_pending  int;
begin
  if public.is_admin() is not true then
    raise exception 'Only administrators may verify staff accounts' using errcode = 'P0001';
  end if;

  select role, is_verified into v_role, v_previous
  from public.profiles
  where id = p_user_id
  for update;
  if not found then
    raise exception 'User not found' using errcode = 'P0001';
  end if;

  if v_role <> 'faculty' then
    raise exception 'Only a faculty claim carries a verification flag' using errcode = 'P0001';
  end if;

  if v_previous = p_verified then
    return jsonb_build_object('changed', false, 'verified', p_verified);
  end if;

  if not p_verified then
    select count(*) into v_pending
    from public.approval_steps
    where assigned_to = p_user_id
      and status in ('pending', 'info_requested');
    if v_pending > 0 then
      raise exception 'This faculty member owns % open approval step(s) — decide or reassign them first', v_pending
        using errcode = 'P0001';
    end if;
  end if;

  update public.profiles
     set is_verified = p_verified, updated_at = now()
   where id = p_user_id;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (
    (select auth.uid()), 'user.verification_changed', 'profiles', p_user_id,
    jsonb_build_object('verified', p_verified, 'previous', v_previous)
  );

  return jsonb_build_object('changed', true, 'verified', p_verified);
end;
$$;

revoke execute on function public.fn_admin_set_user_verified(uuid, boolean) from anon, public;
grant execute on function public.fn_admin_set_user_verified(uuid, boolean) to authenticated;
