"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { type ApplicationActionState, type FeedbackState } from "@/lib/application/form-state";
import { submittedValues } from "@/lib/form-values";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { fieldErrorsFrom } from "@/lib/validation/field-errors";
import { infoAnswerSchema } from "@/lib/validation/application";

/** `z.guid()` matches Postgres' uuid shape (version-agnostic), same as elsewhere. */
const applicationIdOnlySchema = z.object({
  applicationId: z.guid({ error: "Malformed application reference." }),
});

/**
 * DB-function (P0001) messages that are already user-actionable copy; anything
 * else can carry Postgres internals and is swapped server-side (auth actions
 * posture). The function itself re-checks ownership, state and length.
 */
function friendlyInfoError(message: string): string {
  const known = new Set([
    // The DB function's wording moved from "student" to "applicant"; keep both
    // so a deploy running the older schema still surfaces actionable copy.
    "Only the owning applicant may provide information",
    "Only the owning student may provide information",
    "This application is not awaiting additional information",
    "Answer must be 1–2000 characters",
    "No step is waiting for information — contact the administration",
    "Application not found",
  ]);
  if (known.has(message)) return message;
  console.error("Unhandled provide-info error:", message);
  return "Could not deliver your answer — try again, or contact the administration office.";
}

/**
 * Student answer to an `additional_info_required` request, routed through
 * `fn_provide_info` (workflow authority): stores the answer, resumes the
 * paused step, notifies the reviewing staff member.
 */
export async function answerAdditionalInfoAction(
  _prevState: ApplicationActionState,
  formData: FormData,
): Promise<ApplicationActionState> {
  // Failure results carry the submitted values so the answer survives React's
  // form reset (KI-032).
  const fail = (
    message: string,
    fieldErrors: Record<string, string[]> = {},
  ): ApplicationActionState => ({
    status: "error",
    message,
    fieldErrors,
    submitted: submittedValues(formData),
  });

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return fail("Your session expired — sign in and try again.");
  }

  const parsed = infoAnswerSchema.safeParse({
    applicationId: String(formData.get("applicationId") ?? ""),
    text: String(formData.get("text") ?? ""),
  });
  if (!parsed.success) {
    return fail("Please review your answer.", fieldErrorsFrom(parsed.error));
  }
  const { applicationId, text } = parsed.data;

  const { error } = await supabase.rpc("fn_provide_info", {
    p_application_id: applicationId,
    p_text: text,
  });
  if (error) {
    return fail(friendlyInfoError(error.message));
  }

  const detailPath = `/student/requests/${applicationId}`;
  revalidatePath(detailPath);
  revalidatePath("/student");
  revalidatePath("/student/requests");
  redirect(detailPath);
}

/**
 * UX S-08: the applicant ends a request that is still waiting on a reviewer.
 * `fn_withdraw_application` is the authority (ownership, state and the step
 * cancellation all live there); this action only validates the id and turns
 * the function's refusal into a banner the page can render.
 */
export async function withdrawApplicationAction(formData: FormData) {
  const parsed = applicationIdOnlySchema.safeParse({
    applicationId: String(formData.get("applicationId") ?? ""),
  });
  if (!parsed.success) {
    redirect("/student/requests?withdrawn=error");
  }
  const applicationId = parsed.data.applicationId;

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=%2Fstudent%2Frequests%2F${applicationId}`);
  }

  const { error } = await supabase.rpc("fn_withdraw_application", {
    p_application_id: applicationId,
  });
  if (error) {
    // A stale tab (already approved, already withdrawn) is the expected
    // failure; the page reloads its real state and shows the banner.
    console.error("withdraw-application failed:", error.message, error.code);
    redirect(`/student/requests/${applicationId}?withdrawn=error`);
  }

  const detailPath = `/student/requests/${applicationId}`;
  revalidatePath(detailPath);
  revalidatePath("/student");
  revalidatePath("/student/requests");
  redirect(`${detailPath}?withdrawn=1`);
}

const feedbackSchema = z.object({
  applicationId: z.guid({ error: "Malformed application reference." }),
  helpful: z.enum(["yes", "no"], { error: "Choose yes or no." }),
  comment: z.string().trim().max(1000, { error: "Keep it under 1000 characters." }),
});

/**
 * UX S-17(c): the one-tap "was this clear?" on the request detail. The row is
 * keyed by (student, application, surface) so re-answering updates in place —
 * the student can change their mind, and the table cannot be stuffed.
 */
export async function submitClarityFeedbackAction(
  _prevState: FeedbackState,
  formData: FormData,
): Promise<FeedbackState> {
  const parsed = feedbackSchema.safeParse({
    applicationId: String(formData.get("applicationId") ?? ""),
    helpful: String(formData.get("helpful") ?? ""),
    comment: String(formData.get("comment") ?? ""),
  });
  if (!parsed.success) {
    return { status: "error", message: "That answer did not save — try again." };
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { status: "error", message: "Your session expired — sign in again to leave feedback." };
  }

  const { error } = await supabase.rpc("fn_submit_ux_feedback", {
    p_application_id: parsed.data.applicationId,
    p_helpful: parsed.data.helpful === "yes",
    p_comment: parsed.data.comment === "" ? null : parsed.data.comment,
  });
  if (error) {
    console.error("submit-ux-feedback failed:", error.message, error.code);
    return {
      status: "error",
      message: "That answer did not save — try again, or tell the office instead.",
    };
  }

  revalidatePath(`/student/requests/${parsed.data.applicationId}`);
  return { status: "success", message: "Thanks — noted." };
}
