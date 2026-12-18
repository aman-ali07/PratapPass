import { describe, expect, it } from "vitest";

import { buildSetupChecklist, type SetupCounts } from "@/lib/admin/setup";

const counts = (overrides: Partial<SetupCounts> = {}): SetupCounts => ({
  departments: 0,
  activeFaculty: 0,
  activeHods: 0,
  activeSecurity: 0,
  activeWardens: 0,
  ...overrides,
});

const rule = (reason: "medical" | "personal" | "emergency" | "other", departmentId: string | null = null) => ({
  department_id: departmentId,
  reason,
});

const ALL_GLOBAL_RULES = [
  rule("medical"),
  rule("personal"),
  rule("emergency"),
  rule("other"),
];

const item = (checklist: ReturnType<typeof buildSetupChecklist>, id: string) => {
  const found = checklist.find((entry) => entry.id === id);
  if (!found) throw new Error(`missing checklist item ${id}`);
  return found;
};

describe("buildSetupChecklist (UX S-14)", () => {
  it("blocks a fresh install on departments, rules and staff", () => {
    const checklist = buildSetupChecklist(counts(), []);

    expect(item(checklist, "departments").blocked).toBe(true);
    expect(item(checklist, "departments").detail).toContain("None yet");
    expect(item(checklist, "rules").blocked).toBe(true);
    // Every request type is named, so the admin knows exactly what to add.
    expect(item(checklist, "rules").detail).toContain("Medical");
    expect(item(checklist, "rules").detail).toContain("Other");
    expect(item(checklist, "staff").blocked).toBe(true);
    expect(item(checklist, "staff").detail).toContain("faculty member");
    expect(item(checklist, "staff").detail).toContain("an HOD");
    expect(item(checklist, "staff").detail).toContain("security account");
  });

  it("never blocks launch on wardens, because hostellers are optional", () => {
    const checklist = buildSetupChecklist(counts({ departments: 1, activeFaculty: 1, activeHods: 1, activeSecurity: 1 }), ALL_GLOBAL_RULES);

    expect(item(checklist, "wardens").done).toBe(false);
    expect(item(checklist, "wardens").blocked).toBe(false);
    expect(checklist.some((entry) => entry.blocked)).toBe(false);
  });

  it("reports a configured install as ready and counts department overrides", () => {
    const checklist = buildSetupChecklist(
      counts({
        departments: 2,
        activeFaculty: 3,
        activeHods: 1,
        activeSecurity: 1,
        activeWardens: 1,
      }),
      [...ALL_GLOBAL_RULES, rule("personal", "00000000-0000-0000-0000-000000000101")],
    );

    expect(checklist.every((entry) => entry.done)).toBe(true);
    expect(checklist.some((entry) => entry.blocked)).toBe(false);
    expect(item(checklist, "departments").detail).toBe("2 departments set up.");
    expect(item(checklist, "rules").detail).toContain("1 department override");
    expect(item(checklist, "staff").detail).toContain("3 faculty members");
    expect(item(checklist, "wardens").detail).toContain("1 active warden");
  });

  it("names the one missing global default rather than a generic failure", () => {
    const checklist = buildSetupChecklist(
      counts({ departments: 1, activeFaculty: 1, activeHods: 1, activeSecurity: 1 }),
      [rule("medical"), rule("personal"), rule("emergency")],
    );

    expect(item(checklist, "rules").blocked).toBe(true);
    expect(item(checklist, "rules").detail).toContain("Other");
    expect(item(checklist, "rules").detail).not.toContain("Medical");
  });

  it("does not count a department override as a global default", () => {
    const dept = "00000000-0000-0000-0000-000000000101";
    const checklist = buildSetupChecklist(
      counts({ departments: 1, activeFaculty: 1, activeHods: 1, activeSecurity: 1 }),
      [rule("medical"), rule("personal"), rule("emergency"), rule("other", dept)],
    );

    expect(item(checklist, "rules").blocked).toBe(true);
    expect(item(checklist, "rules").detail).toContain("Other");
  });

  it("asks only for the staff role that is actually missing", () => {
    const checklist = buildSetupChecklist(
      counts({ departments: 1, activeFaculty: 1, activeHods: 1 }),
      ALL_GLOBAL_RULES,
    );

    expect(item(checklist, "staff").blocked).toBe(true);
    expect(item(checklist, "staff").detail).toBe("Add a security account (gate verification).");
    expect(item(checklist, "staff").detail).not.toContain("faculty");
  });
});
