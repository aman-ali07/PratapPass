import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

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
import { DecisionPanel } from "@/components/approver/decision-panel";
import { ApplicationReadOnlySections } from "@/components/applications/application-detail";
import { landingPathForRole } from "@/lib/auth/landing";
import { canDecideStep, isReviewerRole } from "@/lib/auth/roles";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { signOutAction } from "@/app/student/actions";

export const metadata: Metadata = { title: "Review application — PratapPass" };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ApproverDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // Non-UUID scraping must 404, not reach PostgREST.
  if (!UUID_PATTERN.test(id)) {
    notFound();
  }

  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=%2Fapprover%2Frequests%2F${id}`);
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, is_verified, full_name, department:departments(id, name)")
    .eq("id", user.id)
    .maybeSingle();
  // 0057: an unverified faculty claim has no queue — RLS returns nothing for
  // it, so an empty board would read as a broken page. Send it back to the
  // applicant surface it still owns.
  if (!isReviewerRole(profile?.role) || profile?.is_verified === false) {
    redirect(landingPathForRole(profile?.role, profile?.is_verified));
  }

  // RLS scopes this read to the viewer's department — an out-of-scope id comes
  // back empty and becomes a plain 404 (acceptance: no existence leak).
  const { data: application, error } = await supabase
    .from("gate_pass_applications")
    .select(
      "id, department_id, reason, request_type, status, departure_at, expected_return_at, explanation, additional_info, submitted_at, student:profiles!gate_pass_applications_student_id_fkey(full_name, roll_number), medical_documents(id, label, content_type, byte_size, uploaded_at), approval_steps(step_order, approver_role, assigned_to, status, decided_at), approval_actions(id, action, remarks, created_at, actor:profiles(full_name))",
    )
    .eq("id", id)
    .maybeSingle();

  if (error) {
    console.error("approver detail fetch failed:", error.message, error.code);
  }
  if (!application) {
    notFound();
  }

  const steps = [...(application.approval_steps ?? [])].sort(
    (a, b) => a.step_order - b.step_order,
  );

  // Reachable-decision check mirrors the queue's rule (min pending step, chain
  // order) plus `fn_decide_application`'s guards: only then does the panel
  // render — a stale UI never shows an action the function would refuse.
  // 0054: a request past its expected return time can no longer be decided
  // (approval is refused in the database); the expiry sweep closes it instead.
  // 0056: a relaxation has no return trip, so that rule does not apply to it.
  const overdue =
    application.request_type === "gate_pass" &&
    (application.status === "submitted" || application.status === "under_review") &&
    Date.parse(application.expected_return_at) <= Date.now();
  const decisionable =
    (application.status === "submitted" || application.status === "under_review") && !overdue;
  const pendingSteps = steps.filter((step) => step.status === "pending");
  const reachableStep =
    decisionable && pendingSteps.length > 0
      ? pendingSteps.reduce((a, b) => (a.step_order <= b.step_order ? a : b))
      : null;
  const decisionByViewer =
    reachableStep !== null &&
    canDecideStep(profile.role, reachableStep.approver_role) &&
    (reachableStep.assigned_to === null || reachableStep.assigned_to === user.id);

  // 0056: a coordinator who cannot accept the document hands the final decision
  // to the applicant's HOD. Only the faculty step of a relaxation can be
  // escalated — a gate pass has no such path, and once the HOD holds the step
  // there is nowhere left to send it.
  const isRelaxation = application.request_type === "attendance_relaxation";
  const canEscalate =
    isRelaxation &&
    decisionByViewer &&
    profile.role === "faculty" &&
    reachableStep !== null &&
    reachableStep.approver_role === "faculty";

  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader
        right={
          <form action={signOutAction}>
            <Button type="submit" variant="secondary" size="sm">
              Sign out
            </Button>
          </form>
        }
      />

      <main id="main-content" className="mx-auto w-full max-w-4xl flex-1 px-4 py-10">
        <p className="text-sm text-muted-foreground">
          <Link href="/approver/requests" className="underline-offset-4 hover:underline">
            Review queue
          </Link>
        </p>
        <ApplicationReadOnlySections application={application}>
          {overdue && (
            <Card className="mt-4 border-amber-400/60">
              <CardHeader>
                <CardTitle className="text-base">Past its expected return time</CardTitle>
                <CardDescription>
                  The trip this request was for has already passed, so it can no
                  longer be approved. The request is closed automatically and the
                  applicant is notified.
                </CardDescription>
              </CardHeader>
            </Card>
          )}

          {decisionByViewer && reachableStep && (
            <Card className="mt-4">
              <CardHeader>
                <CardTitle className="text-base">
                  Decision (step {reachableStep.step_order})
                </CardTitle>
                <CardDescription>
                  {isRelaxation
                    ? "Approving ends the request. A coordinator who cannot accept the document can forward it to the HOD instead."
                    : reachableStep.approver_role === "hod"
                      ? "Approving the final step issues the gate pass automatically."
                      : "Approving passes this step to the next reviewer."}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <DecisionPanel
                  applicationId={application.id}
                  canEscalate={canEscalate}
                />
              </CardContent>
            </Card>
          )}
        </ApplicationReadOnlySections>
      </main>

      <AppFooter />
    </div>
  );
}
