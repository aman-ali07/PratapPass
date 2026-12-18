/**
 * Where each role belongs after authentication. Pure and shared by the sign-in
 * action, middleware's auth-route bounce, and the wrong-portal guards so staff
 * never land on the student dashboard (KI-017).
 *
 * Unknown/absent roles fall back to the student portal, which is the safe
 * default for a self-registered student and renders honest empty cards for
 * anyone else.
 */
export type PortalRole = "student" | "faculty" | "hod" | "warden" | "security" | "admin";

/**
 * `isVerified` defaults to true because every admin-provisioned account is
 * verified. Only a self-registered faculty claim (0057) carries false, and that
 * account has no queue to land on — `/approver` would bounce it straight back.
 */
export function landingPathForRole(
  role: string | null | undefined,
  isVerified: boolean | null | undefined = true,
): string {
  switch (role) {
    case "admin":
      return "/admin";
    case "faculty":
      // An unverified faculty member is an applicant until the roster check.
      return isVerified === false ? "/student" : "/approver/requests";
    case "hod":
    case "warden":
      return "/approver/requests";
    case "security":
      return "/verify";
    case "student":
    default:
      return "/student";
  }
}
