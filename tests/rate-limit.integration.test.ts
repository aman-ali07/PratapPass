import "./helpers";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { psql } from "./helpers";

// `lib/rate-limit.ts` and the admin client import `server-only`, which throws
// outside a React Server Component graph. Vitest runs in plain Node, so the
// guard is stubbed here; the module under test is otherwise untouched.
vi.mock("server-only", () => ({}));

const { RATE_LIMITS, callerFingerprint, isRateLimited } = await import("@/lib/rate-limit");
const { createSupabaseAdminClient } = await import("@/lib/supabase/admin");

/**
 * Live rate-limit coverage (closes API_CONTRACT.md §7.2).
 *
 * `tests/api-handlers.test.ts` mocks `isRateLimited`, so until this file existed
 * nothing exercised the real path: `isRateLimited` → service-role RPC →
 * `fn_rate_limit_hit` → Postgres bucket. The failure mode that hides is the
 * silent one — the limiter fails OPEN on any error, so a broken RPC would let
 * every request through while the unit suite stayed green. These tests therefore
 * assert the persisted counter, not only the boolean.
 *
 * Every bucket name is unique to this run and deleted afterwards; the shared
 * local database is never reset.
 */

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const realBucket = (ip: string) => `gate:verify:${callerFingerprint(new Headers({ "x-real-ip": ip }))}`;
const testBucket = (label: string) => `rl-test:${RUN}:${label}`;

function bucketRow(bucket: string): { hits: number; window_start: string } | null {
  const rows = psql(
    `select json_build_object('hits', hits, 'window_start', window_start)
       from public.rate_limit_buckets
      where bucket = '${bucket.replaceAll("'", "''")}'`,
  );
  return rows.length === 0 ? null : (JSON.parse(rows) as { hits: number; window_start: string });
}

function deleteBuckets() {
  psql(`delete from public.rate_limit_buckets where bucket like 'rl-test:${RUN}:%'`);
}

beforeAll(() => {
  deleteBuckets();
  // Remove the real-format buckets this run will use, so a previous failed run
  // cannot leave a counter that changes the expected boundary.
  for (const ip of ["198.51.100.42", "198.51.100.43"]) {
    psql(`delete from public.rate_limit_buckets where bucket = '${realBucket(ip)}'`);
  }
});

afterAll(() => {
  deleteBuckets();
  for (const ip of ["198.51.100.42", "198.51.100.43"]) {
    psql(`delete from public.rate_limit_buckets where bucket = '${realBucket(ip)}'`);
  }
});

describe("isRateLimited against Postgres (live)", () => {
  it("allows exactly the configured number of hits, then denies the next", async () => {
    const bucket = realBucket("198.51.100.42");
    const { limit } = RATE_LIMITS.gateVerify;

    for (let hit = 1; hit <= limit; hit += 1) {
      await expect(isRateLimited(bucket, RATE_LIMITS.gateVerify)).resolves.toBe(false);
    }

    // The persisted counter proves the RPC actually ran: `isRateLimited` also
    // returns `false` when it fails open, so a boolean-only assertion would
    // pass against a dead database.
    expect(bucketRow(bucket)?.hits).toBe(limit);

    await expect(isRateLimited(bucket, RATE_LIMITS.gateVerify)).resolves.toBe(true);
    await expect(isRateLimited(bucket, RATE_LIMITS.gateVerify)).resolves.toBe(true);

    // Denied requests still increment the counter; they do not extend the window.
    expect(bucketRow(bucket)?.hits).toBe(limit + 2);
  });

  it("keeps distinct callers in separate buckets", async () => {
    const policy = { limit: 2, windowSeconds: 60 };
    const alice = testBucket("alice");
    const bob = testBucket("bob");
    expect(alice).not.toBe(bob);

    await expect(isRateLimited(alice, policy)).resolves.toBe(false);
    await expect(isRateLimited(alice, policy)).resolves.toBe(false);
    await expect(isRateLimited(alice, policy)).resolves.toBe(true);

    // Bob is unaffected by Alice exhausting her allowance.
    await expect(isRateLimited(bob, policy)).resolves.toBe(false);
    expect(bucketRow(bob)?.hits).toBe(1);
  });

  it("keys the real bucket by route plus a hash, never the raw address", async () => {
    const ip = "198.51.100.43";
    const bucket = realBucket(ip);
    // Independent of the boundary test: start from an empty counter.
    psql(`delete from public.rate_limit_buckets where bucket = '${bucket}'`);

    expect(bucket).toMatch(/^gate:verify:[0-9a-f]{32}$/);
    expect(bucket).not.toContain(ip);
    expect(bucket.startsWith("gate:verify:")).toBe(true);

    await expect(isRateLimited(bucket, RATE_LIMITS.gateVerify)).resolves.toBe(false);

    // `callerFingerprint` hashes before the value reaches the database, so the
    // stored key cannot be turned back into a visitor log.
    const stored = psql(
      `select bucket from public.rate_limit_buckets where bucket = '${bucket}'`,
    );
    expect(stored).toBe(bucket);

    psql(`delete from public.rate_limit_buckets where bucket = '${bucket}'`);
  });

  it("prunes windows older than the cutoff and keeps fresh rows", async () => {
    const stale = testBucket("stale");
    const fresh = testBucket("fresh");
    psql(
      `insert into public.rate_limit_buckets (bucket, window_start, hits) values
         ('${stale}', now() - interval '2 hours', 7),
         ('${fresh}', now(), 1)`,
    );
    expect(bucketRow(stale)).not.toBeNull();
    expect(bucketRow(fresh)).not.toBeNull();

    const admin = createSupabaseAdminClient();
    const { data, error } = await admin.rpc("fn_rate_limit_prune", {
      p_older_than_seconds: 3600,
    });

    expect(error).toBeNull();
    // Narrow instead of asserting: `rpc` is typed loosely, and a non-number
    // answer would mean the function's contract changed.
    if (typeof data !== "number") {
      throw new Error(`fn_rate_limit_prune returned ${typeof data}, expected number`);
    }
    expect(data).toBeGreaterThanOrEqual(1);

    expect(bucketRow(stale)).toBeNull();
    expect(bucketRow(fresh)).not.toBeNull();
  });
});
