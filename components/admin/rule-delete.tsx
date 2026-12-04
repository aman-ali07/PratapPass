"use client";

import { useActionState, useState } from "react";

import { deleteRuleAction } from "@/app/admin/rules/actions";
import { Button } from "@/components/ui/button";
import { initialAdminActionState } from "@/lib/admin/form-state";

export function RuleDeleteForm({ rule }: { rule: { id: string; label: string } }) {
  const [state, formAction, pending] = useActionState(
    deleteRuleAction,
    initialAdminActionState,
  );
  // Same two-step gate as DepartmentDeleteForm: one click must not destroy data.
  const [confirming, setConfirming] = useState(false);

  return (
    <form action={formAction} className="grid gap-3">
      <input type="hidden" name="ruleId" value={rule.id} />
      {state.status === "error" && state.message && (
        <p
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {state.message}
        </p>
      )}
      {confirming ? (
        <div className="grid gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3">
          <p className="text-sm text-destructive">
            Permanently delete the “{rule.label}” rule? This cannot be undone.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              variant="destructive"
              disabled={pending}
              className="w-full sm:w-fit"
            >
              {pending ? "Deleting…" : `Yes, delete ${rule.label}`}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setConfirming(false)}
              disabled={pending}
              className="w-full sm:w-fit"
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          variant="destructive"
          onClick={() => setConfirming(true)}
          className="w-full sm:w-fit"
        >
          Delete {rule.label}
        </Button>
      )}
    </form>
  );
}
