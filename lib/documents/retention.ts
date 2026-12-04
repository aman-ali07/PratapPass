import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

/** KI-008: one year after the application reaches a terminal state. */
export const RETENTION_DAYS = 365;

const STORAGE_BUCKET = "medical-documents";
/** Supabase Storage removes in batches; keep each call well under the cap. */
const REMOVE_CHUNK = 50;

export type RetentionPreview = { count: number; ids: string[]; paths: string[] };

/**
 * Documents whose application has been terminal for at least the retention
 * window. Read-only: the database function runs in dry-run mode.
 */
export async function listExpiredDocuments(
  supabase: SupabaseClient<Database>,
): Promise<RetentionPreview> {
  const { data, error } = await supabase.rpc("fn_purge_expired_medical_documents", {
    p_retention_days: RETENTION_DAYS,
    p_dry_run: true,
  });
  if (error) throw new Error(error.message);

  const rows = data ?? [];
  return {
    count: rows.length,
    ids: rows.map((row) => row.document_id),
    paths: rows.map((row) => row.storage_path),
  };
}

/**
 * Delete the expired storage objects first, then the rows (and their audit
 * entries). If storage removal fails the rows stay, so the next run retries the
 * same batch instead of leaving documents that no row points at.
 *
 * The purge RPC receives the exact ids removed from Storage above. Recomputing
 * "expired" inside the RPC would delete a document that crossed the boundary
 * between the preview and the purge, leaving its file in the bucket forever.
 */
export async function purgeExpiredDocuments(
  supabase: SupabaseClient<Database>,
  admin: SupabaseClient<Database>,
): Promise<{ removed: number }> {
  const preview = await listExpiredDocuments(supabase);
  if (preview.ids.length === 0) return { removed: 0 };

  for (let index = 0; index < preview.paths.length; index += REMOVE_CHUNK) {
    const chunk = preview.paths.slice(index, index + REMOVE_CHUNK);
    const { error } = await admin.storage.from(STORAGE_BUCKET).remove(chunk);
    if (error) {
      throw new Error(`storage removal failed: ${error.message}`);
    }
  }

  const { data, error } = await supabase.rpc("fn_purge_expired_medical_documents", {
    p_retention_days: RETENTION_DAYS,
    p_dry_run: false,
    p_document_ids: preview.ids,
  });
  if (error) throw new Error(error.message);

  return { removed: data?.length ?? 0 };
}
