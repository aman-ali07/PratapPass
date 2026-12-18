"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";

/**
 * UX S-11: previews are deliberately short-lived (`/api/documents/[id]` mints a
 * 300 s signed URL and audits every issue), so a reviewer who gets interrupted
 * comes back to an opaque storage error. The TTL is a security control and is
 * not extended here — instead the row remembers when it opened a preview and,
 * once that link is past its life, says so and offers a one-click re-mint.
 */
const PREVIEW_TTL_MS = 5 * 60 * 1000;

export function DocumentPreview({
  documentId,
  label,
}: {
  documentId: string;
  label: string;
}) {
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    if (openedAt === null) return;
    // Without this the notice would only appear on a re-render that never comes.
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [openedAt]);

  const expired = openedAt !== null && now !== null && now - openedAt > PREVIEW_TTL_MS;

  return (
    <div className="grid justify-items-end gap-1">
      {expired && (
        <p role="status" className="text-right text-xs text-muted-foreground">
          That preview link has expired. Reopen it for another five minutes.
        </p>
      )}
      <Button
        render={
          <a
            href={`/api/documents/${documentId}`}
            target="_blank"
            rel="noopener"
            aria-label={
              expired ? `Reopen preview of ${label}` : `Preview ${label} in a new tab`
            }
            onClick={() => setOpenedAt(Date.now())}
          />
        }
        variant="outline"
        size="sm"
      >
        {expired ? "Reload preview" : "Preview"}
      </Button>
    </div>
  );
}
