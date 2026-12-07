-- 0034_deny_suspended_accounts.sql ---------------------------------------------
-- Authorization QA finding A-01 (ROLE_PERMISSION_MATRIX.md, QA_REPORT §33):
-- deactivating an account (profiles.is_active = false) only banned sign-in in
-- GoTrue. `get_user_role()` read `profiles.role` without looking at is_active,
-- so an access token issued BEFORE the ban still carried the full role: a
-- suspended student could read their applications/documents/passes and could
-- even mint a new application through `fn_submit_application`. Suspension was a
-- sign-in control, not an authorization control.
--
-- KI-016 already documents that a stateless access token lives until its TTL;
-- that limit is unavoidable. What is avoidable is honouring the role inside
-- that window. Every RLS policy and every workflow guard resolves the caller
-- through `get_user_role()`, so one change closes the whole surface at the
-- database boundary (the authority), not in the UI.
--
-- Return NULL (not 'student') for an inactive account: `is_admin()` then
-- evaluates NULL = 'admin' → NULL → false, and the role tests in the policies
-- (`role in (...)`, `role = 'student'`) fail closed.
--
-- Residual, intentional: `profiles_select_self` and `notifications_select_own`
-- key on auth.uid() rather than the role, so an already-issued token can still
-- read the holder's OWN profile row and notifications. Both are self-scoped and
-- carry no other user's data, and the profile row is what a re-activated user
-- needs on the next sign-in. Every cross-user and every workflow surface is
-- denied by this migration.

create or replace function public.get_user_role(uid uuid)
returns public.user_role
language sql stable security definer
set search_path = public
as $$
  select role
    from public.profiles
   where id = uid
     and is_active
$$;

-- CREATE OR REPLACE keeps the previous ACL, but re-assert it so a fresh
-- migration path (0001 grants, 0029 least-privilege pass) cannot drift.
revoke execute on function public.get_user_role(uuid) from anon, public;
grant execute on function public.get_user_role(uuid) to authenticated;
