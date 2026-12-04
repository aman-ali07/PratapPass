import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { assertSeedData, psql, psqlFile } from "./helpers";

const FIXTURE = fileURLToPath(new URL("./fixtures/account-lifecycle.sql", import.meta.url));

describe("account lifecycle", () => {
  beforeAll(() => {
    assertSeedData();
  });

  it("deletes a history-free account and refuses a history-bearing one by name", () => {
    const before = psql("select count(*) from public.profiles");
    expect(() => psqlFile(FIXTURE)).not.toThrow();
    // Every write happened inside the fixture's transaction.
    expect(psql("select count(*) from public.profiles")).toBe(before);
  });
});
