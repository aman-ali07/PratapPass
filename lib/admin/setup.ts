import {
  GATE_REASON_OPTIONS,
  gateReasonLabel,
  type AdminRuleRecord,
} from "@/lib/admin/rules";
import type { GateReason } from "@/lib/validation/admin";

/**
 * UX S-14: the bootstrap order (departments → rules → staff → wardens) lives in
 * the product, derived from live rows, so a fresh install cannot silently ship a
 * configuration that locks every student out. Pure so each state — including a
 * missing global default — is unit-tested rather than described in prose.
 */
export type SetupCounts = {
  departments: number;
  activeFaculty: number;
  activeHods: number;
  activeSecurity: number;
  activeWardens: number;
};

export type SetupItem = {
  id: "departments" | "rules" | "staff" | "wardens";
  title: string;
  detail: string;
  href: string;
  action: string;
  /** Whether this part of the setup is in place. */
  done: boolean;
  /** A missing, required step: students cannot use the system until it is fixed. */
  blocked: boolean;
};

const REQUIRED_REASONS: GateReason[] = GATE_REASON_OPTIONS.map((option) => option.value);

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function buildSetupChecklist(
  counts: SetupCounts,
  rules: readonly Pick<AdminRuleRecord, "department_id" | "reason">[],
): SetupItem[] {
  const globalReasons = new Set(
    rules.filter((rule) => rule.department_id === null).map((rule) => rule.reason),
  );
  const missingReasons = REQUIRED_REASONS.filter((reason) => !globalReasons.has(reason));
  const overrides = rules.filter((rule) => rule.department_id !== null).length;

  const missingStaff = [
    counts.activeFaculty === 0 ? "a faculty member (first approval step)" : null,
    counts.activeHods === 0 ? "an HOD (every request ends with HOD approval)" : null,
    counts.activeSecurity === 0 ? "a security account (gate verification)" : null,
  ].filter((part): part is string => part !== null);

  return [
    {
      id: "departments",
      title: "Departments",
      detail:
        counts.departments === 0
          ? "None yet. Students, approvers, and rules are all grouped by department."
          : `${plural(counts.departments, "department", "departments")} set up.`,
      href: "/admin/departments",
      action: "Manage departments",
      done: counts.departments > 0,
      blocked: counts.departments === 0,
    },
    {
      id: "rules",
      title: "Approval rules",
      detail:
        missingReasons.length === 0
          ? `Global defaults cover every request type${
              overrides > 0 ? `; ${plural(overrides, "department override", "department overrides")} in use` : ""
            }.`
          : `No global default for ${missingReasons
              .map((reason) => gateReasonLabel(reason))
              .join(", ")} — students in a department without an override cannot submit those requests.`,
      href: "/admin/rules",
      action: "Review rules",
      done: missingReasons.length === 0,
      blocked: missingReasons.length > 0,
    },
    {
      id: "staff",
      title: "Staff who approve and verify",
      detail:
        missingStaff.length === 0
          ? `${plural(counts.activeFaculty, "faculty member", "faculty members")} · ${plural(
              counts.activeHods,
              "HOD",
              "HODs",
            )} · ${plural(counts.activeSecurity, "security account", "security accounts")}.`
          : `Add ${missingStaff.join(", ")}.`,
      href: "/admin/users",
      action: "Manage staff",
      done: missingStaff.length === 0,
      blocked: missingStaff.length > 0,
    },
    {
      id: "wardens",
      title: "Wardens",
      detail:
        counts.activeWardens === 0
          ? "None yet — only needed if hostellers use PratapPass."
          : `${plural(counts.activeWardens, "active warden", "active wardens")}.`,
      href: "/admin/users?role=warden",
      action: "Manage wardens",
      done: counts.activeWardens > 0,
      // Hostellers are optional in the student mix, so this never blocks launch.
      blocked: false,
    },
  ];
}
