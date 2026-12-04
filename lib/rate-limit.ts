import "server-only";

import { createHash } from "node:crypto";

import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Database-backed rate limiting (KI-009). The counter lives in Postgres because
 * serverless instances are ephemeral and a per-process counter would reset on
 * every deploy/cold start (see migration 0021).
 *
 * Keys never store a raw IP or email: both are SHA-256 hashed first, so the
 * bucket table cannot be turned into a visitor log.
 */
export type RateLimitPolicy = { limit: number; windowSeconds: number };

export const RATE_LIMITS = {
  /** Per account: 10 attempts / 5 min (credential stuffing). */
  signInAccount: { limit: 10, windowSeconds: 300 },
  /** Per source IP, broad enough for campus NAT: 300 attempts / 5 min. */
  signInIp: { limit: 300, windowSeconds: 300 },
  /** Per source IP: 20 registrations / hour. */
  signUp: { limit: 20, windowSeconds: 3600 },
  /** Per account: 3 reset mails / hour. */
  passwordReset: { limit: 3, windowSeconds: 3600 },
  /** Public QR classification: 120 requests / minute per IP. */
  gateVerify: { limit: 120, windowSeconds: 60 },
  /** Authenticated gate recording: 120 requests / minute per IP. */
  gateRecord: { limit: 120, windowSeconds: 60 },
} as const satisfies Record<string, RateLimitPolicy>;

/** Stable, non-reversible caller identity for a request's headers. */
export function callerFingerprint(headers: Headers): string {
  // Both headers are set by the platform edge on Vercel. Prefer `x-real-ip`;
  // when only `x-forwarded-for` is present take its LAST entry, the one the
  // nearest trusted proxy appended. The first entry can be client-supplied, so
  // using it would let a caller rotate its own bucket key and dodge the limit.
  const forwarded = headers.get("x-forwarded-for");
  const lastForwarded = forwarded?.split(",").pop()?.trim();
  const ip = headers.get("x-real-ip")?.trim() || lastForwarded || "unknown";
  return digest(ip);
}

/** Hash a value before it becomes a bucket key (email, user id, ...). */
export function digest(value: string): string {
  return createHash("sha256").update(value.trim().toLowerCase()).digest("hex").slice(0, 32);
}

/**
 * Record one hit and report whether the caller is over the allowance.
 *
 * Runs with the service-role client: `fn_rate_limit_hit` is not granted to
 * `anon`/`authenticated` (migration 0026), because a client that can call it
 * can pass a one-second window and reset its own counter.
 *
 * A database or configuration error fails open with a log line: the database
 * is already the dependency every protected flow needs, so failing closed would
 * turn a blip into a total outage. `true` means "limited".
 */
export async function isRateLimited(
  bucket: string,
  policy: RateLimitPolicy,
): Promise<boolean> {
  try {
    const admin = createSupabaseAdminClient();
    const { data, error } = await admin.rpc("fn_rate_limit_hit", {
      p_bucket: bucket.slice(0, 200),
      p_limit: policy.limit,
      p_window_seconds: policy.windowSeconds,
    });

    if (error) {
      console.error("rate limit check failed:", error.message, error.code);
      return false;
    }
    return data !== true;
  } catch (error) {
    console.error(
      "rate limit unavailable:",
      error instanceof Error ? error.message : error,
    );
    return false;
  }
}

/** Copy used by both server actions and route handlers when a limit trips. */
export const RATE_LIMITED_MESSAGE =
  "Too many attempts — wait a few minutes and try again.";
