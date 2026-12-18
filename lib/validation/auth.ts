import { z } from "zod";

/**
 * Shared auth validation. Roll numbers are canonicalized to uppercase so the
 * stored value and the case-folded DB index (0002 `lower(roll_number)`) can
 * never disagree. Format is a placeholder until the institutional pattern +
 * department prefix map arrive (KI-001).
 */
export const rollNumberSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{3,20}$/, {
    error: "Roll number must be 3–20 letters or digits (institutional format pending).",
  });

export const fullNameSchema = z
  .string()
  .trim()
  .min(2, { error: "Enter your full name (at least 2 characters)." })
  .max(80, { error: "Name must fit in 80 characters." })
  .transform((value) => value.replace(/\s+/g, " "));

export const passwordSchema = z
  .string()
  .min(8, { error: "Password must be at least 8 characters." })
  .max(72, { error: "Password must be at most 72 characters." });

// Normalize (trim + lowercase) BEFORE validating — a pasted
// "Aman.1@MpGi.ac.in " must still validate instead of failing on the space.
//
// The 255 cap is the provider's, not an RFC preference: GoTrue answers a
// 256-character address with `validation_failed: An email address is too long`
// (measured on the local stack), which the auth actions cannot map to a field,
// so it surfaced as a generic "could not be created" with no highlight. Trim
// first: spaces around a long address are discarded, not counted.
export const emailSchema = z
  .string()
  .trim()
  .max(255, { error: "Enter a valid email address." })
  .toLowerCase()
  .pipe(z.email({ error: "Enter a valid email address." }));

export const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, { error: "Enter your password." }),
});

/**
 * Where the student lives decides whether the college gate pass applies (0032):
 * day scholars may request one, hostellers go through their warden.
 */
export const residencySchema = z.enum(["day_scholar", "hosteller"], {
  error: "Choose whether you are a day scholar or a hosteller.",
});

/**
 * The department is chosen at registration so the student can submit straight
 * away (S-01, KI-001). `guid` rather than `uuid` matches the rest of this
 * codebase's id boundaries — Zod 4's `uuid()` rejects the version-0 ids the
 * local fixtures use (T-12a).
 */
export const departmentIdSchema = z
  .string()
  .trim()
  .min(1, { error: "Choose your department." })
  .pipe(z.guid({ error: "Choose a department from the list." }));

export const signUpSchema = z.object({
  fullName: fullNameSchema,
  rollNumber: rollNumberSchema,
  departmentId: departmentIdSchema,
  residency: residencySchema,
  email: emailSchema,
  password: passwordSchema,
});

/**
 * A self-registered faculty member is an applicant, not an approver (0057).
 * The form asks for the identity fields only — a staff employee id and the
 * verification itself belong to the administration, so neither is a signup
 * field. `signUpSchema` keeps its student shape so existing callers and tests
 * are unaffected.
 */
export const signUpFacultySchema = z.object({
  fullName: fullNameSchema,
  departmentId: departmentIdSchema,
  email: emailSchema,
  password: passwordSchema,
});

export const passwordResetRequestSchema = z.object({
  email: emailSchema,
});

/** Confirm-password is a form-level guard; only `password` reaches Supabase. */
export const passwordUpdateSchema = z
  .object({
    password: passwordSchema,
    confirmPassword: z.string().min(1, { error: "Repeat the new password." }),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    error: "Passwords do not match.",
  });

export type SignInInput = z.infer<typeof signInSchema>;
export type SignUpInput = z.infer<typeof signUpSchema>;

export type SignUpFacultyInput = z.infer<typeof signUpFacultySchema>;
export type PasswordResetRequestInput = z.infer<typeof passwordResetRequestSchema>;
export type PasswordUpdateInput = z.infer<typeof passwordUpdateSchema>;
