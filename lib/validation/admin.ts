import { z } from "zod";

import { emailSchema, fullNameSchema, rollNumberSchema } from "@/lib/validation/auth";

/**
 * Boundary schemas for the admin console. The SECURITY DEFINER functions
 * re-validate the same contracts; these exist so the forms fail fast with
 * field-level copy instead of round-tripping to the database.
 */

export const departmentSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, { error: "Department name must be at least 2 characters." })
    .max(80, { error: "Department name must fit in 80 characters." }),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{2,12}$/, {
      error: "Code must be 2-12 characters: A-Z, 0-9 or hyphen.",
    }),
});

export type DepartmentInput = z.infer<typeof departmentSchema>;

// `z.guid()` checks the Postgres uuid shape without Zod 4's version/variant
// rules: the seed and smoke fixtures intentionally use version-0 ids.
export const departmentIdSchema = z.guid({ error: "Malformed department reference." });
export const userIdSchema = z.guid({ error: "Malformed user reference." });

export const userRoleSchema = z.enum(["student", "faculty", "hod", "warden", "security", "admin"], {
  error: "Choose a role.",
});
export type AdminUserRole = z.infer<typeof userRoleSchema>;

const optionalDepartmentId = z
  .string()
  .trim()
  .transform((value) => (value === "" ? null : value))
  .pipe(z.guid({ error: "Choose a valid department." }).nullable());

const optionalRollNumber = z
  .string()
  .trim()
  .transform((value) => (value === "" ? null : value))
  .pipe(rollNumberSchema.nullable());

const optionalDesignation = z
  .string()
  .trim()
  .max(80, { error: "Designation must fit in 80 characters." })
  .transform((value) => (value === "" ? null : value));

/**
 * Students may be recorded as a day scholar or a hosteller (0032); anything
 * else is the same "not recorded" state the database permits at rest. Staff
 * never carry a residency and the transform below nulls it for them.
 */
const optionalResidency = z
  .string()
  .trim()
  .transform((value) => (value === "" ? null : value))
  .pipe(z.enum(["day_scholar", "hosteller"]).nullable());

const userFieldsSchema = z.object({
  fullName: fullNameSchema,
  role: userRoleSchema,
  departmentId: optionalDepartmentId,
  rollNumber: optionalRollNumber,
  designation: optionalDesignation,
  residency: optionalResidency,
});

type UserFields = z.infer<typeof userFieldsSchema>;

/**
 * Cross-field contract shared by create/update. The database enforces the same
 * rules; this copy exists so the form highlights the right input.
 */
function checkRoleFields(data: UserFields, ctx: z.RefinementCtx): void {
  if (data.role === "student") {
    if (!data.rollNumber) {
      ctx.addIssue({
        code: "custom",
        path: ["rollNumber"],
        message: "Students need a roll number.",
      });
    }
    if (!data.departmentId) {
      ctx.addIssue({
        code: "custom",
        path: ["departmentId"],
        message: "Students need a department assignment.",
      });
    }
    return;
  }

  if ((data.role === "faculty" || data.role === "hod") && !data.departmentId) {
    ctx.addIssue({
      code: "custom",
      path: ["departmentId"],
      message: "Faculty and HOD accounts need a department.",
    });
  }
  // A warden serves every hostel, so the account deliberately has no department.
}

/** Staff never carry a roll number or residency; students never a designation. */
function roleAdjustedFields(
  data: UserFields,
): Pick<UserFields, "rollNumber" | "designation" | "residency"> {
  return {
    rollNumber: data.role === "student" ? data.rollNumber : null,
    designation: data.role === "student" ? null : data.designation,
    residency: data.role === "student" ? data.residency : null,
  };
}

export const createUserSchema = userFieldsSchema
  .extend({ email: emailSchema })
  .superRefine(checkRoleFields)
  .transform((data) => ({ ...data, ...roleAdjustedFields(data) }));

export const updateUserSchema = userFieldsSchema
  .extend({ userId: userIdSchema })
  .superRefine(checkRoleFields)
  .transform((data) => ({ ...data, ...roleAdjustedFields(data) }));

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

/**
 * Activation toggle (KI-015). The form's hidden field carries "true"/"false";
 * anything else is rejected rather than coerced, so a malformed request can
 * never flip the account by accident.
 */
export const setUserActiveSchema = z.object({
  userId: userIdSchema,
  active: z.enum(["true", "false"]).transform((value) => value === "true"),
});

export type SetUserActiveInput = z.infer<typeof setUserActiveSchema>;

/**
 * 0057: verification is a separate write from activation because it grants a
 * different thing — the right to decide other people's requests.
 */
export const setUserVerifiedSchema = z.object({
  userId: userIdSchema,
  verified: z.enum(["true", "false"]).transform((value) => value === "true"),
});

export type SetUserVerifiedInput = z.infer<typeof setUserVerifiedSchema>;

/**
 * GET filters on /admin/users. Malformed or repeated query values degrade to
 * "no filter" instead of erroring a read-only page.
 */
