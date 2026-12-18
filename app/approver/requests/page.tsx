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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadError } from "@/components/ui/load-error";
import { AppFooter } from "@/components/layout/app-footer";
import { AppHeader } from "@/components/layout/app-header";
import {
  PriorityBadge,
  REASON_LABELS,
  STEP_ROLE_LABELS,
  StatusBadge,
  type AppStatus,
  type GateReason,
} from "@/components/student/status-badge";
import { isPriorityReason, orderReviewQueue } from "@/lib/application/queue-order";
import { landingPathForRole } from "@/lib/auth/landing";
import { canDecideStep, isReviewerRole } from "@/lib/auth/roles";
import { formatDateKey, formatInstant } from "@/lib/format";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { signOutAction } from "@/app/student/actions";

export const metadata: Metadata = { title: "Review queue — PratapPass" };

/**
 * One screen, one query. The queue is read whole and filtered in memory because
 * the reachable-step rule (min pending step per application, then role) cannot
 * be expressed as a Supabase filter — and because a filtered-out row still has
 * to be counted for "showing X of Y".
 */
const MAX_VISIBLE = 50;

type QueueItem = {
  applicationId: string;
  status: AppStatus;
  reason: GateReason;
  reasonLabel: string;
  /** 0056: a relaxation is decided on attendance, never on a gate pass. */
  requestType: "gate_pass" | "attendance_relaxation";
  priority: boolean;
  studentName: string;
  rollNumber: string | null;
  submittedAt: string;
  stepOrder: number;
  approverRole: string;
};

const REASON_FILTERS = ["medical", "emergency", "personal", "other"] as const;

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

/** Accept only a real `YYYY-MM-DD`; anything else silently means "no filter". */
function dateFilter(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(parsed) ? "" : value;
}

