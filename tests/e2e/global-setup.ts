import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Local runs hit the same database as `supabase start`. The sign-in limiter
 * (10 attempts / 5 min per account, 300 / 5 min per IP) is real app behaviour
 * and stays enforced, but repeated suite runs from one machine exhaust the
 * window and then fail at sign-in. The counters are ephemeral cache rows, so
 * the harness clears them once before the run; nothing else is touched.
 *
 * This must fail loudly when Postgres is unreachable: without the stack every
 * test would fail anyway, and a silent skip would hide the real cause.
 */
export default function globalSetup() {
  const envFile = resolve(process.cwd(), ".env.local");
  if (existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }
  const dbUrl =
    process.env.SUPABASE_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

  execFileSync(
    "psql",
    [
      dbUrl,
      "-X",
      "-q",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      "delete from public.rate_limit_buckets",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}
