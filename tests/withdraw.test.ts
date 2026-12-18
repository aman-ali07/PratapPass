import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { assertSeedData, psql, psqlFile } from "./helpers";

const FIXTURE = fileURLToPath(new URL("./fixtures/withdraw-feedback.sql", import.meta.url));

describe("withdrawal and clarity feedback (UX S-08 / S-17c)", () => {
  beforeAll(() => {
    assertSeedData();
  });

  it("lets only the owner withdraw an in-flight request, records it everywhere, and keeps feedback to one revisable row", () => {
    const before = psql("select count(*) from public.gate_pass_applications");
    expect(() => psqlFile(FIXTURE)).not.toThrow();
    // The fixture writes only inside its transaction; a leaked write would change this.
    expect(psql("select count(*) from public.gate_pass_applications")).toBe(before);
  });
});
