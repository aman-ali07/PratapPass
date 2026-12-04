import { describe, expect, it } from "vitest";

import { psql, psqlJson } from "./helpers";

/**
 * Structural least-privilege invariants behind migration 0029.
 *
 * `tests/rls.test.ts` proves behaviour through simulated sessions; this file
 * guards the grant layer those sessions run on. It exists because RLS does not
 * govern TRUNCATE, and Supabase's bootstrap default ACL grants ALL on every new
 * public table — a regression that no RLS test can catch.
 */

const CLIENT_ROLES_SQL = "('anon'), ('authenticated')";

describe("least-privilege schema invariants", () => {
  it("enables RLS on every public table", () => {
    const withoutRls = psqlJson<string[]>(`
      select coalesce(jsonb_agg(c.relname order by c.relname), '[]'::jsonb)
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
    `);
    expect(withoutRls).toEqual([]);
  });

  it("grants client roles no TRUNCATE, REFERENCES or TRIGGER", () => {
    const violations = psqlJson<string[]>(`
      select coalesce(
        jsonb_agg(distinct c.relname || ':' || r.role || ':' || p.priv order by c.relname || ':' || r.role || ':' || p.priv),
        '[]'::jsonb
      )
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      cross join (values ${CLIENT_ROLES_SQL}) r(role)
      cross join (values ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
      where n.nspname = 'public' and c.relkind = 'r'
        and has_table_privilege(r.role::name, c.oid, p.priv::text);
    `);
    expect(violations).toEqual([]);
  });

  it("grants client roles no table-level INSERT, UPDATE or DELETE", () => {
    const violations = psqlJson<string[]>(`
      select coalesce(
        jsonb_agg(distinct c.relname || ':' || r.role || ':' || p.priv order by c.relname || ':' || r.role || ':' || p.priv),
        '[]'::jsonb
      )
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      cross join (values ${CLIENT_ROLES_SQL}) r(role)
      cross join (values ('INSERT'), ('UPDATE'), ('DELETE')) p(priv)
      where n.nspname = 'public' and c.relkind = 'r'
        and has_table_privilege(r.role::name, c.oid, p.priv::text);
    `);
    expect(violations).toEqual([]);
  });

  it("exposes exactly the two intended column-level write surfaces", () => {
    const grants = psqlJson<string[]>(`
      select coalesce(
        jsonb_agg(
          grantee || ':' || table_name || ':' || privilege_type || ':' || column_name
          order by grantee || ':' || table_name || ':' || privilege_type || ':' || column_name
        ),
        '[]'::jsonb
      )
      from information_schema.column_privileges
      where table_schema = 'public'
        and grantee in ('anon', 'authenticated')
        and privilege_type in ('INSERT', 'UPDATE', 'DELETE');
    `);
    expect(grants).toEqual([
      "authenticated:notifications:UPDATE:read_at",
      "authenticated:profiles:UPDATE:full_name",
      "authenticated:profiles:UPDATE:phone",
    ]);
  });

  it("keeps storage and private data server-only", () => {
    expect(
      psqlJson<string[]>(`
        select coalesce(jsonb_agg(c.relname order by c.relname), '[]'::jsonb)
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'storage' and c.relname in ('objects', 'buckets')
          and not c.relrowsecurity;
      `),
      "storage tables must keep RLS enabled",
    ).toEqual([]);

    expect(
      psql(`
        select count(*)::int
        from pg_policies
        where schemaname = 'storage' and tablename = 'objects'
          and ('anon' = any(roles) or 'authenticated' = any(roles));
      `),
      "storage.objects must stay service-role only (no client policies)",
    ).toBe("0");

    expect(
      psql(`
        select has_schema_privilege('anon', 'private', 'USAGE')
            or has_schema_privilege('authenticated', 'private', 'USAGE')
            or has_table_privilege('anon', 'private.app_secrets', 'SELECT')
            or has_table_privilege('authenticated', 'private.app_secrets', 'SELECT');
      `),
      "client roles must not reach the private schema or app_secrets",
    ).toBe("f");
  });
});
