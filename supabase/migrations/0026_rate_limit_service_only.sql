-- 0026_rate_limit_service_only.sql ----------------------------------------------
-- Backend audit (2026-12-03) — 0021 granted `fn_rate_limit_hit` to `anon` and
-- `authenticated`, which is a bypass of the limit it is supposed to enforce.
--
-- The policy (limit + window) is an argument, so any client holding the public
-- anon key could call the RPC directly:
--
--   * with `p_window_seconds = 1` on a bucket whose window is older than one
--     second, the counter resets to 1 — a fresh allowance on demand, and
--   * with the SHA-256 digest of a known address it can burn another account's
--     sign-in allowance.
--
-- The caller is always a server module (`lib/rate-limit.ts`), so the function
-- only needs the service role. Removing the client grants makes the RPC
-- unreachable from the browser and keeps the policy in one place (TypeScript)
-- instead of trusting values supplied over the wire.
revoke all on function public.fn_rate_limit_hit(text, int, int)
  from public, anon, authenticated;
grant execute on function public.fn_rate_limit_hit(text, int, int) to service_role;
