import { z } from "zod";

/**
 * Decision input for `fn_decide_application` (the SECURITY DEFINER authority
 * re-checks role, department, chain order and remarks length — the boundary
 * schema just mirrors the contract members so both sides fail identically).
 */
export const decisionSchema = z.object({
  // `z.guid()` rather than `z.uuid()`: Postgres accepts version-0 uuids, and
  // the seed/smoke fixtures use them (Zod 4's uuid() enforces version bits).
  applicationId: z.guid({ error: "Malformed application reference." }),
  action: z.enum(["approve", "reject", "request_info", "escalate"] as const, {
    error: "Choose an approval action.",
  }),
  remarks: z
    .string()
    .trim()
    .max(1000, { error: "Remarks must fit in 1000 characters." })
    .optional(),
}).refine(
  (decision) => decision.action === "approve" || (decision.remarks ?? "").length > 0,
  {
    error: "Remarks are required when rejecting, escalating or requesting information.",
    path: ["remarks"],
  },
);

export type DecisionInput = z.infer<typeof decisionSchema>;

/**
 * An administrator's direct decision (`fn_admin_decide_application`). The
 * function accepts only approve/reject and still refuses approval of an
 * overdue request, so this schema mirrors exactly that surface.
 */
export const adminDecisionSchema = z
  .object({
    applicationId: z.guid({ error: "Malformed application reference." }),
    action: z.enum(["approve", "reject"] as const, {
      error: "Choose an administrator decision.",
    }),
    remarks: z
      .string()
      .trim()
      .max(1000, { error: "Remarks must fit in 1000 characters." })
      .optional(),
  })
  .refine((decision) => decision.action === "approve" || (decision.remarks ?? "").length > 0, {
    error: "Remarks are required when rejecting an application.",
    path: ["remarks"],
  });

export type AdminDecisionInput = z.infer<typeof adminDecisionSchema>;
