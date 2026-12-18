import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { assertSeedData, psql, psqlFile } from "./helpers";

const FIXTURE = fileURLToPath(new URL("./fixtures/expiry-and-override.sql", import.meta.url));

describe("overdue requests expire and an admin can override a stuck chain (0054 / 0055)", () => {
  beforeAll(() => {
    assertSeedData();
  });

  it("refuses any approval of an overdue request, expires it by sweep, and lets only an admin end a stuck chain with an audited override", () => {
    const before = psql("select count(*) from public.gate_pass_applications");
    expect(() => psqlFile(FIXTURE)).not.toThrow();
    // The fixture writes only inside its transaction; a leaked write would change this.
    expect(psql("select count(*) from public.gate_pass_applications")).toBe(before);
  });
});
