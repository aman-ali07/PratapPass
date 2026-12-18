"use client";

import { useActionState, useEffect, useId, useRef } from "react";

import { bulkAssignDepartmentAction } from "@/app/admin/users/actions";
import { AdminFormMessage } from "@/components/admin/form-message";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { initialAdminActionState } from "@/lib/admin/form-state";
import type { DepartmentOption } from "@/lib/admin/users";

const SELECT_CLASS =
  "h-9 max-sm:min-h-11 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/70 md:text-sm dark:bg-input/30";

/**
 * S-15: bulk department assignment for the students matching the current
 * filters. The filters travel as hidden fields; the server action re-resolves
 * the batch from them, so nothing depends on ids held in the browser.
 */
export function BulkDepartmentForm({
  departments,
  q,
  dept,
  scopeLabel,
}: {
  departments: DepartmentOption[];
  q: string;
  dept: string;
  /** Human description of the batch, e.g. "3 students with no department". */
  scopeLabel: string;
}) {
  const [state, formAction, pending] = useActionState(
    bulkAssignDepartmentAction,
    initialAdminActionState,
  );
  const formRef = useRef<HTMLFormElement>(null);
  const departmentField = useId();
  const confirmField = useId();

  // Keep the filter fields after a success; only the chosen department resets.
  useEffect(() => {
    if (state.status === "success") formRef.current?.reset();
  }, [state]);

  return (
    <form ref={formRef} action={formAction} noValidate className="grid gap-3">
      <AdminFormMessage state={state} />
      <input type="hidden" name="q" value={q} />
      <input type="hidden" name="dept" value={dept} />

      <div className="grid gap-1.5 sm:max-w-sm">
        <Label htmlFor={departmentField}>Department</Label>
        <select
          id={departmentField}
          name="departmentId"
          required
          defaultValue=""
          className={SELECT_CLASS}
        >
          <option value="" disabled>
            Choose a department
          </option>
          {departments.map((department) => (
            <option key={department.id} value={department.id}>
              {department.name} ({department.code})
            </option>
          ))}
        </select>
      </div>

      <div className="flex items-start gap-2 text-sm">
        <input
          id={confirmField}
          type="checkbox"
          name="confirm"
          value="yes"
          required
          className="mt-0.5 size-4 accent-foreground"
        />
        <label htmlFor={confirmField}>
          Assign the chosen department to all{" "}
          <span className="font-medium">{scopeLabel}</span>.
        </label>
      </div>

      <Button type="submit" variant="secondary" size="sm" disabled={pending} className="w-fit">
        {pending ? "Assigning…" : "Assign department"}
      </Button>
    </form>
  );
}
