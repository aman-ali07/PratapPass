import { NextResponse } from "next/server";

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
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Cron secret required." } },
      { status: 401 },
    );
  }

  try {
    const admin = createSupabaseAdminClient();
    const { removed } = await purgeExpiredDocuments(admin, admin);
    return NextResponse.json({ removed, retentionDays: RETENTION_DAYS });
  } catch (error) {
    console.error(
      "medical-document purge failed:",
      error instanceof Error ? error.message : error,
    );
    return NextResponse.json(
      { error: { code: "internal_error", message: "The purge could not be completed." } },
      { status: 500 },
    );
  }
}

export const GET = purgeDocuments;
export const POST = purgeDocuments;
