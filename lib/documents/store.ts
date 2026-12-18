import "server-only";

import { DOCUMENT_EXTENSIONS, sniffDocumentMime } from "@/lib/documents/magic";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { documentFileSchema } from "@/lib/validation/application";
import { fieldErrorsFrom } from "@/lib/validation/field-errors";

/**
 * The one row shape `fn_submit_application` / `fn_submit_relaxation_request`
 * accept in `p_docs`. A type alias rather than an interface: PostgREST's `Json`
 * parameter needs an implicit index signature, which only object-literal types
 * get.
 */
export type StoredDocument = {
  storage_path: string;
  content_type: string;
  byte_size: number;
  label: string;
};

export type StoreDocumentResult =
  | { ok: true; doc: StoredDocument }
  | { ok: false; message: string; fieldErrors: Record<string, string[]> };

/**
 * Server-mediated document upload (D-016): the browser never receives a bucket
 * write credential. The object path is `{application_id}/{uuid}.{ext}` and is
 * final before the row exists (0008); a submission that fails afterwards must
 * call `removeStoredDocument` so no orphaned file is left behind.
 *
 * Magic bytes decide the stored content type; the declared `File.type` is a
 * client claim only. A claim/content mismatch disqualifies the file — a renamed
 * executable "photo.jpg" must be stopped here, not at the gate.
 */
export async function storeMedicalDocument(
  applicationId: string,
  file: File,
  label: string,
): Promise<StoreDocumentResult> {
  const declared = documentFileSchema.safeParse(file);
  if (!declared.success) {
    return {
      ok: false,
      message: "The document was rejected before upload.",
      fieldErrors: fieldErrorsFrom(declared.error),
    };
  }

  const bytes = await file.arrayBuffer();
  const sniffed = sniffDocumentMime(new Uint8Array(bytes.slice(0, 8)));
  if (sniffed === null || sniffed !== file.type) {
    return {
      ok: false,
      message: "This file is not what it claims to be — PDF, JPG and PNG files only.",
      fieldErrors: { document: ["Content does not match the declared format"] },
    };
  }

  const docPath = `${applicationId}/${crypto.randomUUID()}.${DOCUMENT_EXTENSIONS[sniffed]}`;
  const { error } = await createSupabaseAdminClient()
    .storage.from("medical-documents")
    .upload(docPath, bytes, { contentType: sniffed, upsert: false });
  if (error) {
    // Nothing was written to the DB yet; the object failed to land.
    console.error("medical-document upload failed:", error.message);
    return {
      ok: false,
      message: "The document could not be stored — please try again.",
      fieldErrors: {},
    };
  }

  return {
    ok: true,
    doc: { storage_path: docPath, content_type: sniffed, byte_size: file.size, label },
  };
}

/**
 * Best-effort removal for a submission that failed after the upload. A failure
 * here is logged, never swallowed into silence: an orphaned object is a storage
 * cost and a retention question, so the path must be in the logs to sweep it.
 */
export async function removeStoredDocument(storagePath: string): Promise<void> {
  const { error } = await createSupabaseAdminClient()
    .storage.from("medical-documents")
    .remove([storagePath]);
  if (error) {
    console.error(
      "orphan removal failed — inspect storage:",
      error.message,
      storagePath,
    );
  }
}
