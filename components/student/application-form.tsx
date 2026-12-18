"use client";

import { useActionState, useEffect, useState } from "react";

import { submitApplicationAction } from "@/app/student/actions";
import { initialApplicationState } from "@/lib/application/form-state";
import { isoToLocal, localToIso } from "@/lib/datetime-local";
import { formatInstant } from "@/lib/format";
import { DOCUMENT_ACCEPT } from "@/lib/validation/application";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

/** The effective `approval_rules` row for one reason, for the caller's department. */
export interface ReasonRule {
  requiresMedicalDocument: boolean;
  passValidityHours: number;
}

const REASONS = [
  { value: "medical", label: "Medical" },
  { value: "personal", label: "Personal" },
  { value: "emergency", label: "Emergency — goes straight to the HOD" },
] as const;

const HOUR_MS = 3_600_000;

function shortLabel(label: string): string {
  return label.split(" —")[0];
}

/** Why a reason cannot be picked — silence would read as a bug, not a policy. */
function unavailableNote(reasonRules: Record<string, ReasonRule>): string {
  const missing = REASONS.filter((item) => reasonRules[item.value] === undefined).map((item) =>
    shortLabel(item.label).toLowerCase(),
  );
  if (missing.length === 0) return "Choose the reason that best fits your trip.";
  const names =
    missing.length === 1
      ? missing[0]
      : `${missing.slice(0, -1).join(", ")} and ${missing[missing.length - 1]}`;
  return `${names} ${missing.length === 1 ? "is" : "are"} not available right now — no approval rule is set up for it.`;
}

function hoursLabel(hours: number): string {
  if (hours === 1) return "1 hour";
  if (hours < 24) return `${hours} hours`;
  const days = hours / 24;
  return Number.isInteger(days) ? `${days} ${days === 1 ? "day" : "days"}` : `${hours} hours`;
}

