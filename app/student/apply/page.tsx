import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { canRequestGatePass, isApplicantRole } from "@/lib/auth/applicant";
import { landingPathForRole } from "@/lib/auth/landing";
import { cn } from "@/lib/utils";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ApplicationForm, type ReasonRule } from "@/components/student/application-form";
import {
  RelaxationForm,
  type FacultyOption,
} from "@/components/student/relaxation-form";

export const metadata: Metadata = { title: "New application — PratapPass" };

/**
 * Two request kinds live here because they answer the same question ("I need
 * something approved") with different paperwork:
 *
 * - a gate pass, which lets you leave campus and ends in a QR code;
 * - an attendance relaxation, which explains classes you already missed and
 *   ends in a faculty coordinator's decision (0056).
 *
 * The tab is a link, not client state, so the chosen flow survives a refresh
 * and can be linked to directly from the dashboard.
 */
export default async function ApplyPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string }>;
}) {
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

  const isStudent = profile.role === "student";
  const { type } = await searchParams;
  const tab = isStudent && type === "relaxation" ? "relaxation" : "gate_pass";

  const isDayScholar = isStudent && profile.residency === "day_scholar";
  const eligible = canRequestGatePass(profile.role, profile.residency);

  // KI-013 / UX S-05: document requirements and the pass window are
  // admin-configured per reason. Students cannot read `approval_rules` under
  // RLS, so the definer helper exposes the effective rule for the caller's
  // department (override first, global fallback).
  const { data: rules, error: rulesError } =
    tab === "gate_pass"
      ? await supabase.rpc("fn_student_rules")
      : { data: null, error: null };
  if (rulesError) {
    console.error("student rule lookup failed:", rulesError.message, rulesError.code);
  }
  const reasonRules: Record<string, ReasonRule> = {};
  for (const rule of rules ?? []) {
    reasonRules[rule.reason] = {
      requiresMedicalDocument: rule.requires_medical_document,
      passValidityHours: rule.pass_validity_hours,
    };
  }

  // The coordinator list is the whole faculty directory, not an
  // admin-configured chain: the request goes to the person the student names.
  const { data: facultyRows, error: facultyError } =
    tab === "relaxation"
      ? await supabase.rpc("fn_faculty_directory")
      : { data: null, error: null };
  if (facultyError) {
    console.error("faculty directory lookup failed:", facultyError.message, facultyError.code);
  }
  const faculty: FacultyOption[] = (facultyRows ?? []).map((member) => ({
    id: member.id,
    fullName: member.full_name,
    designation: member.designation,
    departmentName: member.department_name,
  }));

  const tabs = [
    { value: "gate_pass", href: "/student/apply", label: "Gate pass" },
    {
      value: "relaxation",
      href: "/student/apply?type=relaxation",
      label: "Attendance relaxation",
    },
  ] as const;

  return (
    <main id="main-content" className="mx-auto w-full max-w-3xl flex-1 px-4 py-10">
      <h1 className="text-2xl font-semibold">New request</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {tab === "relaxation"
          ? "Missed classes for medical reasons? Ask the faculty member you choose to relax your attendance — they can forward it to your HOD."
          : isStudent && profile.residency === "hosteller"
            ? "Hostel requests are reviewed by your warden or your HOD — either approval is enough. You will be notified at every step."
            : isDayScholar
              ? "Day scholars are not scanned back in, so no return time is needed — your pass covers the 24 hours from departure. You will be notified at every step."
              : "Submitted applications are routed to your department's approval chain; you will be notified at every step."}
      </p>

      {isStudent && (
        <nav
          aria-label="Request type"
          className="mt-5 flex flex-wrap gap-1 rounded-lg bg-muted/50 p-1 sm:w-fit"
        >
          {tabs.map((item) => {
            const active = item.value === tab;
            return (
              <Link
                key={item.value}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-11 flex-1 items-center justify-center rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground sm:flex-none",
                  active && "bg-background text-foreground shadow-sm ring-1 ring-foreground/10",
                )}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      )}

      {tab === "relaxation" ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle className="text-base">Attendance relaxation</CardTitle>
            <CardDescription>
              Attach the medical certificate covering the dates you were absent.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {facultyError ? (
              <p
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                The faculty list could not be loaded, so the form cannot be shown. Refresh the
                page or contact the administration.
              </p>
            ) : faculty.length === 0 ? (
              <div role="status" className="grid gap-2 text-sm">
                <p className="font-medium">There is no faculty member to send this to yet.</p>
                <p className="text-muted-foreground">
                  Faculty accounts are created by the administration. Contact the office and
                  try again once your department&apos;s faculty are listed.
                </p>
              </div>
            ) : (
              <RelaxationForm faculty={faculty} />
            )}
          </CardContent>
        </Card>
      ) : (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle className="text-base">Application details</CardTitle>
            <CardDescription>
              Priority requests bypass the faculty step and reach the HOD directly.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!eligible ? (
              <div role="status" className="grid gap-2 text-sm">
                <p className="font-medium">Gate passes are not available for your account.</p>
                <p className="text-muted-foreground">
                  Your residency is not on file. Contact the administration office to have it
                  recorded, then try again.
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
              <ApplicationForm reasonRules={reasonRules} isDayScholar={isDayScholar} />
            )}
          </CardContent>
        </Card>
      )}
    </main>
  );
}