export default async function ApproverQueuePage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string | string[];
    reason?: string | string[];
    since?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const query = first(params.q);
  const reasonParam = first(params.reason);
  const reason = (REASON_FILTERS as readonly string[]).includes(reasonParam)
    ? (reasonParam as GateReason)
    : null;
  const since = dateFilter(first(params.since));
  const filtered = Boolean(query || reason || since);

  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login?next=%2Fapprover%2Frequests");
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, is_verified, full_name, department:departments(id, name)")
    .eq("id", user.id)
    .maybeSingle();
  // Reviewer-only surface (ARCHITECTURE §3): every other role returns to its
  // own entry point (KI-017). A warden reviews hosteller requests (0042).
  // 0057: an unverified faculty claim has no queue — RLS returns nothing for
  // it, so an empty board would read as a broken page. Send it back to the
  // applicant surface it still owns.
  if (!isReviewerRole(profile?.role) || profile?.is_verified === false) {
    redirect(landingPathForRole(profile?.role, profile?.is_verified));
  }

  // Pending steps the viewer may act on (steps RLS: assigned to me, or
  // unassigned in my department). Embedded applications are RLS-scoped too, so
  // an explicit assignment in a foreign department arrives WITHOUT an
  // application embed and is dropped — the route-level authorization still
  // runs on every detail read.
  const { data: pendingSteps, error } = await supabase
    .from("approval_steps")
    .select(
      "step_order, approver_role, application:gate_pass_applications(id, reason, request_type, status, submitted_at, expected_return_at, student:profiles!gate_pass_applications_student_id_fkey(full_name, roll_number))",
    )
    .eq("status", "pending");

  if (error) {
    console.error("approver queue fetch failed:", error.message, error.code);
  }

  // Reachable step = min pending step per application: the chain decides the
  // order, not the viewer. Meanwhile `additional_info_required` apps correctly
  // show NOTHING (their waiting step is `info_requested`) until the student
  // answers and the step resumes `pending`.
  const reachable = new Map<string, QueueItem>();
  for (const step of pendingSteps ?? []) {
    const application = step.application;
    if (!application) continue;
    const isRelaxation = application.request_type === "attendance_relaxation";
    // 0054: a request whose expected return time has passed is already dead —
    // the expiry sweep will close it, and until then it must not sit in a
    // reviewer's queue as something to act on. 0056: a relaxation has no
    // return trip; its window is usually in the past by design.
    if (!isRelaxation && Date.parse(application.expected_return_at) <= Date.now()) continue;
    const key = application.id;
    const existing = reachable.get(key);
    if (!existing || step.step_order < existing.stepOrder) {
      reachable.set(key, {
        applicationId: application.id,
        status: application.status,
        reason: application.reason,
        reasonLabel: REASON_LABELS[application.reason],
        requestType: isRelaxation ? "attendance_relaxation" : "gate_pass",
        priority: isPriorityReason(application.reason),
        studentName: application.student?.full_name ?? "Unknown applicant",
        rollNumber: application.student?.roll_number ?? null,
        submittedAt: application.submitted_at,
        stepOrder: step.step_order,
        approverRole: step.approver_role,
      });
    }
  }
  // A warden step is actionable by the viewer's role OR by an HOD (0042), so
  // the queue must admit both instead of matching the step role exactly.
  // Emergency requests sort first: they are the expedited chain and by
  // definition the ones a reviewer should pick up now.
  const queue = orderReviewQueue(
    [...reachable.values()].filter((item) => canDecideStep(profile.role, item.approverRole)),
  );

  // S-09: a reviewer who is looking for one student should not scan the whole
  // list, and a queue of a hundred rows must not become a wall on a phone.
  const needle = query.toLowerCase();
  const matched = queue.filter((item) => {
    if (reason && item.reason !== reason) return false;
    if (since && formatDateKey(item.submittedAt) < since) return false;
    if (!needle) return true;
    return (
      item.studentName.toLowerCase().includes(needle) ||
      (item.rollNumber ?? "").toLowerCase().includes(needle) ||
      item.reasonLabel.toLowerCase().includes(needle)
    );
  });
  const visible = matched.slice(0, MAX_VISIBLE);

  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader
        right={
          <div className="flex items-center gap-2">
            {profile.role !== "warden" && (
              <Button render={<Link href="/student/apply" />} variant="secondary" size="sm">
                Request a gate pass
              </Button>
            )}
            <Button render={<Link href="/approver/history" />} variant="secondary" size="sm">
              History
            </Button>
            <form action={signOutAction}>
              <Button type="submit" variant="secondary" size="sm">
                Sign out
              </Button>
            </form>
          </div>
        }
      />

      <main id="main-content" className="mx-auto w-full max-w-4xl flex-1 px-4 py-10">
        <h1 className="text-2xl font-semibold">Review queue</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {profile.department?.name ? `${profile.department.name} — ` : ""}
          applications where the chain has reached your review step. Emergency requests are
          pinned to the top.
        </p>

        <Card className="mt-6">
          <CardHeader>
            <CardTitle className="text-base">
              Pending decisions
              {queue.length > 0 && (
                <span className="ml-2 font-normal text-muted-foreground">
                  {filtered ? `${matched.length} of ${queue.length}` : `${queue.length}`}
                </span>
              )}
            </CardTitle>
            <CardDescription>
              Open an application to see the full context and uploaded medical documents.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {error ? (
              <LoadError title="The queue could not be loaded." />
            ) : queue.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nothing waiting on you right now.
              </p>
            ) : (
              <>
                {/* A plain GET form: the filters belong in the URL so a reviewer
                    can bookmark or share a view, and so the phone layout needs
                    no client JavaScript at all. */}
                <form
                  method="get"
                  role="search"
                  aria-label="Filter the review queue"
                  className="mb-4 grid gap-3 rounded-md border bg-muted/30 p-3 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto] sm:items-end"
                >
                  <div className="grid gap-1.5">
                    <Label htmlFor="queue-q" className="text-xs">
                      Student
                    </Label>
                    <Input
                      id="queue-q"
                      name="q"
                      type="search"
                      defaultValue={query}
                      placeholder="Name or roll number"
                      autoComplete="off"
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="queue-reason" className="text-xs">
                      Reason
                    </Label>
                    <select
                      id="queue-reason"
                      name="reason"
                      defaultValue={reason ?? ""}
                      className="h-8 max-sm:min-h-11 w-full rounded-lg border border-input bg-transparent px-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/70 md:text-sm dark:bg-input/30"
                    >
                      <option value="">Any reason</option>
                      {REASON_FILTERS.map((value) => (
                        <option key={value} value={value}>
                          {REASON_LABELS[value]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="queue-since" className="text-xs">
                      Submitted on or after
                    </Label>
                    <Input id="queue-since" name="since" type="date" defaultValue={since} />
                  </div>
                  <div className="flex gap-2">
                    <Button type="submit" size="sm" className="min-h-11 sm:min-h-8">
                      Apply
                    </Button>
                    {filtered && (
                      <Button
                        render={<Link href="/approver/requests" />}
                        variant="ghost"
                        size="sm"
                        className="min-h-11 sm:min-h-8"
                      >
                        Clear
                      </Button>
                    )}
                  </div>
                </form>

                {matched.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No requests match these filters.{" "}
                    <Link href="/approver/requests" className="underline underline-offset-4">
                      Clear the filters
                    </Link>
                    .
                  </p>
                ) : (
                  <>
                    <ol className="divide-y">
                      {visible.map((item) => (
                        <li key={item.applicationId}>
                          <Link
                            href={`/approver/requests/${item.applicationId}`}
                            className="grid min-h-11 gap-1 py-3 first:pt-0 hover:bg-muted/40"
                          >
                            <span className="flex flex-wrap items-center gap-2">
                              <span className="font-medium">
                                {item.requestType === "attendance_relaxation"
                                  ? "Attendance relaxation"
                                  : `${item.reasonLabel} gate pass`}
                              </span>
                              {item.priority && <PriorityBadge />}
                              <StatusBadge status={item.status} />
                            </span>
                            <span className="text-sm">
                              {item.studentName}
                              <span className="text-muted-foreground">
                                {" · "}
                                {item.rollNumber ?? "no roll number"}
                              </span>
                            </span>
                            <span className="text-xs text-muted-foreground">
                              Step {item.stepOrder} ·{" "}
                              {STEP_ROLE_LABELS[item.approverRole] ?? item.approverRole} ·
                              submitted {formatInstant(item.submittedAt)}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ol>
                    <p className="mt-3 text-xs text-muted-foreground">
                      {matched.length > visible.length
                        ? `Showing the ${visible.length} most recent of ${matched.length} matches — narrow the list with the filters.`
                        : `Showing ${matched.length} of ${queue.length} request${
                            queue.length === 1 ? "" : "s"
                          }.`}
                    </p>
                  </>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </main>

      <AppFooter />
    </div>
  );
}
