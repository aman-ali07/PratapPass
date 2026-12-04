import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const MIGRATIONS_DIR = fileURLToPath(new URL("../supabase/migrations/", import.meta.url));

/**
 * Migration numbering is shared by every workstream that touches this repo, and
 * two agents picking the same number is the one collision git cannot merge
 * meaningfully: both files apply, the schema diverges per environment, and
 * `supabase_migrations.schema_migrations` records whichever ran first.
 *
 * Duplicate prefixes are therefore a hard failure. Gaps are *not* asserted:
 * the next number can be held by an unmerged branch (the Supabase CLI sorts by
 * version, so a gap is harmless), and requiring contiguity would make this test
 * fail on any checkout that has not merged the adjacent migration yet. The
 * reservation convention (take the highest number + 1, renumber before merging
 * if someone else took it) lives in `DATABASE.md` §7.1.
 *
 * This test reads the directory only — it needs no database.
 */
describe("migration numbering", () => {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  it("names every migration NNNN_snake_case.sql", () => {
    const malformed = files.filter((name) => !/^\d{4}_[a-z0-9_]+\.sql$/.test(name));
    expect(malformed).toEqual([]);
  });

  it("gives every migration a unique prefix and starts at 0001", () => {
    expect(files.length).toBeGreaterThan(0);
    const prefixes = files.map((name) => Number.parseInt(name.slice(0, 4), 10));
    const duplicates = prefixes.filter((prefix, index) => prefixes.indexOf(prefix) !== index);
    expect(duplicates).toEqual([]);
    expect(prefixes[0]).toBe(1);
  });

  it("keeps every migration non-empty", () => {
    const empty = files.filter(
      (name) => readFileSync(MIGRATIONS_DIR + name, "utf8").trim().length === 0,
    );
    expect(empty).toEqual([]);
  });
});
