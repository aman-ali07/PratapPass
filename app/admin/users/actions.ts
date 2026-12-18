"use server";

import { revalidatePath } from "next/cache";

import { type AdminActionState } from "@/lib/admin/form-state";
import { type SubmittedFormValues, submittedValues } from "@/lib/form-values";
import { generatePassword } from "@/lib/admin/password";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  BULK_ASSIGN_LIMIT,
  bulkAssignDepartmentSchema,
  createUserSchema,
  setUserActiveSchema,
  setUserVerifiedSchema,
  updateUserSchema,
  userIdSchema,
} from "@/lib/validation/admin";
import { fieldErrorsFrom } from "@/lib/validation/field-errors";

/**
 * P0001 copy from the 0013 functions. Anything else is logged and replaced
 * with a generic message — internals never reach the browser.
 */
const KNOWN_MESSAGES = new Set([
  "Only administrators may manage users",
  "User not found",
  "User account not found - create the sign-in account first",
  "Full name must be 2-80 characters",
  "Designation must fit in 80 characters",
  "Department not found",
  "Students need a roll number",
  "Students need a department assignment",
  "Faculty and HOD accounts need a department",
  "Roll number must be 3-20 letters or digits",
  "This roll number is already registered",
  "You cannot change your own role",
  "The last administrator cannot be demoted - promote another administrator first",
  "The last active administrator cannot be deactivated - activate or promote another administrator first",
  "Select at least one student",
  "Assign departments to at most 1000 students at a time",
  "Some selected students no longer exist - refresh the page and try again",
  "Bulk department assignment applies to students only",
  "Only administrators may verify staff accounts",
  "Only a faculty claim carries a verification flag",
]);

const ONLY_ADMIN = "Only administrators may manage users.";
const SESSION_EXPIRED = "Your session expired — sign in and try again.";
const GENERIC = "The change could not be saved — try again, or contact the system administrator.";
const SERVICE_UNAVAILABLE =
  "Account provisioning is unavailable — the server is missing its service credentials.";

function failure(
  message: string,
  fieldErrors: Record<string, string[]> = {},
  generatedPassword?: string,
  accountEmail?: string,
  submitted?: SubmittedFormValues,
): AdminActionState {
  return { status: "error", message, fieldErrors, generatedPassword, accountEmail, submitted };
}

function mapUserDbError(message: string): AdminActionState {
  if (
    message === "This roll number is already registered" ||
    message === "Roll number must be 3-20 letters or digits" ||
    message === "Students need a roll number"
  ) {
    return failure(message, { rollNumber: [message] });
  }
  if (
    message === "Students need a department assignment" ||
    message === "Faculty and HOD accounts need a department" ||
    message === "Department not found"
  ) {
    return failure(message, { departmentId: [message] });
  }
  if (message === "Full name must be 2-80 characters") {
    return failure(message, { fullName: [message] });
  }
  if (message === "Designation must fit in 80 characters") {
    return failure(message, { designation: [message] });
  }
  // The database includes the exact pending-work counts — that copy is the
  // actionable part, so surface it verbatim.
  if (message.startsWith("This approver still has") || message.startsWith("This student has")) {
    return failure(message);
  }
  if (KNOWN_MESSAGES.has(message)) {
    return failure(message);
  }
  console.error("Unhandled user admin error:", message);
  return failure(GENERIC);
}

function mapCreateError(message: string): AdminActionState {
  const lower = message.toLowerCase();
  if (lower.includes("already") && lower.includes("registered")) {
    return failure("An account with this email already exists.", {
      email: ["Already in use."],
    });
  }
  if (lower.includes("email")) {
    return failure("Enter a valid email address.", { email: ["Invalid email address."] });
  }
  if (lower.includes("password")) {
    return failure("The generated password was rejected — try again.");
  }
  console.error("Unhandled user provisioning error:", message);
  return failure(GENERIC);
}

/**
 * Session + authoritative admin check. The RPCs re-check in Postgres; this
 * pre-check exists so a non-admin can never reach GoTrue's service-role admin
 * API (create/reset) at all.
 */
async function adminSession() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: failure(SESSION_EXPIRED) };

  const { data: isAdmin, error } = await supabase.rpc("is_admin");
  if (error) {
    console.error("admin pre-check failed:", error.message, error.code);
    return { error: failure(GENERIC) };
  }
  if (isAdmin !== true) return { error: failure(ONLY_ADMIN) };

  return { supabase, user };
}

function serviceClient() {
  try {
    return { admin: createSupabaseAdminClient() };
  } catch (error) {
    console.error(
      "service-role client unavailable:",
      error instanceof Error ? error.message : error,
    );
    return { error: failure(SERVICE_UNAVAILABLE) };
  }
}

