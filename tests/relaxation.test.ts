import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { assertSeedData, psql, psqlFile } from "./helpers";

const FIXTURE = fileURLToPath(new URL("./fixtures/relaxation.sql", import.meta.url));

describe("attendance-relaxation requests (0056)", () => {
  beforeAll(() => {
    assertSeedData();
  });

  it("routes a student's medical request to the chosen coordinator, escalates to the HOD, and never issues a pass", () => {
    const before = psql("select count(*) from public.gate_pass_applications");
    expect(() => psqlFile(FIXTURE)).not.toThrow();
    // The fixture writes only inside its transaction; a leaked write would change this.
    expect(psql("select count(*) from public.gate_pass_applications")).toBe(before);
  });
});
