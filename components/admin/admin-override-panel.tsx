"use client";

import { useActionState, useState } from "react";

import { adminDecideApplicationAction } from "@/app/admin/applications/actions";
import { initialApplicationState } from "@/lib/application/form-state";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const ACTIONS = [
  { value: "approve", label: "Approve", hint: "Skips the chain and issues the pass" },
  { value: "reject", label: "Reject", hint: "Ends the request and notifies the student" },
] as const;

type OverrideAction = (typeof ACTIONS)[number]["value"];

/**
 * An administrator bypasses the approval chain here. The database function
 * `fn_admin_decide_application` remains the authority: it re-checks the role,
 * cancels open steps, writes the `admin_override` history row and the audit
 * entry. Nothing is preselected — this is a deliberate, exceptional action, and
 * a rejection (which ends the request) needs its own confirmation.
 */
export function AdminOverridePanel({
  applicationId,
  allowApprove,
}: {
  applicationId: string;
  /** False once the expected return time has passed (0054 refuses approval). */
  allowApprove: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    adminDecideApplicationAction,
    initialApplicationState,
  );
  const [selected, setSelected] = useState<OverrideAction | null>(null);
  const [rejectConfirmed, setRejectConfirmed] = useState(false);
  const available = allowApprove ? ACTIONS : ACTIONS.filter((a) => a.value === "reject");
  const wantsRemarks = selected === "reject";
  const rejectUnconfirmed = selected === "reject" && !rejectConfirmed;
  const canSubmit = selected !== null && !rejectUnconfirmed && !pending;
  const remarksError = state.fieldErrors.remarks?.join(" ");
  const actionError = state.fieldErrors.action?.join(" ");

  function choose(value: OverrideAction) {
    setSelected(value);
    if (value !== "reject") setRejectConfirmed(false);
  }

  return (
    <form action={formAction} noValidate className="grid gap-3">
      {state.status === "error" && state.message && (
        <p
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {state.message}
        </p>
      )}

      <input type="hidden" name="applicationId" value={applicationId} />

      <p className="text-sm text-muted-foreground">
        This decision is recorded as an administrator override: open approval
        steps are marked <span className="font-medium">not reviewed</span>, never
        approved, and the audit log records who acted and why.
      </p>

      <fieldset
        className={allowApprove ? "grid gap-2 sm:grid-cols-2" : "grid gap-2"}
        aria-describedby={actionError ? "override-action-error" : "override-action-help"}
      >
        <legend className="sr-only">Administrator decision</legend>
        {available.map((option) => (
          <label
            key={option.value}
            className={
              selected === option.value
                ? "flex cursor-pointer flex-col rounded-md border border-primary bg-primary/10 px-3 py-2 text-sm"
                : "flex cursor-pointer flex-col rounded-md border border-border px-3 py-2 text-sm hover:bg-muted"
            }
          >
            <input
              type="radio"
              name="action"
              value={option.value}
              checked={selected === option.value}
              onChange={() => choose(option.value)}
              className="sr-only"
            />
            <span className="font-medium">{option.label}</span>
            <span className="text-xs text-muted-foreground">{option.hint}</span>
          </label>
        ))}
      </fieldset>
      {actionError ? (
        <p id="override-action-error" role="alert" className="text-sm text-destructive">
          {actionError}
        </p>
      ) : (
        !selected && (
          <p id="override-action-help" className="text-xs text-muted-foreground">
            {allowApprove
              ? "Choose approve or reject to continue."
              : "Approval is blocked because the expected return time has passed; the request can still be rejected."}
          </p>
        )
      )}

      {wantsRemarks && (
        <div className="grid gap-1.5">
          <Label htmlFor="override-remarks">Remarks (required)</Label>
          <Textarea
            id="override-remarks"
            name="remarks"
            rows={3}
            required
            maxLength={1000}
            defaultValue={state.submitted?.["remarks"] ?? ""}
            placeholder="State the reason for rejecting this request."
            aria-invalid={Boolean(remarksError)}
            aria-describedby={remarksError ? "override-remarks-error" : undefined}
          />
          {remarksError && (
            <p id="override-remarks-error" role="alert" className="text-sm text-destructive">
              {remarksError}
            </p>
          )}
        </div>
      )}

      {selected === "reject" && (
        <div className="grid gap-1 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
          <p className="font-medium">Rejecting ends this request.</p>
          <p className="text-xs text-muted-foreground">
            The student is notified and cannot reopen it; they would have to file a new
            application.
          </p>
          <label className="mt-1 flex items-center gap-2">
            <input
              type="checkbox"
              checked={rejectConfirmed}
              onChange={(event) => setRejectConfirmed(event.target.checked)}
            />
            <span>Yes, reject this request</span>
          </label>
        </div>
      )}

      <Button type="submit" disabled={!canSubmit} className="w-full sm:w-fit">
        {pending
          ? "Recording…"
          : selected === "approve"
            ? "Override and approve"
            : selected === "reject"
              ? "Override and reject"
              : "Choose a decision"}
      </Button>
    </form>
  );
}
