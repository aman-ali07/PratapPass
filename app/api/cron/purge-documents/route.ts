import { NextResponse } from "next/server";

import type { CronPurgeDocumentsResponseBody } from "@/lib/api/contracts";
import { jsonError } from "@/lib/api/json-error";
import { isAuthorizedCron } from "@/lib/cron/auth";
import { RETENTION_DAYS, purgeExpiredDocuments } from "@/lib/documents/retention";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * Monthly medical-document retention job (KI-008). The HTTP route exists so a
 * scheduler can run it without a human; the same operation is exposed to
 * admins at /admin/documents.
 */
async function purgeDocuments(request: Request) {
  if (!isAuthorizedCron(request)) {
    return jsonError(401, "unauthorized", "Cron secret required.");
  }

  try {
    const admin = createSupabaseAdminClient();
    const { removed } = await purgeExpiredDocuments(admin, admin);
    const body: CronPurgeDocumentsResponseBody = { removed, retentionDays: RETENTION_DAYS };
    return NextResponse.json(body);
  } catch (error) {
    console.error(
      "medical-document purge failed:",
      error instanceof Error ? error.message : error,
    );
    return jsonError(500, "internal_error", "The purge could not be completed.");
  }
}

export const GET = purgeDocuments;
export const POST = purgeDocuments;
