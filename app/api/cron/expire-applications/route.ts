import { NextResponse } from "next/server";

import type { CronExpireApplicationsResponseBody } from "@/lib/api/contracts";
import { jsonError } from "@/lib/api/json-error";
import { isAuthorizedCron } from "@/lib/cron/auth";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const BATCH_SIZE = 500;

/**
 * Closes requests that are still waiting on a reviewer after their expected
 * return time (0054). The rule is a deadline, not a preference: once that time
 * passes the trip it asked for cannot happen, so the request stops occupying a
 * reviewer's queue and the applicant is told it expired.
 *
 * `fn_expire_stale_applications` is idempotent and re-runs safely, so an
 * overlapping invocation cannot double-close a row.
 */
async function expireApplications(request: Request) {
  if (!isAuthorizedCron(request)) {
    return jsonError(401, "unauthorized", "Cron secret required.");
  }

  try {
    const admin = createSupabaseAdminClient();
    const { data, error } = await admin.rpc("fn_expire_stale_applications", {
      p_limit: BATCH_SIZE,
    });
    if (error) {
      console.error("application expiry failed:", error.message, error.code);
      return jsonError(500, "internal_error", "The expiry sweep could not be completed.");
    }

    const body: CronExpireApplicationsResponseBody = { expired: data ?? 0 };
    return NextResponse.json(body);
  } catch (error) {
    console.error(
      "application expiry threw:",
      error instanceof Error ? error.message : error,
    );
    return jsonError(500, "internal_error", "The expiry sweep could not be completed.");
  }
}

export const GET = expireApplications;
export const POST = expireApplications;
