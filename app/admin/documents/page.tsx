import type { Metadata } from "next";

import { PurgeDocumentsForm } from "@/components/admin/purge-documents-form";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireAdmin } from "@/lib/auth/require-admin";
import { RETENTION_DAYS, listExpiredDocuments } from "@/lib/documents/retention";

export const metadata: Metadata = { title: "Documents — PratapPass" };

/**
 * Medical-document retention console (KI-008). The scheduled cron route does
 * the same work automatically; this page exists so an admin can see the batch
 * and run it on demand (e.g. after a policy change).
 */
export default async function DocumentsPage() {
  const { supabase } = await requireAdmin("/admin/documents");

  let dueCount = 0;
  let loadError = false;
  try {
    dueCount = (await listExpiredDocuments(supabase)).count;
  } catch (error) {
    console.error(
      "retention preview failed:",
      error instanceof Error ? error.message : error,
    );
    loadError = true;
  }

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Medical documents</h1>
        <p className="text-sm text-muted-foreground">
          Retention and purge status for uploaded medical certificates.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">One-year retention</CardTitle>
          <CardDescription>
            Documents are kept for {RETENTION_DAYS} days after the application
            reaches a final state (approved, rejected or completed), then the
            stored file and its row are deleted. The monthly cron route performs
            this automatically.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {loadError ? (
            <p
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              The retention preview could not be loaded. Check the server logs.
            </p>
          ) : (
            <p className="text-sm">
              <span className="font-medium">{dueCount}</span>{" "}
              {dueCount === 1 ? "document is" : "documents are"} past the
              retention window.
            </p>
          )}
          <PurgeDocumentsForm dueCount={dueCount} />
          <p className="text-xs text-muted-foreground">
            Storage objects are removed first. If that fails, the rows are kept
            and the next run retries the same batch.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
