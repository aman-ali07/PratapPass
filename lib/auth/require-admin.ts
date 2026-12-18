import "server-only";

import { redirect } from "next/navigation";

import { landingPathForRole } from "@/lib/auth/landing";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Server-side gate for /admin pages. Anonymous visitors go to login with a
 * return path; signed-in non-admins go back to their portal. This only keeps
 * non-admins out of an inoperable console — every mutation is re-authorized
 * inside its SECURITY DEFINER function, which remains the authority.
 */
export async function requireAdmin(nextPath: string) {
  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(nextPath)}`);
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, role, full_name, is_active, is_verified")
    .eq("id", user.id)
    .maybeSingle();

  if (profile?.is_active !== true || profile?.role !== "admin") {
    redirect(landingPathForRole(profile?.role, profile?.is_verified));
  }

  return { supabase, user, profile };
}
