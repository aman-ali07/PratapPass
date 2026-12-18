"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { type ApplicationActionState } from "@/lib/application/form-state";
import { submittedValues } from "@/lib/form-values";
import { removeStoredDocument, storeMedicalDocument } from "@/lib/documents/store";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { fieldErrorsFrom } from "@/lib/validation/field-errors";
import { applicationSchema } from "@/lib/validation/application";
import { relaxationSchema } from "@/lib/validation/relaxation";

/**
 * DB-function (P0001) messages that are already user-actionable copy; anything
 * else can carry Postgres internals, so it is logged server-side and swapped
 * for a generic fallback — same posture as the auth actions.
 */
function friendlySubmitError(message: string): string {
  const known = new Set([
    "Only students and teaching staff may submit applications",
    "Your residency is not on file — contact the administration before applying",
    "Departure time must be in the future",
    "Departure time is required",
    "Expected return time is required",
    "Your profile is missing a department assignment — contact the administration",
    "A medical document is required for this request type",
    "No approval rule is configured for this request type — contact the administration",
  ]);
  if (known.has(message)) return message;
  console.error("Unhandled application submit error:", message);
  return "Submission failed — try again in a moment, or contact the administration office.";
}

/**
 * Server-mediated upload (D-016): the browser sends fields + the document in
 * one server-action call and never receives a bucket write credential. The id
 * is generated SERVER-side so the storage path `{application_id}/{uuid}.{ext}`
 * is final before the row exists (0008); a submission that fails after upload
 * removes the object, so no orphaned files are left behind.
 */
export async function submitApplicationAction(
  _prevState: ApplicationActionState,
  formData: FormData,
): Promise<ApplicationActionState> {
  // Every failure carries the submitted values so React can restore the form
  // (KI-032); the helper drops the file and any non-string entry.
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

  const parsed = applicationSchema.safeParse({
    reason: String(formData.get("reason") ?? ""),
    departureAt: String(formData.get("departureAt") ?? ""),
    expectedReturnAt: String(formData.get("expectedReturnAt") ?? ""),
    explanation: String(formData.get("explanation") ?? ""),
  });
  if (!parsed.success) {
    return fail("Please fix the highlighted fields.", fieldErrorsFrom(parsed.error));
  }
  const input = parsed.data;

  // Residency decides whether a return time is typed at all (0050): a day
  // scholar's trip is fixed at 24 hours server-side, so an empty field is
  // valid for them and only for them. `fn_submit_application` re-derives both
  // facts from the profile; this read exists to give a friendly field error.
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role, residency")
    .eq("id", user.id)
    .maybeSingle();
  if (profileError) {
    console.error("profile residency lookup failed:", profileError.message, profileError.code);
    return fail("Your account could not be loaded — try again in a moment.");
  }
  const isDayScholar = profile?.role === "student" && profile?.residency === "day_scholar";
  if (!isDayScholar && !input.expectedReturnAt) {
    return fail("Enter the time you expect to be back.", {
      expectedReturnAt: ["Required for your request"],
    });
  }
  const expectedReturnAt = isDayScholar
    ? new Date(new Date(input.departureAt).getTime() + 24 * 60 * 60 * 1000).toISOString()
    : input.expectedReturnAt!;

  // KI-013: the admin-configured rule — not the reason's name — decides whether
  // a document is required. `fn_submit_application` re-checks the same rule.
  const { data: ruleRows, error: ruleError } = await supabase.rpc("fn_rule_for_reason", {
    p_reason: input.reason,
  });
  if (ruleError) {
    console.error("rule lookup failed:", ruleError.message, ruleError.code);
    return fail("The application rules could not be loaded — try again in a moment.");
  }
  const requiresDocument = ruleRows?.[0]?.requires_medical_document === true;

  const fileEntry = formData.get("document");
  if (requiresDocument && (!(fileEntry instanceof File) || fileEntry.size === 0)) {
    return fail("Attach the document required for this request type (PDF, JPG or PNG, up to 4 MB).", {
      document: ["Required for this request type"],
    });
  }

  const applicationId = crypto.randomUUID();
  const docsPayload: Array<{ storage_path: string; content_type: string; byte_size: number; label: string }> = [];

  if (fileEntry instanceof File && fileEntry.size > 0) {
    const stored = await storeMedicalDocument(
      applicationId,
      fileEntry,
      input.reason === "medical" ? "Medical document" : "Supporting document",
    );
    if (!stored.ok) {
      return fail(stored.message, stored.fieldErrors);
    }
    docsPayload.push(stored.doc);
  }

  // Submitted under the real session so PostgREST derives `auth.uid()` inside
  // the SECURITY DEFINER function — never a trusted client-supplied student id.
  const { data: appRow, error: submitError } = await supabase.rpc("fn_submit_application", {
    p_reason: input.reason,
    p_departure_at: input.departureAt,
    p_expected_return_at: expectedReturnAt,
    p_explanation: input.explanation,
    p_docs: docsPayload,
    p_application_id: applicationId,
  });

  if (submitError) {
    // A failed submission must not leave orphaned objects behind; the app row
    // (steps, notifications, audit) is rolled back by the function's own
    // transaction before the error ever reaches us.
    if (docsPayload.length > 0) {
      await removeStoredDocument(docsPayload[0].storage_path);
    }
    return fail(friendlySubmitError(submitError.message));
  }

  revalidatePath("/student");
  redirect(`/student?submitted=${encodeURIComponent(appRow.id)}`);
}

