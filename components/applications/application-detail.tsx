import type { ReactNode } from "react";

import { DocumentPreview } from "@/components/approver/document-preview";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  ACTION_LABELS,
  PriorityBadge,
  REASON_LABELS,
  STEP_ROLE_LABELS,
  StatusBadge,
  StepBadge,
  type AppStatus,
  type GateReason,
  type StepStatus,
} from "@/components/student/status-badge";
import { isPriorityReason } from "@/lib/application/queue-order";
import { formatBytes, formatInstant } from "@/lib/format";

const CONTENT_TYPE_LABELS: Record<string, string> = {
  "application/pdf": "PDF document",
  "image/jpeg": "JPEG image",
  "image/png": "PNG image",
};

export type ApplicationDetailDocument = {
  id: string;
  label: string;
  content_type: string;
  byte_size: number;
  uploaded_at: string;
};

export type ApplicationDetailStep = {
  step_order: number;
  approver_role: string;
  status: StepStatus;
  decided_at: string | null;
};

export type ApplicationDetailAction = {
  id: string;
  action: string;
  remarks: string | null;
  created_at: string;
  actor: { full_name: string } | null;
};

export type ApplicationDetailData = {
  id: string;
  reason: GateReason;
  /** 0056: gate pass or attendance relaxation — the two request kinds. */
  request_type: "gate_pass" | "attendance_relaxation";
  status: AppStatus;
  departure_at: string;
  expected_return_at: string;
  explanation: string;
  additional_info: string | null;
  submitted_at: string;
  student: { full_name: string; roll_number: string | null } | null;
  medical_documents: ApplicationDetailDocument[] | null;
  approval_steps: ApplicationDetailStep[] | null;
  approval_actions: ApplicationDetailAction[] | null;
};

/**
 * The read-only body of an application, shared by the reviewer and admin
 * detail pages (two real call sites — the same facts must not drift apart).
 * Everything a viewer may *do* is passed as `children`, because the two roles
 * reach a decision through different database functions.
 */
export function ApplicationReadOnlySections({
  application,
  children,
}: {
  application: ApplicationDetailData;
  children?: ReactNode;
}) {
  const steps = [...(application.approval_steps ?? [])].sort(
    (a, b) => a.step_order - b.step_order,
  );
  const actions = [...(application.approval_actions ?? [])].sort(
    (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
  );
  // A relaxation explains classes already missed; it never becomes a pass, so
  // the "gate pass" wording and the departure/return labels would be wrong.
  const isRelaxation = application.request_type === "attendance_relaxation";

  return (
    <>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">
          {isRelaxation
            ? "Attendance relaxation"
            : `${REASON_LABELS[application.reason]} gate pass`}
        </h1>
        <StatusBadge status={application.status} />
        {isPriorityReason(application.reason) && <PriorityBadge />}
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        {application.student?.full_name ?? "Unknown applicant"} ·{" "}
        {application.student?.roll_number ?? "—"} · submitted{" "}
        {formatInstant(application.submitted_at)}
      </p>
      {isRelaxation ? (
        <p className="mt-2 text-sm text-muted-foreground">
          This request relaxes attendance for a past absence. It does not issue a
          gate pass or a QR code.
        </p>
      ) : (
        isPriorityReason(application.reason) && (
          <p className="mt-2 text-sm text-destructive">
            Expedited chain — this request skipped the faculty step and is waiting on the HOD.
          </p>
        )
      )}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">Request details</CardTitle>
          <CardDescription>The applicant&apos;s own statement of purpose.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2 sm:grid-cols-2">
          <p>
            <span className="text-sm text-muted-foreground">
              {isRelaxation ? "Absent from: " : "Departure: "}
            </span>
            <span className="font-medium">{formatInstant(application.departure_at)}</span>
          </p>
          <p>
            <span className="text-sm text-muted-foreground">
              {isRelaxation ? "Absent until: " : "Expected return: "}
            </span>
            <span className="font-medium">{formatInstant(application.expected_return_at)}</span>
          </p>
          <p className="sm:col-span-2">
            <span className="text-sm text-muted-foreground">Explanation: </span>
            <span className="font-medium">{application.explanation}</span>
          </p>
          {application.additional_info && (
            <p className="sm:col-span-2">
              <span className="text-sm text-muted-foreground">Applicant&apos;s answer: </span>
              <span className="font-medium">{application.additional_info}</span>
            </p>
          )}
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader>
          <CardTitle className="text-base">Uploaded documents</CardTitle>
          <CardDescription>
            Opened through audited, ≤5-minute signed links — every preview is
            logged with your identity.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {(application.medical_documents ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No documents attached.</p>
          ) : (
            <ol className="divide-y">
              {(application.medical_documents ?? []).map((doc) => (
                <li
                  key={doc.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0"
                >
                  <span className="grid">
                    <span className="text-sm font-medium">{doc.label}</span>
                    <span className="text-xs text-muted-foreground">
                      {CONTENT_TYPE_LABELS[doc.content_type] ?? doc.content_type} ·{" "}
                      {formatBytes(doc.byte_size)} · {formatInstant(doc.uploaded_at)}
                    </span>
                  </span>
                  <DocumentPreview documentId={doc.id} label={doc.label} />
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>

      {children}

      <Card className="mt-4">
        <CardHeader>
          <CardTitle className="text-base">Approval chain</CardTitle>
          <CardDescription>Where this request currently stands.</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="divide-y">
            {steps.map((step) => (
              <li
                key={step.step_order}
                className="flex flex-wrap items-center gap-2 py-2.5 first:pt-0"
              >
                <span className="text-sm text-muted-foreground">Step {step.step_order}</span>
                <span className="font-medium">
                  {STEP_ROLE_LABELS[step.approver_role] ?? step.approver_role}
                </span>
                <span className="ml-auto flex items-center gap-2">
                  {step.decided_at && (
                    <span className="text-xs text-muted-foreground">
                      {formatInstant(step.decided_at)}
                    </span>
                  )}
                  <StepBadge status={step.status} />
                </span>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader>
          <CardTitle className="text-base">Activity &amp; remarks</CardTitle>
          <CardDescription>Immutable history of everything so far.</CardDescription>
        </CardHeader>
        <CardContent>
          {actions.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No reviewer activity on this application yet.
            </p>
          ) : (
            <ol className="divide-y">
              {actions.map((entry) => (
                <li key={entry.id} className="py-2.5 first:pt-0">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="font-medium">{entry.actor?.full_name ?? "Reviewer"}</span>
                    <span>{ACTION_LABELS[entry.action] ?? entry.action}</span>
                  </p>
                  {entry.remarks && (
                    <p className="text-sm text-muted-foreground">“{entry.remarks}”</p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {formatInstant(entry.created_at)}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>
    </>
  );
}
