-- 0040_signup_department.sql ------------------------------------------------
-- S-01 of docs/ux/UX_STRATEGY.md: students choose their department when they
-- register.
--
-- Two gaps close here:
--   * `handle_new_user` never carried a department, so every self-registered
--     student started with `department_id = NULL` and `fn_submit_application`
--     refused them until an admin intervened (KI-001).
--   * `departments` is readable only by authenticated users (0001), so the
--     anonymous registration page could not offer the list to choose from.
--
-- The signup form posts a department id. The trigger accepts it only when it
-- matches a real row, comparing as text so malformed metadata cannot raise
-- inside the auth trigger. An unmatched id fails closed to NULL, which
-- `fn_submit_application` already refuses with an actionable message — the
-- same recoverable state that existed before this migration.

create or replace function public.fn_public_departments()
returns table (id uuid, name text, code text)
language sql stable security definer
set search_path = public
as $$
  select d.id, d.name, d.code
  from public.departments d
  order by d.name
$$;

revoke execute on function public.fn_public_departments() from public;
grant execute on function public.fn_public_departments() to anon, authenticated;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_residency  public.residency;
  v_department uuid;
begin
  if new.raw_user_meta_data ->> 'residency' in ('day_scholar', 'hosteller') then
    v_residency := (new.raw_user_meta_data ->> 'residency')::public.residency;
  end if;

  select d.id into v_department
  from public.departments d
  where d.id::text = new.raw_user_meta_data ->> 'department_id';

  insert into public.profiles (
    id, role, full_name, roll_number, residency, department_id
  ) values (
    new.id,
    'student',
    coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), 'New User'),
    nullif(btrim(new.raw_user_meta_data ->> 'roll_number'), ''),
    v_residency,
    v_department
  );
  return new;
end;
$$;
