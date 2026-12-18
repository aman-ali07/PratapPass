"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { type ApplicationActionState } from "@/lib/application/form-state";
import { requireAdmin } from "@/lib/auth/require-admin";
import { submittedValues } from "@/lib/form-values";
import { fieldErrorsFrom } from "@/lib/validation/field-errors";
import { adminDecisionSchema } from "@/lib/validation/decision";

/**
 * P0001 messages from `fn_admin_decide_application` that are already
 * user-copy. Anything else is logged and replaced with a generic message so a
 * database detail never reaches the browser.
 */
const KNOWN_MESSAGES = new Set([
  "Only an administrator may override the approval chain",
  "An administrator may approve or reject a request",
  "Remarks are required when rejecting an application",
  "Remarks must fit in 1000 characters",
  "Application not found",
  "This request passed its expected return time and can no longer be approved",
]);

function isStaleStateMessage(message: string): boolean {
  return message.startsWith("This application is not awaiting a decision (");
}

const STALE_MESSAGE =
  "This application has already been handled — the page below now shows its current state.";

/**
 * Administrator override of a stuck approval chain. Scope and chain guards in
 * `fn_decide_application` are deliberately untouched; this separate function
 * cancels open steps, records an `admin_override` history row and audits the
 * action (0055). The database re-checks the admin role, so this action's
 * `requireAdmin` gate is defense in depth, not the authority.
 */
export async function adminDecideApplicationAction(
  _prevState: ApplicationActionState,
  formData: FormData,
): Promise<ApplicationActionState> {
  const fail = (
    message: string,
    fieldErrors: Record<string, string[]> = {},
  ): ApplicationActionState => ({
    status: "error",
    message,
    fieldErrors,
    submitted: submittedValues(formData),
  });

  const { supabase } = await requireAdmin("/admin/applications");

  const parsed = adminDecisionSchema.safeParse({
    applicationId: String(formData.get("applicationId") ?? ""),
    action: String(formData.get("action") ?? ""),
    remarks: String(formData.get("remarks") ?? "") || undefined,
  });
  if (!parsed.success) {
    return fail(
      "The decision could not be recorded as submitted.",
      fieldErrorsFrom(parsed.error),
    );
  }
  const { applicationId, action, remarks } = parsed.data;

  const { data: result, error } = await supabase.rpc("fn_admin_decide_application", {
    p_application_id: applicationId,
    p_action: action,
    p_remarks: remarks,
  });

  if (error) {
    const message = error.message;
    if (!KNOWN_MESSAGES.has(message) && !isStaleStateMessage(message)) {
      console.error("Unhandled admin decision error:", message);
    }
    return fail(
      KNOWN_MESSAGES.has(message)
        ? message
        : isStaleStateMessage(message)
          ? STALE_MESSAGE
          : "The decision could not be recorded — try again, or contact the administration office.",
      message.includes("Remarks") ? { remarks: [message] } : {},
    );
  }

  const detailPath = `/admin/applications/${applicationId}`;
  revalidatePath(detailPath);
  revalidatePath("/admin/applications");
  revalidatePath("/admin/audit");
  revalidatePath("/approver/requests");
  revalidatePath("/student");
  if (!result || typeof result !== "object") {
    // The decision IS recorded at this point (no rpc error) — a malformed
    // return shape is logged, not treated as a failure to undo.
    console.error("fn_admin_decide_application returned an unexpected shape:", typeof result);
  }
  redirect(detailPath);
}
