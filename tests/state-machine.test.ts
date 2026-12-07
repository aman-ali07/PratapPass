import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { assertSeedData, psql, psqlFile } from "./helpers";

const FIXTURE = fileURLToPath(new URL("./fixtures/state-machine.sql", import.meta.url));

/**
 * The SQL fixture is the authority: it drives every transition through the
 * SECURITY DEFINER functions under role-switched sessions and asserts both the
 * named errors and the resulting rows. These checks only add the outer
 * guarantee that nothing leaked out of its single rolled-back transaction.
 */
describe("workflow state machine", () => {
  beforeAll(() => {
    assertSeedData();
  });

  it("accepts legal transitions and rejects illegal ones without leaking state", () => {
    const before = psql(
      `select
         (select count(*) from public.gate_pass_applications),
         (select count(*) from public.approval_steps),
         (select count(*) from public.approval_actions),
         (select count(*) from public.gate_passes),
         (select count(*) from public.gate_verification_logs),
         (select count(*) from public.audit_logs)`,
    );

    expect(() => psqlFile(FIXTURE)).not.toThrow();

    expect(
      psql(
        `select
           (select count(*) from public.gate_pass_applications),
           (select count(*) from public.approval_steps),
           (select count(*) from public.approval_actions),
           (select count(*) from public.gate_passes),
           (select count(*) from public.gate_verification_logs),
           (select count(*) from public.audit_logs)`,
      ),
    ).toBe(before);
  });
});
