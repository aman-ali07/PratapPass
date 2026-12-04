"use server";

import { revalidatePath } from "next/cache";

import { type AdminActionState } from "@/lib/admin/form-state";
import { requireAdmin } from "@/lib/auth/require-admin";
import { purgeExpiredDocuments } from "@/lib/documents/retention";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Manual retention run from the admin console (KI-008). The database function
 * re-checks the admin role; this action exists so the service-role storage
 * client is only ever constructed server-side after that check.
 */
export async function purgeDocumentsAction(): Promise<AdminActionState> {
  const { supabase } = await requireAdmin("/admin/documents");

  try {
    const admin = createSupabaseAdminClient();
    const { removed } = await purgeExpiredDocuments(supabase, admin);
    revalidatePath("/admin/documents");

    return {
      status: "success",
      message:
        removed === 0
          ? "No documents are due for purge."
          : `Purged ${removed} document${removed === 1 ? "" : "s"} and their storage objects.`,
      fieldErrors: {},
      resetKey: Date.now(),
    };
  } catch (error) {
    console.error(
      "manual document purge failed:",
      error instanceof Error ? error.message : error,
    );
    return {
      status: "error",
      message: "The purge could not be completed — check the server logs and retry.",
      fieldErrors: {},
    };
  }
}
