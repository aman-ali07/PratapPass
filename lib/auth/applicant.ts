/**
 * Applicant surface policy (0032). A gate pass lets someone leave campus:
 *
 * - day-scholar students (their residence is outside the college),
 * - teaching staff (faculty and HOD),
 *
 * and nobody else. Hosteller students are handled by their warden, and gate
 * security/admin do not apply for passes through this system.
 *
 * The database is the authority (`fn_submit_application`); these helpers keep
 * the UI from offering a form that would be rejected.
 */
export const APPLICANT_ROLES = ["student", "faculty", "hod"] as const;

export type ApplicantRole = (typeof APPLICANT_ROLES)[number];

export type Residency = "day_scholar" | "hosteller";

export function isApplicantRole(role: string | null | undefined): role is ApplicantRole {
  return role === "student" || role === "faculty" || role === "hod";
}

/**
 * Staff are eligible regardless of residency; a student is eligible only with
 * an explicit `day_scholar` on file. A missing value fails closed until an
 * administrator records it.
 */
export function canRequestGatePass(
  role: string | null | undefined,
  residency: string | null | undefined,
): boolean {
  if (role === "faculty" || role === "hod") return true;
  return role === "student" && residency === "day_scholar";
}
