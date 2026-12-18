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
import { LoadError } from "@/components/ui/load-error";
import { REASON_LABELS, StatusBadge } from "@/components/student/status-badge";
import { isApplicantRole } from "@/lib/auth/applicant";
import { landingPathForRole } from "@/lib/auth/landing";
import { formatInstant } from "@/lib/format";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "My applications — PratapPass" };

/**
 * P-05: the applicant nav splits the history by request kind, so a student can
 * land on "Gate passes" or "Attendance relaxation" without scanning the other
 * process. An unknown/absent `type` keeps the combined list that the dashboard
 * and older links expect.
 */
type RequestKind = "gate_pass" | "attendance_relaxation";

const KINDS: Record<RequestKind, { heading: string; blurb: string; empty: string; applyHref: string; applyLabel: string }> = {
  gate_pass: {
    heading: "Gate passes",
    blurb: "Every gate pass you have requested, latest first.",
    empty: "No gate-pass requests yet. Submit one when you next need to leave campus.",
    applyHref: "/student/apply",
    applyLabel: "New gate pass",
  },
  attendance_relaxation: {
    heading: "Attendance relaxations",
    blurb: "Every attendance-relaxation request you have submitted, latest first.",
    empty: "No attendance-relaxation requests yet. Submit one with the medical document that covers the absence.",
    applyHref: "/student/apply?type=relaxation",
    applyLabel: "New relaxation request",
  },
};

function parseKind(value: string | undefined): RequestKind | undefined {
  return value === "gate_pass" || value === "attendance_relaxation" ? value : undefined;
}

export default async function RequestsHistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string }>;
}) {
  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login?next=%2Fstudent%2Frequests");
  }

  // Student-only surface — staff land on their dashboard until T-08 ships theirs.
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  if (!isApplicantRole(profile?.role)) {
    redirect(landingPathForRole(profile?.role));
  }

  const { type } = await searchParams;
  const kind = parseKind(type);
  const view = kind ? KINDS[kind] : undefined;

  let query = supabase
    .from("gate_pass_applications")
    .select("id, reason, request_type, status, submitted_at")
    .order("submitted_at", { ascending: false });
  if (kind) {
    query = query.eq("request_type", kind);
  }
  const { data: applications, error } = await query;

  if (error) {
    console.error("applications history fetch failed:", error.message, error.code);
  }

  return (
    <main id="main-content" className="mx-auto w-full max-w-4xl flex-1 px-4 py-10">
      <h1 className="text-2xl font-semibold">{view?.heading ?? "My applications"}</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {view?.blurb ??
          "Every request you have submitted — gate passes and attendance relaxations — latest first."}
      </p>
      {view && (
        <Button render={<Link href={view.applyHref} />} size="sm" className="mt-4 w-fit">
          {view.applyLabel}
        </Button>
      )}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">History</CardTitle>
          <CardDescription>
            Open an application for the full timeline, remarks, and your answers.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {error ? (
            <LoadError title="Your applications could not be loaded." />
          ) : applications?.length ? (
            <ol className="divide-y">
              {applications.map((application) => (
                <li key={application.id}>
                  <Link
                    href={`/student/requests/${application.id}`}
                    className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 hover:bg-muted/40"
                  >
                    <span className="font-medium">
                      {application.request_type === "attendance_relaxation"
                        ? "Attendance relaxation"
                        : `${REASON_LABELS[application.reason]} gate pass`}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      Submitted {formatInstant(application.submitted_at)}
                    </span>
                    <StatusBadge status={application.status} />
                  </Link>
                </li>
              ))}
            </ol>
          ) : (
            <div className="grid gap-3">
              <p className="text-sm text-muted-foreground">
                {view?.empty ??
                  "No applications yet. When you need to leave campus, submit a request and it will appear here with its live status."}
              </p>
              {!view && (
                <Button render={<Link href="/student/apply" />} size="sm" className="w-fit">
                  New application
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
