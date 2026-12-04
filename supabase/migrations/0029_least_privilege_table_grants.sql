-- 0029_least_privilege_table_grants.sql ----------------------------------------
-- Supabase's bootstrap ACLs grant ALL on every new `public` table to `anon` and
-- `authenticated`. RLS was the only thing holding back those write grants, and
-- RLS does NOT govern TRUNCATE: a role with TRUNCATE can empty a table without
-- any policy being consulted. Client roles never issue DDL/DML directly in this
-- app (all writes go through SECURITY DEFINER functions or the service role),
-- so the extra capabilities are removed here as defense in depth.
--
-- This is hardening, not a fix for a remotely reachable hole: PostgREST only
-- emits SELECT/INSERT/UPDATE/DELETE, and `anon`/`authenticated` have no direct
-- SQL login. The grants are still worth removing so a future policy mistake
-- cannot turn into data loss.

-- 1. Privileges RLS cannot govern, plus the two DDL privileges no client needs.
revoke truncate, references, trigger on all tables in schema public
  from anon, authenticated;

-- 2. departments is written only by fn_admin_create/update/delete_department
--    (SECURITY DEFINER). Clients get the SELECT policy and nothing else.
revoke insert, update, delete on table public.departments
  from anon, authenticated;

-- 3. profiles rows are created by the auth.users trigger and changed through
--    the column-scoped self-update grant below or the service role.
revoke insert, delete on table public.profiles
  from anon, authenticated;

-- 4. Re-assert 0002's column scope (idempotent): table-wide UPDATE stays revoked,
--    students may only edit their own contact fields.
revoke update on table public.profiles from anon, authenticated;
grant update (full_name, phone) on table public.profiles to authenticated;

-- 5. New tables created by migrations (owned by `postgres`) must not inherit the
--    TRUNCATE/REFERENCES/TRIGGER bundle again. Supabase's `supabase_admin`
--    default ACL is not ours to change; see SECURITY.md for that residual.
alter default privileges in schema public
  revoke truncate, references, trigger on tables
  from anon, authenticated;
