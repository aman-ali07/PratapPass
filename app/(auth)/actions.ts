"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";

import { type AuthActionState } from "@/lib/auth/form-state";
import { submittedValues } from "@/lib/form-values";
import { landingPathForRole } from "@/lib/auth/landing";
import { sanitizeRedirectPath } from "@/lib/auth/redirect";
import {
  RATE_LIMITED_MESSAGE,
  RATE_LIMITS,
  callerFingerprint,
  digest,
  isRateLimited,
} from "@/lib/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { env } from "@/lib/env";
import { fieldErrorsFrom } from "@/lib/validation/field-errors";
import {
  type SignInInput,
  type SignUpInput,
  passwordResetRequestSchema,
  passwordUpdateSchema,
  signInSchema,
  signUpSchema,
} from "@/lib/validation/auth";

/**
 * Known provider messages map to actionable copy; anything else must never
 * reach users raw (it can carry GoTrue/Postgres internals), so it is logged
 * server-side for diagnosis and replaced by a per-verb fallback.
 */
/**
 * Build a failed result that carries the submitted values, so the form can
 * restore them with `defaultValue` after React resets it (KI-032).
 */
function failure(
  message: string,
  fieldErrors: Record<string, string[]> = {},
  formData?: FormData,
): AuthActionState {
  return {
    status: "error",
    message,
    fieldErrors,
    submitted: formData ? submittedValues(formData) : undefined,
  };
}

function friendlyAuthError(message: string, fallback: string): string {
  const known: Record<string, string> = {
    "User already registered": "An account with this email already exists — try signing in.",
    "Email not confirmed": "Confirm your email first, then sign in.",
    "Invalid login credentials": "Email or password is incorrect.",
    "Email rate limit exceeded": "Too many attempts — wait a moment and try again.",
    // KI-015: deactivated accounts stay in the audit trail but cannot sign in.
    "User is banned":
      "This account has been deactivated — contact the administration if you believe this is a mistake.",
    // Trigger/DB-side signup failure: with case-folded uniqueness (0002) its
    // likeliest cause is a concurrent roll-number registration.
    "Database error saving new user":
      "The account could not be created — this roll number may have just been registered. Try again or use a different one.",
  };
  const mapped = known[message];
  if (!mapped) {
    console.error("Unhandled auth provider error:", message);
  }
  return mapped ?? fallback;
}

export async function signUpStudent(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const parsed = signUpSchema.safeParse({
    fullName: String(formData.get("fullName") ?? ""),
    rollNumber: String(formData.get("rollNumber") ?? ""),
    residency: String(formData.get("residency") ?? ""),
    email: String(formData.get("email") ?? ""),
    password: String(formData.get("password") ?? ""),
  });

  if (!parsed.success) {
    return failure("Please fix the highlighted fields.", fieldErrorsFrom(parsed.error), formData);
  }
  const input = parsed.data satisfies SignUpInput;

  const supabase = await createSupabaseServerClient();
  const fingerprint = callerFingerprint(await headers());

  if (await isRateLimited(`auth:signup:${fingerprint}`, RATE_LIMITS.signUp)) {
    return failure(RATE_LIMITED_MESSAGE, {}, formData);
  }

  // Roll numbers are unique across profiles; anon users cannot read profiles,
  // so the boundary check lives in this SECURITY DEFINER RPC (SECURITY.md §5).
  const { data: available, error: checkError } = await supabase.rpc(
    "check_roll_number_available",
    { candidate: input.rollNumber },
  );
  if (checkError) {
    return failure("Could not verify the roll number — please try again.", {}, formData);
  }
  if (!available) {
    return failure("This roll number is already registered.", { rollNumber: ["Already in use"] }, formData);
  }

  const { data, error } = await supabase.auth.signUp({
    email: input.email,
    password: input.password,
    options: {
      data: {
        full_name: input.fullName,
        roll_number: input.rollNumber,
        residency: input.residency,
      },
    },
  });

  if (error) {
    return failure(
      friendlyAuthError(error.message, "The account could not be created — please try again."),
      {},
      formData,
    );
  }

  // When email confirmation is enabled (cloud projects), signUp returns the
  // user without a session — the auth.users trigger has already created the
  // student profile row.
  if (data.user && !data.session) {
    return {
      status: "needs-email-confirmation",
      message: "Account created — confirm the link in your email to sign in.",
      fieldErrors: {},
    };
  }

  redirect(landingPathForRole("student"));
}

