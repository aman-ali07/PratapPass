import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { assertSeedData, psql, psqlFile } from "./helpers";

const FIXTURE = fileURLToPath(new URL("./fixtures/faculty_registration.sql", import.meta.url));

describe("faculty self-registration (0057)", () => {
  beforeAll(() => {
    assertSeedData();
  });

  it("grants the applicant role on signup and withholds decision authority until an admin verifies", () => {
    const before = psql("select count(*) from public.profiles");
    expect(() => psqlFile(FIXTURE)).not.toThrow();
    // The fixture writes only inside its transaction; a leaked write would change this.
    expect(psql("select count(*) from public.profiles")).toBe(before);
  });
});
