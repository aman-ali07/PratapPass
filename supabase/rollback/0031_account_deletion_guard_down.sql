-- Manual rollback for 0031_account_deletion_guard.sql. NOT a migration; never
-- applied by `supabase db push`/`db reset`. Dropping the guard restores the
-- previous behaviour: deletion of a history-bearing profile still fails, but as
-- a raw foreign-key violation instead of the named contract error.
drop trigger if exists profiles_forbid_historical_delete on public.profiles;
drop function if exists public.forbid_historical_account_delete();