export async function createUserAction(
  _prevState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const submitted = submittedValues(formData);
  const fail = (message: string, fieldErrors: Record<string, string[]> = {}) =>
    failure(message, fieldErrors, undefined, undefined, submitted);

  const session = await adminSession();
  if (session.error) return { ...session.error, submitted };
  const { supabase } = session;

  const parsed = createUserSchema.safeParse({
    fullName: String(formData.get("fullName") ?? ""),
    email: String(formData.get("email") ?? ""),
    role: String(formData.get("role") ?? ""),
    departmentId: String(formData.get("departmentId") ?? ""),
    rollNumber: String(formData.get("rollNumber") ?? ""),
    designation: String(formData.get("designation") ?? ""),
    residency: String(formData.get("residency") ?? ""),
  });
  if (!parsed.success) {
    return fail("Check the highlighted fields.", fieldErrorsFrom(parsed.error));
  }
  const input = parsed.data;

  // Same boundary RPC as self-registration. The unique index remains the
  // authority; this catches the common case before creating an auth user.
  if (input.role === "student" && input.rollNumber) {
    const { data: available, error } = await supabase.rpc("check_roll_number_available", {
      candidate: input.rollNumber,
    });
    if (error) {
      console.error("roll-number pre-check failed:", error.message, error.code);
      return fail(GENERIC);
    }
    if (!available) {
      return fail("This roll number is already registered.", {
        rollNumber: ["Already in use."],
      });
    }
  }

  const client = serviceClient();
  if (client.error) return { ...client.error, submitted };
  const { admin } = client;

  const password = generatePassword();
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email: input.email,
    password,
    // Email delivery is deferred (KI-003): the admin hands the password over.
    email_confirm: true,
    user_metadata: { full_name: input.fullName },
  });

  if (createError || !created.user) {
    return { ...mapCreateError(createError?.message ?? "unknown provisioning failure"), submitted };
  }
  const userId = created.user.id;

  const { error: profileError } = await supabase.rpc("fn_admin_create_user", {
    p_user_id: userId,
    p_full_name: input.fullName,
    p_role: input.role,
    p_department_id: input.departmentId,
    p_roll_number: input.rollNumber,
    p_designation: input.designation,
    p_residency: input.residency ?? undefined,
  });

  if (profileError) {
    // The account was created moments ago and has no history, so the rollback
    // is safe (0014 makes that explicit at the FK level).
    const { error: cleanupError } = await admin.auth.admin.deleteUser(userId);
    if (cleanupError) {
      console.error(
        "user provisioning rollback failed:",
        cleanupError.message,
        "user:",
        userId,
      );
      return fail(
        `The sign-in account was created but its profile could not be configured, and cleanup failed. Find ${input.email} under Users, set the role and department, then reset its password.`,
      );
    }
    return { ...mapUserDbError(profileError.message), submitted };
  }

  revalidatePath("/admin/users");
  return {
    status: "success",
    message: `Account created for ${input.email}. Share the password below — it is shown once.`,
    fieldErrors: {},
    resetKey: Date.now(),
    generatedPassword: password,
    accountEmail: input.email,
  };
}

export async function updateUserAction(
  _prevState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const submitted = submittedValues(formData);
  const fail = (message: string, fieldErrors: Record<string, string[]> = {}) =>
    failure(message, fieldErrors, undefined, undefined, submitted);

  const session = await adminSession();
  if (session.error) return { ...session.error, submitted };
  const { supabase } = session;

  const parsed = updateUserSchema.safeParse({
    userId: String(formData.get("userId") ?? ""),
    fullName: String(formData.get("fullName") ?? ""),
    role: String(formData.get("role") ?? ""),
    departmentId: String(formData.get("departmentId") ?? ""),
    rollNumber: String(formData.get("rollNumber") ?? ""),
    designation: String(formData.get("designation") ?? ""),
    residency: String(formData.get("residency") ?? ""),
  });
  if (!parsed.success) {
    return fail("Check the highlighted fields.", fieldErrorsFrom(parsed.error));
  }
  const input = parsed.data;

  const { error } = await supabase.rpc("fn_admin_update_user", {
    p_user_id: input.userId,
    p_full_name: input.fullName,
    p_role: input.role,
    p_department_id: input.departmentId,
    p_roll_number: input.rollNumber,
    p_designation: input.designation,
    p_residency: input.residency ?? undefined,
  });
  if (error) return { ...mapUserDbError(error.message), submitted };

  revalidatePath("/admin/users");
  revalidatePath(`/admin/users/${input.userId}`);
  return {
    status: "success",
    message: "User updated.",
    fieldErrors: {},
    resetKey: Date.now(),
  };
}

