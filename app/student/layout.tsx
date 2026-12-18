import type { ReactNode } from "react";

import { signOutAction } from "@/app/student/actions";
import { AppFooter } from "@/components/layout/app-footer";
import { AppHeader } from "@/components/layout/app-header";
import { ApplicantNav } from "@/components/layout/applicant-nav";
import { Button } from "@/components/ui/button";
import { isReviewerRole } from "@/lib/auth/roles";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Applicant chrome only. Authorization stays in each page (next layouts do not
 * re-run on client-side navigation, so a guard here would be stale on the first
 * soft navigation — same reasoning as the admin layout).
 *
 * The role read decides one nav item, not access: a failed lookup renders the
 * nav without "Review queue" rather than blocking the page.
 */
export default async function StudentLayout({ children }: { children: ReactNode }) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  let showReviewQueue = false;
  let unreadCount = 0;
  if (user) {
    const { data: profile, error } = await supabase
      .from("profiles")
      .select("role, is_verified")
      .eq("id", user.id)
      .maybeSingle();
    if (error) {
      console.error("student layout role lookup failed:", error.message, error.code);
    }
    // 0057: an unverified faculty claim has no queue, so do not advertise one.
    showReviewQueue = isReviewerRole(profile?.role) && profile?.is_verified !== false;

    // Nav badge only — a failed count renders the nav without a number rather
    // than blocking the page (same posture as the role read above).
    const { count, error: countError } = await supabase
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .is("read_at", null);
    if (countError) {
      console.error(
        "student layout unread count failed:",
        countError.message,
        countError.code,
      );
    }
    unreadCount = count ?? 0;
  }

  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader
        homeHref="/student"
        right={
          <form action={signOutAction}>
            <Button type="submit" variant="secondary" size="sm">
              Sign out
            </Button>
          </form>
        }
      />
      <ApplicantNav showReviewQueue={showReviewQueue} unreadCount={unreadCount} />
      <main id="main-content" className="mx-auto w-full max-w-5xl flex-1 px-4 py-10">
        {children}
      </main>
      <AppFooter />
    </div>
  );
}
