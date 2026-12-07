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

const REVALIDATION_FIXTURE = fileURLToPath(
  new URL("./fixtures/eligibility_revalidation.sql", import.meta.url),
);

describe("gate-pass eligibility re-validation (0033)", () => {
  beforeAll(() => {
    assertSeedData();
  });

  it("revokes unused passes and closes in-flight applications when residency changes", () => {
    const before = psql("select count(*) from public.gate_pass_applications");
    expect(() => psqlFile(REVALIDATION_FIXTURE)).not.toThrow();
    expect(psql("select count(*) from public.gate_pass_applications")).toBe(before);
  });
});
