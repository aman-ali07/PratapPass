import "server-only";

import { timingSafeEqual } from "node:crypto";

import { env } from "@/lib/env";

/**
 * Vercel cron authentication. Vercel sends `Authorization: Bearer $CRON_SECRET`
 * when CRON_SECRET is set on the project; the comparison is timing-safe so the
 * secret cannot be recovered byte-by-byte from response timing.
 */
export function isAuthorizedCron(request: Request): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return false;

  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/.exec(header);
  if (!match) return false;

  const provided = Buffer.from(match[1].trim());
  const expected = Buffer.from(secret);
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

export const CRON_UNAUTHORIZED = {
  status: 401,
  body: { error: { code: "unauthorized", message: "Cron secret required." } },
} as const;
