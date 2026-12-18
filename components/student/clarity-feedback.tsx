"use client";

import { useActionState } from "react";

import { submitClarityFeedbackAction } from "@/app/student/requests/[id]/actions";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { initialFeedbackState } from "@/lib/application/form-state";

/**
 * UX S-17(c): a single question on the request detail — "was this page clear?"
 * — because that is where a student decides whether the system told them what
 * they needed. Two buttons, an optional note, and in-place update: the answer is
 * stored per (student, application, surface), so answering again revises it
 * rather than piling up rows.
 */
export function ClarityFeedback({
  applicationId,
  previous,
}: {
  applicationId: string;
  previous: { helpful: boolean; comment: string | null } | null;
}) {
  const [state, formAction, pending] = useActionState(
    submitClarityFeedbackAction,
    initialFeedbackState,
  );

  return (
    <section className="mt-6 rounded-md border border-border px-4 py-3">
      <p className="text-sm font-medium">Was this page clear?</p>
      <p className="mt-1 text-sm text-muted-foreground">
        One tap helps us fix what confuses students. You can answer again to
        change your mind.
      </p>

      {state.status === "error" && state.message && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {state.message}
        </p>
      )}
      {state.status === "success" && (
        <p role="status" className="mt-3 text-sm text-primary">
          {state.message}
        </p>
      )}
      {state.status === "idle" && previous && (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          {previous.helpful
            ? "You said this page was clear."
            : "You said this page was not clear — thank you."}
        </p>
      )}

      <form action={formAction} className="mt-3 grid gap-3">
        <input type="hidden" name="applicationId" value={applicationId} />

        <div className="grid gap-1.5">
          <Label htmlFor="clarity-comment">Anything you want to add? (optional)</Label>
          <Textarea
            id="clarity-comment"
            name="comment"
            rows={2}
            maxLength={1000}
            defaultValue={previous?.comment ?? ""}
            placeholder="What was confusing, or what helped?"
          />
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            name="helpful"
            value="yes"
            variant="outline"
            className="min-h-11"
            disabled={pending}
          >
            Yes, it was clear
          </Button>
          <Button
            type="submit"
            name="helpful"
            value="no"
            variant="outline"
            className="min-h-11"
            disabled={pending}
          >
            Not really
          </Button>
        </div>
      </form>
    </section>
  );
}
