import { Badge } from "@/components/ui/badge";
import { type Database } from "@/lib/supabase/database.types";

export type AppStatus = Database["public"]["Enums"]["app_status"];
export type StepStatus = Database["public"]["Enums"]["step_status"];
export type GateReason = Database["public"]["Enums"]["gate_reason"];

export const REASON_LABELS: Record<GateReason, string> = {
  medical: "Medical",
  emergency: "Emergency",
  personal: "Personal",
  other: "Other",
};

export const APP_STATUS_UI: Record<
  AppStatus,
  { label: string; variant: "default" | "secondary" | "destructive" | "outline"; className?: string }
> = {
  submitted: { label: "Awaiting review", variant: "outline" },
  under_review: { label: "Under review", variant: "secondary" },
  // Amber signals "action needed by you", not an error state.
  additional_info_required: {
    label: "Information requested",
    variant: "outline",
    className: "border-amber-400/60 text-amber-700 dark:text-amber-400",
  },
  approved: { label: "Approved", variant: "default" },
  rejected: { label: "Rejected", variant: "destructive" },
  withdrawn: { label: "Withdrawn", variant: "outline" },
  // Closed by the clock, not by a person: the return time passed before anyone
  // decided, so it must not read like a reviewer's rejection.
  expired: { label: "Expired", variant: "outline", className: "text-muted-foreground" },
  completed: { label: "Completed", variant: "secondary" },
};

export function StatusBadge({ status }: { status: AppStatus }) {
  const ui = APP_STATUS_UI[status];
  return (
    <Badge variant={ui.variant} className={ui.className}>
      {ui.label}
    </Badge>
  );
}

/**
 * Emergency requests take the expedited chain (straight to the HOD), which only
 * helps if the reviewer notices them. The badge marks the queue row and the
 * detail header; the queue also sorts these first.
 */
export function PriorityBadge() {
  return (
    <Badge
      variant="outline"
      className="border-destructive/40 bg-destructive/10 text-destructive"
      title="Emergency request — expedited to the HOD"
    >
      Urgent
    </Badge>
  );
}

const STEP_STATUS_UI: Record<
  StepStatus,
  { label: string; variant: "default" | "secondary" | "destructive" | "outline"; className?: string }
> = {
  pending: { label: "Waiting for review", variant: "outline" },
  approved: { label: "Approved", variant: "default" },
  rejected: { label: "Rejected", variant: "destructive" },
  // The chain stopped before this step: nobody reviewed it, so it must not read
  // as an approver's decision (KI-019).
  cancelled: {
    label: "Not reviewed",
    variant: "outline",
    className: "text-muted-foreground",
  },
  info_requested: {
    label: "Awaiting your answer",
    variant: "outline",
    className: "border-amber-400/60 text-amber-700 dark:text-amber-400",
  },
};

export function StepBadge({ status }: { status: StepStatus }) {
  const ui = STEP_STATUS_UI[status];
  return (
    <Badge variant={ui.variant} className={ui.className}>
      {ui.label}
    </Badge>
  );
}

export const STEP_ROLE_LABELS: Record<string, string> = {
  faculty: "Faculty review",
  hod: "HOD approval",
  warden: "Warden or HOD approval",
};

export const ACTION_LABELS: Record<string, string> = {
  approve: "Approved",
  reject: "Rejected",
  request_info: "Requested information",
  provide_info: "Student provided information",
  withdraw: "Student withdrew the request",
  admin_override: "Administrator decided directly",
  escalated: "Forwarded to the HOD",
};
