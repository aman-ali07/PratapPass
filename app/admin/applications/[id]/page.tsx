import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminOverridePanel } from "@/components/admin/admin-override-panel";
import { ApplicationReadOnlySections } from "@/components/applications/application-detail";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireAdmin } from "@/lib/auth/require-admin";

export const metadata: Metadata = { title: "Application — PratapPass" };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ACTIVE_STATUSES = new Set(["submitted", "under_review", "additional_info_required"]);

export default async function AdminApplicationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // Non-UUID scraping must 404, not reach PostgREST.
  if (!UUID_PATTERN.test(id)) {
    notFound();
  }

  const { supabase } = await requireAdmin(`/admin/applications/${id}`);

  const { data: application, error } = await supabase
    .from("gate_pass_applications")
    .select(
      "id, reason, request_type, status, departure_at, expected_return_at, explanation, additional_info, submitted_at, student:profiles!gate_pass_applications_student_id_fkey(full_name, roll_number), department:departments(name), medical_documents(id, label, content_type, byte_size, uploaded_at), approval_steps(step_order, approver_role, assigned_to, status, decided_at), approval_actions(id, action, remarks, created_at, actor:profiles(full_name))",
    )
    .eq("id", id)
    .maybeSingle();

  if (error) {
    console.error("admin application detail fetch failed:", error.message, error.code);
  }
  if (!application) {
    notFound();
  }

  // 0054: an overdue request can still be rejected, but never approved. The
  // expiry sweep closes it on its own; the panel offers only what will succeed.
  const active = ACTIVE_STATUSES.has(application.status);
  const overdue = active && Date.parse(application.expected_return_at) <= Date.now();

  return (
    <>
      <p className="text-sm text-muted-foreground">
        <Link href="/admin/applications" className="underline-offset-4 hover:underline">
          Applications
        </Link>
      </p>

      <ApplicationReadOnlySections application={application}>
        {overdue && (
          <Card className="mt-4 border-amber-400/60">
            <CardHeader>
              <CardTitle className="text-base">Past its expected return time</CardTitle>
              <CardDescription>
                The trip this request was for has already passed, so it can no
                longer be approved — not even by an administrator. The request is
                closed automatically and the applicant is notified; rejecting it
                remains available.
              </CardDescription>
            </CardHeader>
          </Card>
        )}

        {active && (
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-base">Administrator decision</CardTitle>
              <CardDescription>
                Use this when the normal chain cannot finish — an approver left, a
                step points at nobody, or a department has no HOD. Open steps are
                recorded as not reviewed and the override is audited.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <AdminOverridePanel
                applicationId={application.id}
                allowApprove={!overdue}
              />
            </CardContent>
          </Card>
        )}
      </ApplicationReadOnlySections>
    </>
  );
}