export function ApplicationForm({
  reasonRules,
  isDayScholar,
}: {
  /**
   * Effective rules per reason, resolved server-side for the student's
   * department (KI-013, UX S-05). The database re-checks the same rule at
   * submit; this copy only decides what the form renders and what it promises
   * about the pass window.
   */
  reasonRules: Record<string, ReasonRule>;
  /**
   * A day scholar is not scanned back in, so their trip has a fixed 24-hour
   * horizon and the return field is not shown (0050).
   */
  isDayScholar: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    submitApplicationAction,
    initialApplicationState,
  );
  const available = REASONS.filter((item) => reasonRules[item.value] !== undefined);
  const [reason, setReason] = useState<string>(available[0]?.value ?? "medical");
  const [departureIso, setDepartureIso] = useState("");
  const [returnIso, setReturnIso] = useState("");

  /**
   * "Departure cannot be in the past" is enforced by the database; the input
   * `min` simply stops the mistake earlier. It is set after mount so the
   * server-rendered markup cannot disagree with the browser's clock.
   */
  const [nowLocal, setNowLocal] = useState("");
  useEffect(() => {
    setNowLocal(isoToLocal(new Date().toISOString()));
  }, []);

  const rule = reasonRules[reason];
  const documentRequired = rule?.requiresMedicalDocument === true;

  const departure = departureIso ? new Date(departureIso) : null;
  // Mirrors `fn_issue_pass`: a pass ends at the earlier of the stated return
  // and `departure + approval_rules.pass_validity_hours`.
  const validityEnd = departure
    ? new Date(departure.getTime() + (rule?.passValidityHours ?? 0) * HOUR_MS)
    : null;
  const expectedReturn = isDayScholar
    ? departure
      ? new Date(departure.getTime() + 24 * HOUR_MS)
      : null
    : returnIso
      ? new Date(returnIso)
      : null;
  const passEnd =
    validityEnd && expectedReturn && expectedReturn < validityEnd ? expectedReturn : validityEnd;
  const returnOutsideValidity = Boolean(
    validityEnd && expectedReturn && expectedReturn > validityEnd,
  );

  const fieldError = (field: string) => {
    const messages = state.fieldErrors[field];
    return messages?.length ? messages.join(" ") : null;
  };

  if (available.length === 0) {
    return (
      <div role="status" className="grid gap-2 text-sm">
        <p className="font-medium">Applications cannot be submitted right now.</p>
        <p className="text-muted-foreground">
          No reason has an approval rule configured for your department yet. Contact the
          administration office and they can add one.
        </p>
      </div>
    );
  }

  return (
    <form action={formAction} noValidate className="grid gap-4">
      {state.status === "error" && state.message && (
        <p
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {state.message}
        </p>
      )}

      {/* The select is decorative for the payload; the hidden input carries the
          actual value so form semantics do not depend on kit internals. */}
      <input type="hidden" name="reason" value={reason} />
      <div className="grid gap-1.5">
        <Label htmlFor="reason">Reason</Label>
        <Select value={reason} items={REASONS} onValueChange={(value) => setReason(String(value))}>
          <SelectTrigger
            id="reason"
            className="w-full"
            aria-invalid={Boolean(fieldError("reason"))}
            aria-describedby={fieldError("reason") ? "reason-error" : "reason-help"}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {REASONS.map((item) => {
              const enabled = reasonRules[item.value] !== undefined;
              return (
                <SelectItem key={item.value} value={item.value} disabled={!enabled}>
                  {enabled ? item.label : `${item.label} — unavailable`}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        {fieldError("reason") ? (
          <p id="reason-error" role="alert" className="text-sm text-destructive">
            {fieldError("reason")}
          </p>
        ) : (
          <p id="reason-help" className="text-xs text-muted-foreground">
            {unavailableNote(reasonRules)}
          </p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="departure">Leaving at</Label>
          <Input
            id="departure"
            type="datetime-local"
            required
            min={nowLocal || undefined}
            defaultValue={isoToLocal(state.submitted?.["departureAt"] ?? "")}
            aria-invalid={Boolean(fieldError("departureAt"))}
            aria-describedby={fieldError("departureAt") ? "departure-error" : undefined}
            onChange={(event) => setDepartureIso(localToIso(event.target.value))}
          />
          <input type="hidden" name="departureAt" value={departureIso} />
          {fieldError("departureAt") && (
            <p id="departure-error" role="alert" className="text-sm text-destructive">
              {fieldError("departureAt")}
            </p>
          )}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="expectedReturn">Back by</Label>
          {isDayScholar ? (
            <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
              <p>You will return on your own, so no return scan is needed.</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {passEnd
                  ? `Your pass is valid until ${formatInstant(passEnd.toISOString())}.`
                  : "Your pass covers the 24 hours from your departure."}
              </p>
            </div>
          ) : (
            <>
              <Input
                id="expectedReturn"
                type="datetime-local"
                required
                min={departureIso ? isoToLocal(departureIso) : undefined}
                max={validityEnd ? isoToLocal(validityEnd.toISOString()) : undefined}
                defaultValue={isoToLocal(state.submitted?.["expectedReturnAt"] ?? "")}
                aria-invalid={Boolean(fieldError("expectedReturnAt"))}
                aria-describedby={
                  fieldError("expectedReturnAt")
                    ? "expectedReturn-error"
                    : "validity-note"
                }
                onChange={(event) => setReturnIso(localToIso(event.target.value))}
              />
              <input type="hidden" name="expectedReturnAt" value={returnIso} />
              {fieldError("expectedReturnAt") && (
                <p id="expectedReturn-error" role="alert" className="text-sm text-destructive">
                  {fieldError("expectedReturnAt")}
                </p>
              )}
            </>
          )}
        </div>
      </div>

      {rule && (
        <p id="validity-note" className="text-xs text-muted-foreground">
          {passEnd
            ? `Your pass will be valid until ${formatInstant(passEnd.toISOString())}.`
            : `A pass for this reason lasts ${hoursLabel(rule.passValidityHours)} from the time you leave.`}
          {!isDayScholar &&
            returnOutsideValidity &&
            ` That is sooner than the time you typed above, so the pass would not cover the end of your trip.`}
        </p>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor="explanation">Explanation</Label>
        <Textarea
          id="explanation"
          name="explanation"
          rows={4}
          required
          maxLength={2000}
          placeholder="Where are you going, and why? (Contact details for emergencies help.)"
          defaultValue={state.submitted?.["explanation"] ?? ""}
          aria-invalid={Boolean(fieldError("explanation"))}
          aria-describedby={fieldError("explanation") ? "explanation-error" : undefined}
        />
        {fieldError("explanation") && (
          <p id="explanation-error" role="alert" className="text-sm text-destructive">
            {fieldError("explanation")}
          </p>
        )}
      </div>

      {documentRequired && (
        <div className="grid gap-1.5">
          <Label htmlFor="document">
            {reason === "medical"
              ? "Medical certificate (PDF, JPG or PNG, up to 4 MB)"
              : "Supporting document (PDF, JPG or PNG, up to 4 MB)"}
          </Label>
          <Input
            id="document"
            name="document"
            type="file"
            accept={DOCUMENT_ACCEPT}
            required
            aria-invalid={Boolean(fieldError("document"))}
            aria-describedby={fieldError("document") ? "document-error" : "document-help"}
          />
          {fieldError("document") && (
            <p id="document-error" role="alert" className="text-sm text-destructive">
              {fieldError("document")}
            </p>
          )}
          <p id="document-help" className="text-xs text-muted-foreground">
            Your file is checked when you submit it. Only your reviewers can open it, and only
            through a link that expires.
          </p>
        </div>
      )}

      <Button type="submit" disabled={pending} className="w-full sm:w-fit">
        {pending ? "Submitting…" : "Submit application"}
      </Button>
    </form>
  );
}
