"use client";

import { useActionState, useState } from "react";

import { deleteDepartmentAction } from "@/app/admin/departments/actions";
import { Button } from "@/components/ui/button";
import { initialAdminActionState } from "@/lib/admin/form-state";

export function DepartmentDeleteForm({
  department,
}: {
  department: { id: string; name: string };
}) {
  const [state, formAction, pending] = useActionState(
    deleteDepartmentAction,
    initialAdminActionState,
  );
  // Deletion is irreversible from the UI, so the first click only reveals the
  // confirmation; the destructive submit needs a second, explicit click.
  const [confirming, setConfirming] = useState(false);

  return (
    <form action={formAction} className="grid gap-3">
      <input type="hidden" name="departmentId" value={department.id} />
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
            Permanently delete “{department.name}”? This cannot be undone.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              variant="destructive"
              disabled={pending}
              className="w-full sm:w-fit"
            >
              {pending ? "Deleting…" : `Yes, delete ${department.name}`}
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
          Delete {department.name}
        </Button>
      )}
    </form>
  );
}
