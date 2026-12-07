"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { type ApplicationActionState } from "@/lib/application/form-state";
import { submittedValues } from "@/lib/form-values";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { fieldErrorsFrom } from "@/lib/validation/field-errors";
import { infoAnswerSchema } from "@/lib/validation/application";

/**
 * DB-function (P0001) messages that are already user-actionable copy; anything
 * else can carry Postgres internals and is swapped server-side (auth actions
 * posture). The function itself re-checks ownership, state and length.
 */
function friendlyInfoError(message: string): string {
  const known = new Set([
    // 0032 renamed "student" to "applicant"; keep both so a pending deploy on
    // the old schema still surfaces actionable copy instead of the generic one.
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
