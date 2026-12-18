/**
 * Applicant surface policy (0032, widened by 0042). A gate pass lets someone
 * leave campus:
 *
 * - students, whatever their residency — a hosteller's request is decided by
 *   the warden or the HOD instead of the teaching-department chain,
 * - teaching staff (faculty and HOD),
 *
 * and nobody else. Gate security/admin do not apply for passes through this
 * system, and a warden decides requests rather than filing their own.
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
 * Staff are eligible regardless of residency; a student is eligible once an
 * explicit residency is on file (0042 made hostellers eligible too). A missing
 * value still fails closed until an administrator records it.
 */
export function canRequestGatePass(
  role: string | null | undefined,
  residency: string | null | undefined,
): boolean {
  if (role === "faculty" || role === "hod") return true;
  return role === "student" && (residency === "day_scholar" || residency === "hosteller");
}
