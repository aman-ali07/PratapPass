-- 0031_account_deletion_guard.sql ---------------------------------------------
-- Database audit (2026-12-04) — "delete user" already failed for any account
-- with history, but it failed as a raw foreign-key violation from whichever
-- RESTRICT/NO ACTION constraint Postgres happened to hit first. That reads like
-- a bug to an operator and made `0019`'s comment ("Account deletion cascades
-- applications") look true when it is not: the cascade removes the student's
-- side of the row, then the append-only history still points at that profile.
--
-- The invariant is deliberate (D-014): approvals, gate scans and audit entries
-- must keep their actor, so the account is deactivated, never erased. This
-- migration turns that from an emergent behaviour into a stated contract — a
-- BEFORE DELETE guard on profiles raises one named, actionable error instead of
-- an arbitrary constraint name, and it runs before any cascade does.
--
-- A freshly provisioned account has no history, so the admin provisioning
-- rollback in `app/admin/users/actions.ts` keeps working (it only deletes the
-- account it created moments earlier, and `tests/fixtures/account-lifecycle.sql`
-- pins both halves of that contract).
--
-- The guard checks exactly the columns that block deletion today. If a future
-- migration adds a new reference to profiles, this guard does not need to
-- change to stay correct (the FK still enforces it) — it only needs updating to
-- keep the error legible.

create or replace function public.forbid_historical_account_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.approval_actions where actor_id = old.id)
     or exists (select 1 from public.approval_steps
                where assigned_to = old.id or decided_by = old.id)
     or exists (select 1 from public.gate_verification_logs where gate_user_id = old.id)
     or exists (select 1 from public.medical_documents where uploaded_by = old.id)
     or exists (select 1 from public.audit_logs where actor_id = old.id)
  then
    raise exception
      'This account has workflow history and cannot be deleted; deactivate it instead'
      using
        errcode = 'P0001',
        hint = 'Approvals, gate scans and audit entries must keep their actor. '
               'Use fn_admin_set_user_active(id, false) to disable sign-in.';
  end if;
  return old;
end;
$$;

create trigger profiles_forbid_historical_delete
  before delete on public.profiles
  for each row execute function public.forbid_historical_account_delete();
