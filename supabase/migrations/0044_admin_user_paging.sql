-- 0044_admin_user_paging.sql ----------------------------------------------------
-- UX S-15: make /admin/users usable at 800+ accounts.
--
--  * fn_admin_list_users gains paging (p_limit/p_offset), a department filter
--    (including "unassigned") and a stable tiebreaker on id. The previous
--    version hard-coded `limit 100`, which made part of the student body
--    unreachable through the UI (UX-014, KI-001). CREATE OR REPLACE cannot add
--    parameters, so the function is dropped and recreated with defaults that
--    keep every existing three-argument call site working.
--
--  * fn_admin_bulk_assign_department assigns one department to a batch of
--    students in one transaction. It is deliberately students-only: changing a
--    faculty/HOD department is blocked while approval steps are assigned to
--    them (fn_admin_update_user), and that per-approver guard has no meaning in
--    a bulk write. Every changed row is audited individually; nothing is
--    silently skipped — a missing or non-student id aborts the whole batch.

drop function if exists public.fn_admin_list_users(text, public.user_role, uuid);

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

-- fn_admin_bulk_assign_department --------------------------------------------
-- Returns the number of students whose department actually changed. Re-running
-- the same batch is a no-op (0), which makes the action safe to retry.
create function public.fn_admin_bulk_assign_department(
  p_user_ids      uuid[],
  p_department_id uuid
) returns integer
language plpgsql security definer volatile
set search_path = public
as $$
declare
  v_actor   uuid := (select auth.uid());
  v_ids     uuid[];
  v_changed uuid[];
  v_found   int;
begin
  if public.is_admin() is not true then
    raise exception 'Only administrators may manage users' using errcode = 'P0001';
  end if;

  select coalesce(array_agg(distinct t.id), '{}'::uuid[])
    into v_ids
    from unnest(coalesce(p_user_ids, '{}'::uuid[])) as t(id);

  if cardinality(v_ids) = 0 then
    raise exception 'Select at least one student' using errcode = 'P0001';
  end if;
  if cardinality(v_ids) > 1000 then
    raise exception 'Assign departments to at most 1000 students at a time' using errcode = 'P0001';
  end if;
  if p_department_id is null
     or not exists (select 1 from public.departments where id = p_department_id) then
    raise exception 'Department not found' using errcode = 'P0001';
  end if;

  -- All-or-nothing: a stale or mixed selection aborts before anything changes,
  -- so the console can never report a partially applied batch.
  select count(*) into v_found from public.profiles where id = any(v_ids);
  if v_found <> cardinality(v_ids) then
    raise exception 'Some selected students no longer exist - refresh the page and try again'
      using errcode = 'P0001';
  end if;
  if exists (select 1 from public.profiles where id = any(v_ids) and role <> 'student') then
    raise exception 'Bulk department assignment applies to students only' using errcode = 'P0001';
  end if;

  -- 730421 is the admin-console lock namespace (D-019).
  perform pg_advisory_xact_lock(730421);

  select coalesce(array_agg(id), '{}'::uuid[])
    into v_changed
    from public.profiles
   where id = any(v_ids)
     and department_id is distinct from p_department_id;

  if cardinality(v_changed) = 0 then
    return 0;
  end if;

  update public.profiles
     set department_id = p_department_id,
         updated_at    = now()
   where id = any(v_changed);

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  select v_actor,
         'admin.department_assigned',
         'user',
         p.id,
         jsonb_build_object(
           'department_id', p_department_id,
           'source', 'bulk'
         )
  from public.profiles p
  where p.id = any(v_changed);

  return cardinality(v_changed);
end;
$$;

revoke execute on function public.fn_admin_bulk_assign_department(uuid[], uuid)
  from anon, public;
grant execute on function public.fn_admin_bulk_assign_department(uuid[], uuid)
  to authenticated;