export async function signIn(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const parsed = signInSchema.safeParse({
    email: String(formData.get("email") ?? ""),
    password: String(formData.get("password") ?? ""),
  });

  if (!parsed.success) {
    return failure("Please fix the highlighted fields.", fieldErrorsFrom(parsed.error), formData);
  }
  const input = parsed.data satisfies SignInInput;

  const supabase = await createSupabaseServerClient();
  const fingerprint = callerFingerprint(await headers());

  // Two buckets: the account is the useful unit for credential stuffing, the
  // IP catches a single host spraying many accounts. The IP ceiling is high
  // because a campus NAT puts every student behind one address (KI-009).
  if (
    (await isRateLimited(
      `auth:signin:acct:${digest(input.email)}`,
      RATE_LIMITS.signInAccount,
    )) ||
    (await isRateLimited(`auth:signin:ip:${fingerprint}`, RATE_LIMITS.signInIp))
  ) {
    return failure(RATE_LIMITED_MESSAGE, {}, formData);
  }

  const { data, error } = await supabase.auth.signInWithPassword(input);

  if (error) {
    return failure(
      friendlyAuthError(error.message, "Sign-in failed — check your credentials and try again."),
      {},
      formData,
    );
  }

  // Role-aware landing (KI-017): staff must not start on the student dashboard.
  let role: string | null = null;
  if (data.user) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", data.user.id)
      .maybeSingle();
    role = profile?.role ?? null;
  }

  // `next` is generated by middleware for protected-path redirects; re-validate
  // here because FormData values are user-controlled.
  redirect(
    sanitizeRedirectPath(String(formData.get("next") ?? "")) ?? landingPathForRole(role),
  );
}

/**
 * Start a password reset. The response is the same whether or not the address
 * exists, so this cannot be used to enumerate accounts. The link points at the
 * callback route, which exchanges the recovery token for a session; the email
 * template must use `{{ .TokenHash }}` (docs/GO_LIVE.md) so the link also works
 * when opened on a different device than the one that requested it.
 */
export async function requestPasswordReset(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const parsed = passwordResetRequestSchema.safeParse({
    email: String(formData.get("email") ?? ""),
  });

  if (!parsed.success) {
    return failure("Please fix the highlighted fields.", fieldErrorsFrom(parsed.error), formData);
  }

  const supabase = await createSupabaseServerClient();
  const fingerprint = callerFingerprint(await headers());

  if (
    (await isRateLimited(
      `auth:reset:acct:${digest(parsed.data.email)}`,
      RATE_LIMITS.passwordReset,
    )) ||
    (await isRateLimited(`auth:reset:ip:${fingerprint}`, RATE_LIMITS.passwordReset))
  ) {
    return failure(RATE_LIMITED_MESSAGE, {}, formData);
  }

  const redirectTo = `${env.NEXT_PUBLIC_SITE_URL}/auth/callback?next=${encodeURIComponent(
    "/reset-password",
  )}`;

  const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email, {
    redirectTo,
  });

  // Provider errors stay server-side: surfacing them would reveal whether the
  // address exists and leak GoTrue internals.
  if (error) {
    console.error("password reset request failed:", error.message);
  }

  return {
    status: "email-sent",
    message:
      "If an account exists for that address, a reset link is on its way. Check your inbox and spam folder.",
    fieldErrors: {},
  };
}

/**
 * Complete a reset. Reaching this action requires the recovery session created
 * by /auth/callback; an expired or already-used link has no session, so the
 * form reports it instead of calling Supabase. Other sessions are revoked after
 * a successful change (a stolen session must not survive the reset).
 */
export async function updatePassword(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const parsed = passwordUpdateSchema.safeParse({
    password: String(formData.get("password") ?? ""),
    confirmPassword: String(formData.get("confirmPassword") ?? ""),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      status: "error",
      message: "This reset link has expired or was already used — request a new one.",
      fieldErrors: {},
    };
  }

  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) {
    console.error("password update failed:", error.message);
    return {
      status: "error",
      message: friendlyAuthError(
        error.message,
        "The password could not be updated — request a new link and try again.",
      ),
      fieldErrors: {},
    };
  }

  const { error: revokeError } = await supabase.auth.signOut({ scope: "others" });
  if (revokeError) {
    console.error("other-session revocation failed:", revokeError.message);
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  redirect(landingPathForRole(profile?.role));
}
