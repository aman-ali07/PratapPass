import type { AppStatus } from "@/components/student/status-badge";

/**
 * UX S-04: the first question an applicant asks is "where is my request?".
 * This derives one sentence from the application status plus its step chain, so
 * the answer does not require reading the timeline table. Pure so the copy is
 * unit-tested in every state, including the emergency single-HOD chain and the
 * hosteller warden step.
 */
export type StatusLineStep = {
  step_order: number;
  approver_role: string;
  status: string;
};

const STEP_ACTOR_LABELS: Record<string, string> = {
  faculty: "Faculty",
  hod: "HOD",
  warden: "Warden or HOD",
};

function actorLabel(role: string): string {
  return STEP_ACTOR_LABELS[role] ?? role.replace(/_/g, " ");
}

export function applicationStatusLine({
  status,
  steps,
  requestType = "gate_pass",
}: {
  status: AppStatus;
  steps: readonly StatusLineStep[];
  /** 0056: a relaxation never issues a pass, so its copy must not promise one. */
  requestType?: "gate_pass" | "attendance_relaxation";
}): string {
  switch (status) {
    case "additional_info_required":
      return "Waiting on you — a reviewer asked for more information.";
    case "approved":
      return requestType === "attendance_relaxation"
        ? "Approved — your attendance has been relaxed for that period."
        : "Approved — your pass is ready.";
    case "completed":
      return "Completed — this trip is closed.";
    case "rejected":
      return "Closed — not approved.";
    case "withdrawn":
      return "Withdrawn — you ended this request.";
    case "expired":
      return "Expired — the return time passed before it was approved. Submit a new request if you still need one.";
    default: {
      // `submitted` / `under_review`: the chain is moving. Naming the current
      // step is the whole point — "awaiting review" is what the badge already says.
      const pending = [...steps]
        .sort((a, b) => a.step_order - b.step_order)
        .find((step) => step.status === "pending");
      if (!pending) {
        return "Being processed — no action is needed from you.";
      }
      return `Waiting on ${actorLabel(pending.approver_role)} (step ${pending.step_order} of ${steps.length}).`;
    }
  }
}