export async function resetUserPasswordAction(
  _prevState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const session = await adminSession();
  if (session.error) return session.error;
  const { supabase } = session;

  const id = userIdSchema.safeParse(String(formData.get("userId") ?? ""));
  if (!id.success) return failure("Malformed user reference.");

  // Also confirms the target exists under the admin guard (the list RPC is
  // admin-only and joins the auth email needed for the hand-off copy).
  const { data: rows, error: lookupError } = await supabase.rpc("fn_admin_list_users", {
    p_user_id: id.data,
  });
  if (lookupError) return mapUserDbError(lookupError.message);
  const target = rows?.[0];
  if (!target) return failure("User not found.");

  // A new password for an account that cannot sign in is a credential handed
  // out for a locked door. Activate first, then reset.
  if (!target.is_active) {
    return failure("This account is deactivated — activate it before resetting the password.");
  }

  const client = serviceClient();
  if (client.error) return client.error;
  const { admin } = client;

  // KI-016: revoke every existing session BEFORE changing the password. If this
  // fails, nothing has changed and the old password still works — no half-done
  // reset. Deleting auth.sessions cascades to auth.refresh_tokens; the current
  // stateless access token still lives out its short TTL (JWT limitation).
  const { error: revokeError } = await supabase.rpc("fn_admin_revoke_sessions", {
    p_user_id: id.data,
  });
  if (revokeError) return mapUserDbError(revokeError.message);

  const password = generatePassword();
  const { error: updateError } = await admin.auth.admin.updateUserById(id.data, {
    password,
  });
  if (updateError) {
    console.error("password reset failed:", updateError.message, "user:", id.data);
    return failure("The password could not be reset — try again or contact the system administrator.");
  }

  const { error: auditError } = await supabase.rpc("fn_admin_record_password_reset", {
    p_user_id: id.data,
  });
  if (auditError) {
    // The password HAS changed. Returning it is the only way to avoid locking
    // the user out silently; the warning makes the missing audit explicit.
    console.error("password reset audit failed:", auditError.message, "user:", id.data);
    return failure(
      "The password was changed but the audit record could not be written. Copy the new password now and contact the system administrator.",
      {},
      password,
      target.email,
    );
  }

  revalidatePath(`/admin/users/${id.data}`);
  return {
    status: "success",
    message: `Password reset for ${target.email}. All existing sessions were revoked. Share the new password now — it is shown once.`,
    fieldErrors: {},
    generatedPassword: password,
    accountEmail: target.email,
  };
}

/** GoTrue duration for a deactivation; "none" lifts the ban on reactivation. */
const INACTIVE_BAN_DURATION = "876000h"; // 100 years — effectively permanent

export async function setUserActiveAction(
  _prevState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const session = await adminSession();
  if (session.error) return session.error;
  const { supabase, user } = session;

  const parsed = setUserActiveSchema.safeParse({
    userId: String(formData.get("userId") ?? ""),
    active: String(formData.get("active") ?? ""),
  });
  if (!parsed.success) return failure("Malformed account status change.");
  const { userId, active: nextActive } = parsed.data;

  // Banning yourself would end the console session mid-action.
  if (!nextActive && user.id === userId) {
    return failure("You cannot deactivate your own account.");
  }

  const client = serviceClient();
  if (client.error) return client.error;
  const { admin } = client;

  // Ban first, profile second. If the profile write then fails, the account is
  // locked out (safe) instead of the console showing "inactive" while sign-in
  // still works. The RPC re-checks the last-active-admin rule in Postgres.
  const { error: authError } = await admin.auth.admin.updateUserById(userId, {
    ban_duration: nextActive ? "none" : INACTIVE_BAN_DURATION,
  });
  if (authError) {
    console.error("account status change failed:", authError.message, "user:", userId);
    return failure(
      "The account status could not be changed — try again or contact the system administrator.",
    );
  }

  const { error } = await supabase.rpc("fn_admin_set_user_active", {
    p_user_id: userId,
    p_active: nextActive,
  });
  if (error) {
    // The database refused after GoTrue was already changed — realistically the
    // last-active-administrator guard. Put the sign-in state back so the console
    // and GoTrue agree again; if that also fails, the message must say so.
    const { error: restoreError } = await admin.auth.admin.updateUserById(userId, {
      ban_duration: nextActive ? INACTIVE_BAN_DURATION : "none",
    });
    console.error(
      "account status profile write failed; sign-in state restored:",
      error.message,
      "user:",
      userId,
      "restore:",
      restoreError?.message ?? "ok",
    );
    if (restoreError) {
      return failure(
        "The account status could not be changed, and its sign-in state could not be restored. Contact the system administrator.",
      );
    }
    return mapUserDbError(error.message);
  }

  revalidatePath("/admin/users");
  revalidatePath(`/admin/users/${userId}`);
  return {
    status: "success",
    message: nextActive
      ? "Account activated — sign-in is restored."
      : "Account deactivated — it can no longer sign in, and its history stays intact.",
    fieldErrors: {},
    resetKey: Date.now(),
  };
}

