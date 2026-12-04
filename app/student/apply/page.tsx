import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AppFooter } from "@/components/layout/app-footer";
import { AppHeader } from "@/components/layout/app-header";
import { canRequestGatePass, isApplicantRole } from "@/lib/auth/applicant";
import { landingPathForRole } from "@/lib/auth/landing";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ApplicationForm } from "@/components/student/application-form";

export const metadata: Metadata = { title: "New application — PratapPass" };

export default async function ApplyPage() {
  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login?next=%2Fstudent%2Fapply");
  }

  // Applicant surface: admin/security opening this route directly should land
  // on their own dashboard instead of an operable application form.
  const { data: profile } = await supabase
    .from("profiles")
    .select("role, residency")
    .eq("id", user.id)
    .maybeSingle();
  if (!isApplicantRole(profile?.role)) {
    redirect(landingPathForRole(profile?.role));
  }
  const eligible = canRequestGatePass(profile.role, profile.residency);

  // KI-013: document requirements are admin-configured per reason. Students
  // cannot read `approval_rules` under RLS, so the definer helper exposes only
  // the boolean for the caller's department (override first, global fallback).
  const { data: rules, error: rulesError } = await supabase.rpc("fn_student_rules");
  if (rulesError) {
    console.error("student rule lookup failed:", rulesError.message, rulesError.code);
  }
  const documentRequiredByReason: Record<string, boolean> = {};
  for (const rule of rules ?? []) {
    documentRequiredByReason[rule.reason] = rule.requires_medical_document;
  }

  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader
        right={
          <Button render={<Link href="/student" />} variant="secondary" size="sm">
            Back to dashboard
          </Button>
        }
      />

      <main id="main-content" className="mx-auto w-full max-w-3xl flex-1 px-4 py-10">
        <h1 className="text-2xl font-semibold">New gate-pass application</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Submitted applications are routed to your department&apos;s approval chain;
          you will be notified at every step.
        </p>

        <Card className="mt-6">
          <CardHeader>
            <CardTitle className="text-base">Application details</CardTitle>
            <CardDescription>
              Emergency requests bypass the faculty step and reach the HOD directly.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!eligible ? (
              <div role="status" className="grid gap-2 text-sm">
                <p className="font-medium">Gate passes are not available for your account.</p>
                <p className="text-muted-foreground">
                  {profile.role === "student" && profile.residency === "hosteller"
                    ? "Hosteller students arrange outings with their hostel warden instead of requesting a college gate pass."
                    : "Your residency is not on file. Contact the administration office to have it recorded, then try again."}
                </p>
              </div>
            ) : rulesError ? (
              <p
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                Application rules could not be loaded, so the form cannot be shown. Refresh the
                page or contact the administration.
              </p>
            ) : (
              <ApplicationForm documentRequiredByReason={documentRequiredByReason} />
            )}
          </CardContent>
        </Card>
      </main>

      <AppFooter />
    </div>
  );
}
