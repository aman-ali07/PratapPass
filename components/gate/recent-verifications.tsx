import { formatInstant } from "@/lib/format";

/**
 * UX S-13: gate work is a queue. A short list of what this guard just scanned
 * lets them catch a mis-scan immediately (wrong student, wrong pass) and turns
 * "did that record?" into a look instead of a re-scan.
 *
 * Rows come from `fn_gate_recent_verifications`, which only ever returns the
 * caller's own log entries — the admin-only verification log stays admin-only.
 * The list never shows the applicant, reason or documents.
 */
export type RecentVerification = {
  pass_code: string | null;
  event: "exit" | "return" | "rejection";
  result:
    | "valid"
    | "expired"
    | "revoked"
    | "already_exited"
    | "already_returned"
    | "staff_rejected"
    | "not_yet_valid"
    | "invalid_token";
  occurred_at: string;
};

const EVENT_LABELS: Record<RecentVerification["event"], string> = {
  exit: "Exit",
  return: "Return",
  rejection: "Rejection",
};

const RESULT_LABELS: Record<RecentVerification["result"], string> = {
  valid: "Accepted",
  expired: "Expired",
  revoked: "Revoked",
  already_exited: "Already exited",
  already_returned: "Returned",
  staff_rejected: "Rejected",
  not_yet_valid: "Too early",
  invalid_token: "No pass found",
};

export function RecentVerifications({ rows }: { rows: RecentVerification[] }) {
  if (rows.length === 0) return null;

  return (
    <section aria-labelledby="recent-verifications-heading" className="mt-6">
      <h2 id="recent-verifications-heading" className="text-sm font-semibold">
        Your last scans
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Only your own scans on this account are listed.
      </p>
      <ol className="mt-2 divide-y rounded-md border">
        {rows.map((row, index) => (
          <li
            key={`${row.occurred_at}-${index}`}
            className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm"
          >
            <span className="font-mono font-medium">{row.pass_code ?? "—"}</span>
            <span className="text-muted-foreground">
              {EVENT_LABELS[row.event]} · {RESULT_LABELS[row.result]}
            </span>
            <span className="w-full text-xs text-muted-foreground sm:w-auto">
              {formatInstant(row.occurred_at)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
