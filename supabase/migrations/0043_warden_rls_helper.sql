-- 0043_warden_rls_helper.sql ----------------------------------------------------
-- S-02 follow-up: break the policy recursion introduced by 0042.
--
-- 0042's `applications_select_warden` looked up `approval_steps` directly. The
-- step policies look back at `gate_pass_applications` (e.g. steps_select_student_own),
-- so a warden SELECT on an application re-entered the same policy and Postgres
-- aborted with "infinite recursion detected in policy". The document and action
-- policies hit the same cycle through their join to `approval_steps`.
--
-- The project's established fix is a SECURITY DEFINER scope helper (see
-- `get_user_role` / `get_user_department` in 0004): the definer owns these
-- tables, so the inner lookup does not re-enter RLS. `fn_application_has_warden_step`
-- answers one boolean for one UUID and is the only new surface a warden gains.

create or replace function public.fn_application_has_warden_step(p_application_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.approval_steps
    where application_id = p_application_id
      and approver_role = 'warden'
  );
$$;

revoke execute on function public.fn_application_has_warden_step(uuid) from anon, public;
grant execute on function public.fn_application_has_warden_step(uuid) to authenticated;

-- Same scope, expressed through the helper.
drop policy if exists applications_select_warden on public.gate_pass_applications;
create policy applications_select_warden
  on public.gate_pass_applications for select to authenticated
  using (
    public.get_user_role((select auth.uid())) = 'warden'
    and public.fn_application_has_warden_step(id)
  );

drop policy if exists documents_select_warden on public.medical_documents;
create policy documents_select_warden
  on public.medical_documents for select to authenticated
  using (
    public.get_user_role((select auth.uid())) = 'warden'
    and public.fn_application_has_warden_step(application_id)
  );

drop policy if exists actions_select_warden on public.approval_actions;
create policy actions_select_warden
  on public.approval_actions for select to authenticated
  using (
    public.get_user_role((select auth.uid())) = 'warden'
    and public.fn_application_has_warden_step(application_id)
  );
