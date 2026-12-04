-- 0028_rate_limit_prune_service_only.sql ---------------------------------------
-- Backend audit (2026-12-04) — 0021 revoked EXECUTE `from public` and granted
-- `service_role`, but that does not remove the *direct* grants Supabase's
-- default privileges place on every new function in `public`. Verified:
-- `has_function_privilege('anon', 'fn_rate_limit_prune(int)', 'execute')`
-- returned true, so the function was reachable with the public anon key.
--
-- The function deletes every bucket whose window started more than
-- `p_older_than_seconds` ago (minimum 60). Because a bucket's `window_start` is
-- fixed at its first hit, an anonymous client could wait 60 seconds and then
-- prune its own sign-in / gate-verify bucket, resetting the counter to 1 and
-- buying a fresh allowance on demand — the same bypass 0026 closed for
-- `fn_rate_limit_hit`, through the neighbouring function.
--
-- Maintenance is a server concern (the email-outbox cron route), so the
-- function only needs the service role.

revoke all on function public.fn_rate_limit_prune(int)
  from public, anon, authenticated;
grant execute on function public.fn_rate_limit_prune(int) to service_role;

-- `fn_purge_expired_medical_documents` re-checks `is_admin()` internally, so
-- anon cannot purge; revoke the default PUBLIC grant anyway (least privilege on
-- a function that deletes rows and private-bucket objects). `authenticated`
-- keeps EXECUTE because the admin console calls it with the admin's own
-- session.
revoke all on function public.fn_purge_expired_medical_documents(int, boolean, uuid[])
  from public, anon;
grant execute on function public.fn_purge_expired_medical_documents(int, boolean, uuid[])
  to authenticated, service_role;

comment on function public.fn_rate_limit_prune(int) is
  'Deletes stale rate-limit buckets. EXECUTE is service-role only (0028): a client that can prune can reset its own window.';
