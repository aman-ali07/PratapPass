"use client";

import { useActionState, useState } from "react";

import { submitRelaxationAction } from "@/app/student/actions";
import { initialApplicationState } from "@/lib/application/form-state";
import { isoToLocal, localToIso } from "@/lib/datetime-local";
import { DOCUMENT_ACCEPT } from "@/lib/validation/application";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** One row of the server-side `fn_faculty_directory()` listing. */
export interface FacultyOption {
  id: string;
  fullName: string;
  designation: string | null;
  departmentName: string;
}

/**
 * Attendance-relaxation form (0056). The coordinator is picked by NAME from the
 * whole faculty list — not from an admin-configured chain, not from the
 * student's own department — because the request goes to that one person.
 * The database re-checks that the choice is an active faculty member.
 */
export function RelaxationForm({ faculty }: { faculty: FacultyOption[] }) {
  const [state, formAction, pending] = useActionState(
    submitRelaxationAction,
    initialApplicationState,
  );
  const [query, setQuery] = useState("");
  const [coordinatorId, setCoordinatorId] = useState("");
  const [startIso, setStartIso] = useState("");
  const [endIso, setEndIso] = useState("");

  const needle = query.trim().toLowerCase();
  const matches = needle
    ? faculty.filter((member) =>
        `${member.fullName} ${member.designation ?? ""} ${member.departmentName}`
          .toLowerCase()
          .includes(needle),
      )
    : faculty;
  const selected = faculty.find((member) => member.id === coordinatorId) ?? null;

  const fieldError = (field: string) => {
    const messages = state.fieldErrors[field];
    return messages?.length ? messages.join(" ") : null;
  };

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

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="absenceStart">Absent from</Label>
          <Input
            id="absenceStart"
            type="datetime-local"
            required
            defaultValue={isoToLocal(state.submitted?.["absenceStartAt"] ?? "")}
            aria-invalid={Boolean(fieldError("absenceStartAt"))}
            aria-describedby={
              fieldError("absenceStartAt") ? "absenceStart-error" : "absence-help"
            }
            onChange={(event) => setStartIso(localToIso(event.target.value))}
          />
          <input type="hidden" name="absenceStartAt" value={startIso} />
          {fieldError("absenceStartAt") && (
            <p id="absenceStart-error" role="alert" className="text-sm text-destructive">
              {fieldError("absenceStartAt")}
            </p>
          )}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="absenceEnd">Absent until</Label>
          <Input
            id="absenceEnd"
            type="datetime-local"
            required
            min={startIso ? isoToLocal(startIso) : undefined}
            defaultValue={isoToLocal(state.submitted?.["absenceEndAt"] ?? "")}
            aria-invalid={Boolean(fieldError("absenceEndAt"))}
            aria-describedby={
              fieldError("absenceEndAt") ? "absenceEnd-error" : "absence-help"
            }
            onChange={(event) => setEndIso(localToIso(event.target.value))}
          />
          <input type="hidden" name="absenceEndAt" value={endIso} />
          {fieldError("absenceEndAt") && (
            <p id="absenceEnd-error" role="alert" className="text-sm text-destructive">
              {fieldError("absenceEndAt")}
            </p>
          )}
        </div>
      </div>
      <p id="absence-help" className="text-xs text-muted-foreground">
        The window may be in the past — you are explaining classes you already
        missed, not asking to leave campus.
      </p>

      <div className="grid gap-1.5">
        <Label htmlFor="coordinator-search">Faculty coordinator</Label>
        <Input
          id="coordinator-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search by name, department or designation"
          autoComplete="off"
          aria-describedby="coordinator-help"
        />
        <input type="hidden" name="coordinatorId" value={coordinatorId} />
        <div
          role="radiogroup"
          aria-label="Choose a faculty coordinator"
          className="max-h-64 overflow-y-auto rounded-md border"
        >
          {matches.length === 0 ? (
            <p className="px-3 py-2 text-sm text-muted-foreground">
              No faculty member matches “{query.trim()}”.
            </p>
          ) : (
            matches.map((member) => (
              <label
                key={member.id}
                className={
                  member.id === coordinatorId
                    ? "flex cursor-pointer items-center gap-2 border-b bg-primary/10 px-3 py-2 text-sm last:border-b-0"
                    : "flex cursor-pointer items-center gap-2 border-b px-3 py-2 text-sm last:border-b-0 hover:bg-muted"
                }
              >
                <input
                  type="radio"
                  name="coordinatorChoice"
                  value={member.id}
                  checked={member.id === coordinatorId}
                  onChange={() => setCoordinatorId(member.id)}
                />
                <span className="grid">
                  <span className="font-medium">{member.fullName}</span>
                  <span className="text-xs text-muted-foreground">
                    {[member.designation, member.departmentName].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </label>
            ))
          )}
        </div>
        {fieldError("coordinatorId") ? (
          <p role="alert" className="text-sm text-destructive">
            {fieldError("coordinatorId")}
          </p>
        ) : (
          <p id="coordinator-help" className="text-xs text-muted-foreground">
            {selected
              ? `Your request goes to ${selected.fullName}. If they cannot accept the document, they can forward it to your HOD, who decides finally.`
              : "Pick the faculty member who should review your document. They can forward it to your HOD."}
          </p>
        )}
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="explanation">What happened?</Label>
        <Textarea
          id="explanation"
          name="explanation"
          rows={4}
          required
          maxLength={2000}
          placeholder="How long you were absent, and why (for example: viral fever, hospitalisation)."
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

      <div className="grid gap-1.5">
        <Label htmlFor="document">Medical certificate (PDF, JPG or PNG, up to 4 MB)</Label>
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
          Only your coordinator — and your HOD, if it is forwarded — can open it, and only
          through a link that expires.
        </p>
      </div>

      <Button type="submit" disabled={pending} className="w-full sm:w-fit">
        {pending ? "Submitting…" : "Submit relaxation request"}
      </Button>
    </form>
  );
}
