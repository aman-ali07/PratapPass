import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { assertSeedData, psql, psqlFailure, psqlFile } from "./helpers";

const FIXTURE = fileURLToPath(new URL("./fixtures/adversarial-input.sql", import.meta.url));

/**
 * §37 adversarial input. The SQL fixture is the authority — it drives the
 * SECURITY DEFINER boundary as an authenticated PostgREST caller and asserts
 * every refusal message and every stored value. These checks add the outer
 * guarantees: nothing escapes its rolled-back transaction, unknown callers get
 * product copy instead of a raw Postgres error, and the hardened guards the
 * fixture relies on are actually present in the deployed function bodies.
 */
describe("adversarial input at the SECURITY DEFINER boundary", () => {
  beforeAll(() => {
    assertSeedData();
  });

  it("refuses every malformed payload without writing a single row", () => {
    const before = psql(
      `select
         (select count(*) from public.gate_pass_applications),
         (select count(*) from public.medical_documents),
         (select count(*) from public.approval_steps),
         (select count(*) from public.approval_actions),
         (select count(*) from public.notifications),
         (select count(*) from public.gate_passes),
         (select count(*) from public.gate_verification_logs),
         (select count(*) from public.audit_logs)`,
    );

    expect(() => psqlFile(FIXTURE)).not.toThrow();

    expect(
      psql(
        `select
           (select count(*) from public.gate_pass_applications),
           (select count(*) from public.medical_documents),
           (select count(*) from public.approval_steps),
           (select count(*) from public.approval_actions),
           (select count(*) from public.notifications),
           (select count(*) from public.gate_passes),
           (select count(*) from public.gate_verification_logs),
           (select count(*) from public.audit_logs)`,
      ),
    ).toBe(before);
  });

  it("answers an unauthenticated caller with product copy, not a raw error", () => {
    const stderr = psqlFailure(
      `begin;
       set local role authenticated;
       select set_config('request.jwt.claims', '', true);
       select public.fn_submit_application(
         'personal', now() + interval '1 hour', now() + interval '2 hours',
         'anonymous probe', '[]'::jsonb);
       rollback;`,
    );

    expect(stderr).toContain("Sign in with a provisioned account to submit applications");
    expect(stderr).not.toMatch(/violates|constraint|duplicate key|permission denied/i);
  });

  it("rejects a malformed document payload before any database constraint sees it", () => {
    const stderr = psqlFailure(
      `begin;
       set local role authenticated;
       select set_config('request.jwt.claims',
         jsonb_build_object('sub', '00000000-0000-0000-0000-000000000001', 'role', 'authenticated')::text,
         true);
       select public.fn_submit_application(
         'personal', now() + interval '1 hour', now() + interval '2 hours',
         'constraint probe',
         '[{"storage_path":"/etc/passwd","content_type":"application/pdf","byte_size":10,"label":"x"}]'::jsonb);
       rollback;`,
    );

    expect(stderr).toContain("Malformed document metadata");
    expect(stderr).not.toMatch(/violates check constraint|invalid input syntax/i);
  });

  it("keeps the hardening guards in the deployed function bodies", () => {
    const definition = psql(
      `select pg_get_functiondef('public.fn_submit_application(gate_reason,timestamptz,timestamptz,text,jsonb,uuid)'::regprocedure)`,
    );
    expect(definition).toContain("Explanation must be 3–2000 characters");
    expect(definition).toContain("Departure time is required");
    expect(definition).toContain("Expected return time is required");
    expect(definition).toContain("This application was already submitted");
    expect(definition).toContain("Malformed document metadata");

    expect(
      psql(
        `select pg_get_functiondef('public.fn_provide_info(uuid,text)'::regprocedure)`,
      ),
    ).toContain("Answer must be 1–2000 characters");

    expect(
      psql(
        `select pg_get_functiondef('public.fn_decide_application(uuid,text,text)'::regprocedure)`,
      ),
    ).toContain("Remarks are required when rejecting, escalating or requesting information");
  });

  it("stores a 2000-character answer, the widest the provide_info contract allows", () => {
    // The remarks CHECK on approval_actions must not be narrower than the
    // function's own 1–2000 answer contract; 0039 widened it from 1000.
    expect(
      psql(
        `select pg_get_constraintdef(oid)
           from pg_constraint
          where conrelid = 'public.approval_actions'::regclass
            and conname = 'approval_actions_remarks_check'`,
      ),
    ).toContain("2000");

    expect(
      psql(
        `select count(*) from information_schema.columns
          where table_schema = 'public' and table_name = 'approval_actions'
            and column_name = 'remarks' and character_maximum_length is null`,
      ),
    ).toBe("1");
  });
});
