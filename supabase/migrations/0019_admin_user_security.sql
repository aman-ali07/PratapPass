-- 0019_admin_user_security.sql ------------------------------------------------
-- Two admin-console security operations that were missing:
--
--   KI-016 — set-password must not leave previously issued sessions alive.
--            GoTrue's admin API has no "log out another user" endpoint, and
--            access tokens are stateless JWTs (valid until expiry). Deleting the
--            user's auth.sessions rows cascades to auth.refresh_tokens, so the
--            holder cannot mint a new access token; the current one still lives
--            out its short TTL. That is the maximum revocation a JWT model allows
--            and is what the admin UI now promises.
--
--   KI-015 — deactivation without deleting history. Account deletion cascades
--            applications and nulls audit actor ids, so departing staff are
--            disabled instead: the GoTrue ban (set by the server action) blocks
--            sign-in and token refresh, and profiles.is_active is the console's
--            state of record. Rows stay intact for approvals and audit. An
--            access token already issued keeps working until its short TTL —
--            same limit as session revocation (KI-016).

-- 1) profiles.is_active --------------------------------------------------------
alter table public.profiles
  add column is_active boolean not null default true;

-- 2) fn_admin_revoke_sessions --------------------------------------------------
create or replace function public.fn_admin_revoke_sessions(p_user_id uuid)
returns integer
language plpgsql security definer volatile
set search_path = public
as $$
declare
  v_count integer := 0;
begin
  if public.is_admin() is not true then
    raise exception 'Only administrators may manage user sessions' using errcode = 'P0001';
  end if;

  if not exists (select 1 from public.profiles where id = p_user_id) then
    raise exception 'User not found' using errcode = 'P0001';
  end if;

  -- auth.sessions -> auth.refresh_tokens is ON DELETE CASCADE, so this revokes
  -- every refresh token issued to the account in one statement.
  delete from auth.sessions where user_id = p_user_id;
  get diagnostics v_count = row_count;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (
    (select auth.uid()),
    'admin.user_sessions_revoked',
    'user',
    p_user_id,
    jsonb_build_object('sessions_revoked', v_count)
  );

  return v_count;
end;
$$;

revoke execute on function public.fn_admin_revoke_sessions(uuid) from anon, public;
grant execute on function public.fn_admin_revoke_sessions(uuid) to authenticated;

-- 3) fn_admin_set_user_active --------------------------------------------------
create or replace function public.fn_admin_set_user_active(
  p_user_id uuid,
  p_active  boolean
) returns public.profiles
language plpgsql security definer volatile
set search_path = public
as $$
declare
  v_profile public.profiles;
begin
  if public.is_admin() is not true then
    raise exception 'Only administrators may manage users' using errcode = 'P0001';
  end if;

  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'User not found' using errcode = 'P0001';
  end if;

  if p_active is null then
    raise exception 'Active flag is required' using errcode = 'P0001';
  end if;

  -- Never strand the console with zero usable administrators.
  if p_active = false and v_profile.role = 'admin' and v_profile.is_active then
    if (
      select count(*) from public.profiles
      where role = 'admin' and is_active
    ) <= 1 then
      raise exception
        'The last active administrator cannot be deactivated - activate or promote another administrator first'
        using errcode = 'P0001';
    end if;
  end if;

  update public.profiles
     set is_active = p_active
   where id = p_user_id
  returning * into v_profile;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (
    (select auth.uid()),
    case when p_active then 'admin.user_activated' else 'admin.user_deactivated' end,
    'user',
    p_user_id,
    jsonb_build_object('full_name', v_profile.full_name, 'role', v_profile.role)
  );

  return v_profile;
end;
$$;

revoke execute on function public.fn_admin_set_user_active(uuid, boolean) from anon, public;
grant execute on function public.fn_admin_set_user_active(uuid, boolean) to authenticated;

-- 4) Expose is_active in the admin list ---------------------------------------
-- CREATE OR REPLACE cannot change a RETURNS TABLE shape, so the function is
-- dropped and recreated with the extra column. The signature is unchanged.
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
