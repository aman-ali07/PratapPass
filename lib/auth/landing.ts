/**
 * Where each role belongs after authentication. Pure and shared by the sign-in
 * action, middleware's auth-route bounce, and the wrong-portal guards so staff
 * never land on the student dashboard (KI-017).
 *
 * Unknown/absent roles fall back to the student portal, which is the safe
 * default for a self-registered student and renders honest empty cards for
 * anyone else.
 */
export type PortalRole = "student" | "faculty" | "hod" | "security" | "admin";

export function landingPathForRole(role: string | null | undefined): string {
  switch (role) {
    case "admin":
      return "/admin";
    case "faculty":
    case "hod":
      return "/approver/requests";
    case "security":
      return "/verify";
    case "student":
    default:
      return "/student";
  }
}
