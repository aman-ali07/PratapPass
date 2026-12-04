import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { assertSeedData, psql, psqlFile } from "./helpers";

const FIXTURE = fileURLToPath(new URL("./fixtures/eligibility.sql", import.meta.url));

describe("gate-pass eligibility (0032)", () => {
  beforeAll(() => {
    assertSeedData();
  });

  it("allows day scholars and teaching staff, refuses hostellers and other roles", () => {
    const before = psql("select count(*) from public.gate_pass_applications");
    expect(() => psqlFile(FIXTURE)).not.toThrow();
    // Every fixture write rolls back with its transaction.
    expect(psql("select count(*) from public.gate_pass_applications")).toBe(before);
  });
});