/**
 * DB-function messages that already read as guidance for the relaxation flow.
 * Anything else can carry Postgres internals, so it is logged and replaced —
 * same posture as `friendlySubmitError`.
 */
function friendlyRelaxationError(message: string): string {
  const known = new Set([
    "Only students may request attendance relaxation",
    "The absence start and end are required",
    "The absence end must be after its start",
    "Explanation must be 3–2000 characters",
    "Choose the faculty coordinator who should review this request",
    "The chosen coordinator is not an active faculty member",
    "Attach the medical document that supports this request",
    "Your profile is missing a department assignment — contact the administration",
    "This application was already submitted",
    "Sign in with a provisioned account to submit applications",
    "This account has been deactivated — contact the administration",
  ]);
  if (known.has(message)) return message;
  console.error("Unhandled relaxation submit error:", message);
  return "Submission failed — try again in a moment, or contact the administration office.";
}

/**
 * Attendance-relaxation submission (0056): the student picks the faculty
 * coordinator by name, attaches the medical document, and the request goes to
 * that one person — no admin-configured chain decides who reviews it.
 * `fn_submit_relaxation_request` re-derives the applicant, refuses non-students
 * and creates the single assigned step, so nothing here is trusted.
 */
export async function submitRelaxationAction(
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

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return fail("Your session expired — sign in and try again.");
  }

  const parsed = relaxationSchema.safeParse({
    absenceStartAt: String(formData.get("absenceStartAt") ?? ""),
    absenceEndAt: String(formData.get("absenceEndAt") ?? ""),
    coordinatorId: String(formData.get("coordinatorId") ?? ""),
    explanation: String(formData.get("explanation") ?? ""),
  });
  if (!parsed.success) {
    return fail("Please fix the highlighted fields.", fieldErrorsFrom(parsed.error));
  }
  const input = parsed.data;

  const fileEntry = formData.get("document");
  if (!(fileEntry instanceof File) || fileEntry.size === 0) {
    return fail("Attach the medical document that supports this request (PDF, JPG or PNG, up to 4 MB).", {
      document: ["Required for this request"],
    });
  }

  // Generated SERVER-side so the storage path is final before the row exists
  // (0008); the same id is passed to the function so a retry cannot fork it.
  const applicationId = crypto.randomUUID();
  const stored = await storeMedicalDocument(applicationId, fileEntry, "Medical document");
  if (!stored.ok) {
    return fail(stored.message, stored.fieldErrors);
  }

  const { data: appRow, error } = await supabase.rpc("fn_submit_relaxation_request", {
    p_absence_start_at: input.absenceStartAt,
    p_absence_end_at: input.absenceEndAt,
    p_explanation: input.explanation,
    p_coordinator_id: input.coordinatorId,
    p_docs: [stored.doc],
    p_application_id: applicationId,
  });

  if (error) {
    await removeStoredDocument(stored.doc.storage_path);
    return fail(friendlyRelaxationError(error.message));
  }

  revalidatePath("/student");
  revalidatePath("/student/requests");
  redirect(`/student/requests/${encodeURIComponent(appRow.id)}`);
}

export async function signOutAction() {
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signOut();
  if (error) {
    // Do not swallow: leave an explicit marker so the user can tell a failed
    // logout from a normal one; the session remains until middleware agrees.
    console.error("sign-out failed:", error.message);
    redirect("/login?signout=failed");
  }
  redirect("/login");
}

/**
 * Mark every unread notification of the signed-in user as read. The column
 * GRANT `UPDATE (read_at)` + own-row RLS policy (0003/0004) pin the touch to
 * the user's own unread rows — no workflow authority is involved, so a plain
 * RLS-covered update is the whole implementation (no definer function).
 *
 * UX S-07 added a second caller (the full notifications page), so the update
 * lives here and each action owns only its own landing banner.
 */
async function markEveryUnreadNotificationRead(): Promise<"ok" | "error" | "signed-out"> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return "signed-out";

  const { error } = await supabase
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("user_id", user.id)
    .is("read_at", null);
  if (error) {
    // Never swallow: the banner state lets the user tell a failed update from a
    // successful one.
    console.error("mark-notifications-read failed:", error.message, error.code);
    return "error";
  }
  return "ok";
}

export async function markNotificationsReadAction() {
  const outcome = await markEveryUnreadNotificationRead();
  if (outcome === "signed-out") redirect("/login");
  redirect(outcome === "ok" ? "/student?notifications=read" : "/student?notifications=error");
}

/** Dashboard → notifications page equivalent, landing back on the full list. */
export async function markAllNotificationsReadAction() {
  const outcome = await markEveryUnreadNotificationRead();
  if (outcome === "signed-out") redirect("/login");
  redirect(
    outcome === "ok" ? "/student/notifications?read=all" : "/student/notifications?read=error",
  );
}

const notificationIdSchema = z.guid({ error: "Malformed notification reference." });

/**
 * S-07 per-item read. A missing/held id fails into the page's error banner
 * rather than a 404 — the list is still rendered either way, and the reviewer
 * of this code should not have to reason about a redirect to nowhere.
 */
export async function markOneNotificationReadAction(formData: FormData) {
  const parsed = notificationIdSchema.safeParse(formData.get("notificationId"));
  if (!parsed.success) redirect("/student/notifications?read=error");

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { error } = await supabase
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("id", parsed.data)
    .eq("user_id", user.id)
    .is("read_at", null);
  if (error) {
    console.error("mark-one-notification-read failed:", error.message, error.code);
    redirect("/student/notifications?read=error");
  }
  revalidatePath("/student/notifications");
  revalidatePath("/student");
  redirect("/student/notifications");
}