/**
 * 0057: flip the verification flag on a self-registered faculty account. This
 * is the boundary between "I typed faculty at signup" and "the roster says I
 * teach here": it opens the department queue and the right to decide steps.
 * The database refuses to unverify someone who still owns an open step, so the
 * queue can never be left with a row nobody may act on.
 */
export async function setUserVerifiedAction(
  _prevState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const session = await adminSession();
  if (session.error) return session.error;
  const { supabase } = session;

  const parsed = setUserVerifiedSchema.safeParse({
    userId: String(formData.get("userId") ?? ""),
    verified: String(formData.get("verified") ?? ""),
  });
  if (!parsed.success) return failure("Malformed verification change.");
  const { userId, verified } = parsed.data;

  const { data, error } = await supabase.rpc("fn_admin_set_user_verified", {
    p_user_id: userId,
    p_verified: verified,
  });
  if (error) {
    // The pending-step count is the actionable part of that refusal; every
    // other message is mapped so internals never reach the browser.
    return error.message.startsWith("This faculty member owns")
      ? failure(error.message)
      : mapUserDbError(error.message);
  }

  revalidatePath("/admin/users");
  revalidatePath(`/admin/users/${userId}`);

  // `fn_admin_set_user_verified` returns jsonb; narrow it rather than trust a cast.
  const changed =
    typeof data === "object" &&
    data !== null &&
    !Array.isArray(data) &&
    (data as Record<string, unknown>).changed === true;
  if (!changed) {
    return {
      status: "success",
      message: verified
        ? "Already verified — no change was needed."
        : "Already unverified — no change was needed.",
      fieldErrors: {},
      resetKey: Date.now(),
    };
  }

  return {
    status: "success",
    message: verified
      ? "Faculty account verified — the department queue and decision rights are now open."
      : "Faculty account unverified — the account can still request gate passes but can no longer decide them.",
    fieldErrors: {},
    resetKey: Date.now(),
  };
}

/**
 * S-15: assign one department to every student matching the current filters.
 * The id list is resolved from the same filters the page displayed (never from
 * posted ids), and `fn_admin_bulk_assign_department` writes all rows in one
 * transaction with a per-row audit entry, so a batch cannot half-apply.
 */
export async function bulkAssignDepartmentAction(
  _prevState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const session = await adminSession();
  if (session.error) return session.error;
  const { supabase } = session;

  const parsed = bulkAssignDepartmentSchema.safeParse({
    departmentId: String(formData.get("departmentId") ?? ""),
    q: String(formData.get("q") ?? ""),
    dept: String(formData.get("dept") ?? ""),
    // The checkbox submits its value only when ticked.
    confirm: formData.get("confirm") === "yes" ? "yes" : undefined,
  });
  if (!parsed.success) {
    return failure("Choose a department before assigning it.", fieldErrorsFrom(parsed.error));
  }
  const input = parsed.data;
  if (input.confirm !== "yes") {
    return failure("Tick the confirmation box before assigning the department.");
  }

  const { data: rows, error: listError } = await supabase.rpc("fn_admin_list_users", {
    p_search: input.q || undefined,
    p_role: "student",
    p_department_id: input.dept && input.dept !== "none" ? input.dept : undefined,
    p_unassigned_department: input.dept === "none",
    p_limit: BULK_ASSIGN_LIMIT,
    p_offset: 0,
  });
  if (listError) return mapUserDbError(listError.message);

  const matched = rows ?? [];
  const total = matched[0]?.total_count ?? 0;
  if (total === 0) {
    return failure("No students match the current filters — nothing was changed.");
  }
  if (total > BULK_ASSIGN_LIMIT) {
    return failure(
      `More than ${BULK_ASSIGN_LIMIT} students match these filters — narrow the search and assign them in batches. Nothing was changed.`,
    );
  }

  const { data: changed, error } = await supabase.rpc("fn_admin_bulk_assign_department", {
    p_user_ids: matched.map((row) => row.id),
    p_department_id: input.departmentId,
  });
  if (error) return mapUserDbError(error.message);

  revalidatePath("/admin/users");
  const count = changed ?? 0;
  return {
    status: "success",
    message:
      count === 0
        ? "Every matching student already had that department — nothing changed."
        : `Assigned the department to ${count} student${count === 1 ? "" : "s"}. Each change is recorded in the audit log.`,
    fieldErrors: {},
    resetKey: Date.now(),
  };
}
