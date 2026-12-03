import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { IDS, assertSeedData, psql, psqlFailure, psqlFile, roleSql } from "./helpers";

const FIXTURE = fileURLToPath(new URL("./fixtures/admin-user-security.sql", import.meta.url));

describe("admin user security and student rules", () => {
  beforeAll(() => {
    assertSeedData();
  });

  it("enforces the last-admin guard, audits status changes, revokes sessions, and scopes rules", () => {
    const activeBefore = psql(
      `select is_active from public.profiles where id = '${IDS.studentCse}'`,
    );
    expect(() => psqlFile(FIXTURE)).not.toThrow();
    // Every write happened in the fixture's transaction: the demo row is intact.
    expect(psql(`select is_active from public.profiles where id = '${IDS.studentCse}'`)).toBe(
      activeBefore,
    );
  });

  it("keeps the rule helpers off the anonymous role", () => {
    const denied = psqlFailure(roleSql("anon", null, "select public.fn_student_rules();"));
    expect(denied).toContain("permission denied");

    const ruleLookupDenied = psqlFailure(
      roleSql("anon", null, "select public.fn_rule_for_reason('medical');"),
    );
    expect(ruleLookupDenied).toContain("permission denied");
  });
});
