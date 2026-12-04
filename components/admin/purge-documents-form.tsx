"use client";

import { useActionState } from "react";

import { purgeDocumentsAction } from "@/app/admin/documents/actions";
import { AdminFormMessage } from "@/components/admin/form-message";
import { Button } from "@/components/ui/button";
import { initialAdminActionState } from "@/lib/admin/form-state";

export function PurgeDocumentsForm({ dueCount }: { dueCount: number }) {
  const [state, formAction, pending] = useActionState(
    purgeDocumentsAction,
    initialAdminActionState,
  );

  return (
    <form action={formAction} className="grid gap-3">
      <AdminFormMessage state={state} />
      <Button
        type="submit"
        variant="destructive"
        disabled={pending || dueCount === 0}
        className="w-full sm:w-fit"
      >
        {pending
          ? "Purging…"
          : dueCount === 0
            ? "Nothing to purge"
            : `Purge ${dueCount} document${dueCount === 1 ? "" : "s"}`}
      </Button>
    </form>
  );
}
