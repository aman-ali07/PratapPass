/**
 * Reviewer surface policy (0042). Faculty and HODs decide their department's
 * steps; a `warden` step belongs to the hosteller chain and is decided by any
 * warden OR the applicant's HOD — either approval is enough (owner decision
 * C-2). These helpers mirror `fn_decide_application` so the queue and the
 * decision panel never offer an action the database would refuse.
 */
export const REVIEWER_ROLES = ["faculty", "hod", "warden"] as const;

export type ReviewerRole = (typeof REVIEWER_ROLES)[number];

export function isReviewerRole(role: string | null | undefined): role is ReviewerRole {
  return role === "faculty" || role === "hod" || role === "warden";
}

export function canDecideStep(
  viewerRole: string | null | undefined,
  stepRole: string | null | undefined,
): boolean {
  if (stepRole === "warden") return viewerRole === "warden" || viewerRole === "hod";
  return viewerRole !== null && viewerRole === stepRole;
}
