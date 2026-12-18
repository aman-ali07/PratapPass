"use client";

import { useActionState, useState } from "react";

import { decideApplicationAction } from "@/app/approver/actions";
import { initialApplicationState } from "@/lib/application/form-state";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const BASE_ACTIONS = [
  { value: "approve", label: "Approve", hint: "Passes this step" },
  { value: "request_info", label: "Request info", hint: "Paused until the student answers" },
  { value: "reject", label: "Reject", hint: "Ends the application" },
] as const;

/**
 * 0056: a relaxation coordinator who cannot accept the document forwards it to
 * the applicant's HOD, who then decides finally. Offered only where the
 * database accepts it (`canEscalate`), so the panel never shows a dead action.
 */
const ESCALATE_ACTION = {
  value: "escalate",
  label: "Forward to HOD",
  hint: "HOD makes the final decision",
} as const;

type DecisionAction =
  | (typeof BASE_ACTIONS)[number]["value"]
  | (typeof ESCALATE_ACTION)["value"];

/**
 * Rendered only when the reachable pending step belongs to the viewing role,
 * but `fn_decide_application` remains the authority — a stale double-submit is
 * caught server-side and surfaces as the re-sync banner, not a broken action.
 *
 * UX S-10: nothing is preselected. A defaulted "Approve" let a reviewer who
 * meant to type only remarks submit an approval with one click; and a reject
 * now needs an explicit confirmation because it is the one decision that
 * cannot be undone by the applicant.
 */
export function DecisionPanel({
  applicationId,
  canEscalate = false,
}: {
  applicationId: string;
  /** Relaxation only: the faculty step may be handed to the HOD. */
  canEscalate?: boolean;
}) {
  const actions: ReadonlyArray<{ value: DecisionAction; label: string; hint: string }> =
    canEscalate ? [...BASE_ACTIONS, ESCALATE_ACTION] : BASE_ACTIONS;
  const [state, formAction, pending] = useActionState(
    decideApplicationAction,
    initialApplicationState,
  );
  const [selected, setSelected] = useState<DecisionAction | null>(null);
  const [rejectConfirmed, setRejectConfirmed] = useState(false);
  const wantsRemarks =
    selected === "request_info" || selected === "reject" || selected === "escalate";
  const rejectUnconfirmed = selected === "reject" && !rejectConfirmed;
  const canSubmit = selected !== null && !rejectUnconfirmed && !pending;
  const remarksError = state.fieldErrors.remarks?.join(" ");
  const actionError = state.fieldErrors.action?.join(" ");

  function choose(value: DecisionAction) {
    setSelected(value);
    // The confirmation belongs to one rejection attempt; changing the decision
    // must not leave a ticked box that a later click can ride on.
    if (value !== "reject") setRejectConfirmed(false);
  }

  return (
    <form action={formAction} noValidate className="grid gap-3">
      {state.status === "error" && state.message && (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {state.message}
        </p>
      )}

      <input type="hidden" name="applicationId" value={applicationId} />

      <fieldset
        className={
          canEscalate ? "grid gap-2 sm:grid-cols-2" : "grid gap-2 sm:grid-cols-3"
        }
        aria-describedby={actionError ? "decision-action-error" : "decision-action-help"}
      >
        <legend className="sr-only">Decision</legend>
        {actions.map((option) => (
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
        <p id="decision-action-error" role="alert" className="text-sm text-destructive">
          {actionError}
        </p>
      ) : (
        !selected && (
          <p id="decision-action-help" className="text-xs text-muted-foreground">
            Choose one of the options to continue.
          </p>
        )
      )}

      {wantsRemarks && (
        <div className="grid gap-1.5">
          <Label htmlFor="decision-remarks">Remarks (required)</Label>
          <Textarea
            id="decision-remarks"
            name="remarks"
            rows={3}
            required
            maxLength={1000}
            defaultValue={state.submitted?.["remarks"] ?? ""}
            placeholder={
              selected === "reject"
                ? "State the reason for rejecting this request."
                : selected === "escalate"
                  ? "Explain why the HOD should make the final decision."
                  : "State exactly what the student should provide."
            }
            aria-invalid={Boolean(remarksError)}
            aria-describedby={remarksError ? "decision-remarks-error" : undefined}
          />
          {remarksError && (
            <p id="decision-remarks-error" role="alert" className="text-sm text-destructive">
              {remarksError}
            </p>
          )}
        </div>
      )}

      {selected === "reject" && (
        <div className="grid gap-1 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
          <p className="font-medium">Rejecting ends this request.</p>
          <p className="text-xs text-muted-foreground">
            The student cannot reopen it; they would have to file a new application.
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
            ? "Approve this step"
            : selected === "reject"
              ? "Reject application"
              : selected === "escalate"
                ? "Forward to HOD"
                : selected === "request_info"
                  ? "Send information request"
                  : "Choose a decision"}
      </Button>
    </form>
  );
}