export const USER_PAGE_SIZE = 25;

/**
 * Department filter: every department, the unassigned backlog ("none"), or one
 * department id. "none" is how the 800+ legacy accounts that predate the
 * registration department are found (S-15).
 */
const departmentFilterSchema = z
  .union([z.literal(""), z.literal("none"), z.guid()])
  .catch("");

export const userSearchSchema = z.object({
  q: z.string().trim().max(100, { error: "Search is limited to 100 characters." }).catch(""),
  role: z.union([userRoleSchema, z.literal("")]).catch(""),
  dept: departmentFilterSchema,
  page: z.coerce.number().int().min(1).max(1000).catch(1),
});

export type UserSearchFilter = z.infer<typeof userSearchSchema>;

/**
 * Bulk department assignment (S-15). The batch is resolved server-side from
 * these same filters rather than trusting a posted id list, so the UI can show
 * "every student matching this filter" without shipping 800 ids to the browser.
 * `confirm` is the explicit acknowledgment checkbox; a request without it is
 * refused before any row changes.
 */
export const bulkAssignDepartmentSchema = z.object({
  departmentId: z.guid({ error: "Choose a department." }),
  q: z.string().trim().max(100, { error: "Search is limited to 100 characters." }).catch(""),
  dept: departmentFilterSchema,
  confirm: z.string().optional(),
});

export type BulkAssignDepartmentInput = z.infer<typeof bulkAssignDepartmentSchema>;

/** The bulk write ceiling in 0044; larger batches must be split. */
export const BULK_ASSIGN_LIMIT = 1000;

// Approval rules (T-12c) -------------------------------------------------------

export const gateReasonSchema = z.enum(["medical", "personal", "emergency", "other"], {
  error: "Choose a gate reason.",
});
export type GateReason = z.infer<typeof gateReasonSchema>;

/**
 * The four supported chains. Order matters: `fn_submit_application` creates
 * steps in array order, so "hod,faculty" is a real (if unusual) configuration.
 * The database re-validates the same shape (0015).
 */
export const RULE_CHAIN_VALUES = ["faculty", "faculty,hod", "hod", "hod,faculty"] as const;
export type RuleChainValue = (typeof RULE_CHAIN_VALUES)[number];
export const ruleChainSchema = z.enum(RULE_CHAIN_VALUES, {
  error: "Choose an approval chain.",
});

export const ruleIdSchema = z.guid({ error: "Malformed rule reference." });

const ruleFields = {
  reason: gateReasonSchema,
  chain: ruleChainSchema,
  requiresMedicalDocument: z.string().transform((value) => value === "on"),
  passValidityHours: z.coerce
    // `z.coerce` turns "abc" into NaN before the int check, and a NaN failure
    // would otherwise surface Zod's default "expected number, received NaN"
    // in the admin form. The type error carries the product copy instead.
    .number({ error: "Enter a whole number of hours." })
    .int({ error: "Enter a whole number of hours." })
    .min(1, { error: "Pass validity must be at least 1 hour." })
    .max(720, { error: "Pass validity cannot exceed 720 hours." }),
};

function checkEmergencyChain(
  data: { reason: GateReason; chain: RuleChainValue },
  ctx: z.RefinementCtx,
): void {
  if (data.reason === "emergency" && data.chain !== "hod") {
    ctx.addIssue({
      code: "custom",
      path: ["chain"],
      message: "Emergency requests always route directly to the HOD.",
    });
  }
}

export const createRuleSchema = z
  .object({ ...ruleFields, departmentId: departmentIdSchema })
  .superRefine(checkEmergencyChain);

export const updateRuleSchema = z
  .object({ ...ruleFields, ruleId: ruleIdSchema })
  .superRefine(checkEmergencyChain);

export type CreateRuleInput = z.infer<typeof createRuleSchema>;
export type UpdateRuleInput = z.infer<typeof updateRuleSchema>;

// Analytics & audit (T-13) -----------------------------------------------------

/** Rows per audit page; the SQL clamps to the same 1..200 window. */
export const AUDIT_PAGE_SIZE = 50;

/**
 * A real calendar date (rejects 2026-02-31, which Date would silently roll
 * into March). Empty means "no bound"; a malformed value degrades to no bound
 * rather than erroring, matching the search schemas above.
 */
const dateOnlySchema = z
  .string()
  .trim()
  .refine(
    (value) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const parsed = new Date(`${value}T00:00:00Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    },
    { error: "Use a real date (YYYY-MM-DD)." },
  );

export const auditFilterSchema = z.object({
  actor: z.union([z.literal(""), z.literal("system"), z.guid()]).catch(""),
  action: z.string().trim().max(80, { error: "Filter at most 80 characters." }).catch(""),
  from: z.union([dateOnlySchema, z.literal("")]).catch(""),
  to: z.union([dateOnlySchema, z.literal("")]).catch(""),
  page: z.coerce.number().int().min(1).max(1000).catch(1),
});

export type AuditFilter = z.infer<typeof auditFilterSchema>;
