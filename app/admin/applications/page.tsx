import type { Metadata } from "next";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { LoadError } from "@/components/ui/load-error";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  APP_STATUS_UI,
  REASON_LABELS,
  StatusBadge,
  type AppStatus,
} from "@/components/student/status-badge";
import { requireAdmin } from "@/lib/auth/require-admin";
import { formatInstant } from "@/lib/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Applications — PratapPass" };

/** One screenful of recent requests; the status tabs narrow the same window. */
const MAX_VISIBLE = 100;

const STATUS_VALUES = Object.keys(APP_STATUS_UI) as AppStatus[];

function isStatus(value: string): value is AppStatus {
  return (STATUS_VALUES as string[]).includes(value);
}

export default async function AdminApplicationsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const { supabase } = await requireAdmin("/admin/applications");
  const params = await searchParams;
  const rawStatus = Array.isArray(params.status) ? params.status[0] : params.status;
  const status = rawStatus && isStatus(rawStatus) ? rawStatus : null;

  let query = supabase
    .from("gate_pass_applications")
    .select(
      "id, reason, status, submitted_at, expected_return_at, student:profiles!gate_pass_applications_student_id_fkey(full_name, roll_number), department:departments(name)",
    )
    .order("submitted_at", { ascending: false })
    .limit(MAX_VISIBLE);
  if (status) {
    query = query.eq("status", status);
  }
  const { data: applications, error } = await query;

  if (error) {
    console.error("admin applications fetch failed:", error.message, error.code);
  }

  const rows = applications ?? [];

  return (
    <>
      <header>
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Admin console
        </p>
        <h1 className="mt-1 text-2xl font-semibold">Applications</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Every gate-pass request across departments. Open one to read the full
          record and its medical documents, or to act when the approval chain is
          stuck. Acting directly is recorded as an administrator override.
        </p>
      </header>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">All applications</CardTitle>
          <CardDescription>
            {error
              ? "Applications could not be loaded."
              : `${rows.length} most recent request${rows.length === 1 ? "" : "s"}${
                  status ? ` with status “${APP_STATUS_UI[status].label}”` : ""
                }.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap gap-1 rounded-lg bg-muted/40 p-1">
            <Link
              href="/admin/applications"
              aria-current={status === null ? "page" : undefined}
              className={cn(
                "inline-flex items-center rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground",
                status === null && "bg-background text-foreground shadow-sm ring-1 ring-foreground/10",
              )}
            >
              All
            </Link>
            {STATUS_VALUES.map((value) => (
              <Link
                key={value}
                href={`/admin/applications?status=${value}`}
                aria-current={status === value ? "page" : undefined}
                className={cn(
                  "inline-flex items-center rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground",
                  status === value &&
                    "bg-background text-foreground shadow-sm ring-1 ring-foreground/10",
                )}
              >
                {APP_STATUS_UI[value].label}
              </Link>
            ))}
          </div>

          {error ? (
            <LoadError title="Applications could not be loaded." />
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {status
                ? `No applications have the status “${APP_STATUS_UI[status].label}”.`
                : "No applications have been submitted yet."}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Applicant</TableHead>
                  <TableHead>Department</TableHead>
                  <TableHead>Request</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Submitted</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((application) => (
                  <TableRow key={application.id}>
                    <TableCell data-label="Applicant">
                      <div className="font-medium">
                        {application.student?.full_name ?? "Unknown applicant"}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {application.student?.roll_number ?? "No roll number"}
                      </div>
                    </TableCell>
                    <TableCell data-label="Department">
                      {application.department?.name ?? "—"}
                    </TableCell>
                    <TableCell data-label="Request">
                      {REASON_LABELS[application.reason]}
                      <div className="text-xs text-muted-foreground">
                        return by {formatInstant(application.expected_return_at)}
                      </div>
                    </TableCell>
                    <TableCell data-label="Status">
                      <StatusBadge status={application.status} />
                    </TableCell>
                    <TableCell data-label="Submitted" className="text-muted-foreground">
                      {formatInstant(application.submitted_at)}
                    </TableCell>
                    <TableCell data-label="Actions" className="text-right">
                      <Button
                        render={<Link href={`/admin/applications/${application.id}`} />}
                        variant="outline"
                        size="sm"
                      >
                        Open
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}

          {!error && rows.length === MAX_VISIBLE && (
            <p className="text-xs text-muted-foreground">
              Showing the {MAX_VISIBLE} most recent requests. Use the status tabs
              to narrow the list.
            </p>
          )}
        </CardContent>
      </Card>
    </>
  );
}
