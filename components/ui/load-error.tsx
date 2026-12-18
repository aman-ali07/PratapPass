"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { Button } from "@/components/ui/button";

/**
 * UX S-16: a failed load used to be a dead end — every screen told the reader to
 * "refresh the page" and offered nothing to press. Server-rendered data is
 * re-fetched by `router.refresh()`, so one button is a real retry, not a page
 * reload that discards scroll position and form state.
 *
 * `title` names the surface in the caller's own words ("The queue could not be
 * loaded."), because that sentence is page copy; the retry and the explanation
 * are the part that must read the same everywhere.
 */
export function LoadError({ title, detail }: { title: string; detail?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <div role="alert" className="grid justify-items-start gap-2 text-sm">
      <p className="font-medium text-destructive">{title}</p>
      <p className="text-muted-foreground">
        {detail ??
          "This is usually a short connection problem. Try again — if it keeps failing, contact the administration office."}
      </p>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={pending}
        onClick={() => startTransition(() => router.refresh())}
      >
        {pending ? "Reloading…" : "Try again"}
      </Button>
    </div>
  );
}
