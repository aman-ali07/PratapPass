"use client";

import { useState } from "react";

import { withdrawApplicationAction } from "@/app/student/requests/[id]/actions";
import { Button } from "@/components/ui/button";

/**
 * UX S-08: withdrawing is the applicant's only way out of a stalled chain, and
 * it is irreversible — so the button asks once, in plain words, before the form
 * posts. The confirmation is local state only: if the page is reloaded mid-way
 * nothing is withdrawn, because nothing was sent.
 */
export function WithdrawRequest({ applicationId }: { applicationId: string }) {
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-md border border-border px-4 py-3">
        <p className="max-w-md text-sm text-muted-foreground">
          No longer need this pass? You can end the request yourself until a
          reviewer gives the final approval.
        </p>
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={() => setConfirming(true)}
        >
          Withdraw request
        </Button>
      </div>
    );
  }

  return (
    <form
      action={withdrawApplicationAction}
      className="mt-6 grid gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-4 py-3"
    >
      <input type="hidden" name="applicationId" value={applicationId} />
      <div>
        <p className="text-sm font-medium">Withdraw this request?</p>
        <p className="mt-1 max-w-md text-sm text-muted-foreground">
          This ends the request now. The approval chain closes and no gate pass
          is issued. If you need to travel later, you would file a new request.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="destructive" className="min-h-11">
          Yes, withdraw it
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="min-h-11"
          onClick={() => setConfirming(false)}
        >
          Keep the request
        </Button>
      </div>
    </form>
  );
}
