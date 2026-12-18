import { beforeAll, describe, expect, it } from "vitest";

import {
  IDS,
  assertSeedData,
  psql,
  psqlFailure,
  psqlJson,
  roleSql,
} from "./helpers";

/**
 * Authorization matrix (ROLE_PERMISSION_MATRIX.md).
 *
 * The database is the authority: PostgREST exposes tables only through RLS, and
 * every workflow transition is a SECURITY DEFINER function that re-checks the
 * actor. This suite therefore tests the real boundary by simulating PostgREST
 * sessions (`roleSql`), not by trusting the UI. Each write fixture runs inside a
 * transaction that is rolled back, so the local database is left untouched.
 */

const U = IDS;

/** Random id that belongs to no profile: the "deleted account" identity. */
const UNKNOWN_UID = "00000000-0000-4000-8000-000000000099";
/** Notification owned by studentCse, used for cross-user id tampering. */
const FOREIGN_NOTIFICATION = "00000000-0000-4000-8000-0000000000aa";
const HEX_PROBE = "a".repeat(64);

type ClientRole = "authenticated" | "anon";

function scalar(role: ClientRole, uid: string | null, expression: string, setup = ""): string {
  return psql(roleSql(role, uid, `select ${expression};`, setup));
}

function rowCount(
  role: ClientRole,
  uid: string | null,
  fromWhere: string,
  setup = "",
): number {
  return Number(scalar(role, uid, `count(*) from ${fromWhere}`, setup));
}

const deactivate = (uid: string) =>
  `update public.profiles set is_active = false where id = '${uid}';`;

const ISOLATED_TABLES = [
  "gate_pass_applications",
  "medical_documents",
  "gate_passes",
  "approval_steps",
  "approval_actions",
  "audit_logs",
  "approval_rules",
  "gate_verification_logs",
] as const;

beforeAll(() => {
  assertSeedData();
});

describe("identity resolution", () => {
  it.each([
    ["student", U.studentCse],
    ["faculty", U.facultyCse],
    ["hod", U.hodCse],
    ["security", U.security],
    ["admin", U.admin],
    ["warden", U.warden],
  ])("resolves %s from the session, not from client state", (role, uid) => {
    expect(
      scalar(
        "authenticated",
        uid,
        `coalesce(public.get_user_role(auth.uid())::text, 'NULL') || '|' || coalesce(public.is_admin()::text, 'NULL')`,
      ),
    ).toBe(`${role}|${role === "admin"}`);
  });

  it("treats an expired/empty session as anonymous at the database layer", () => {
    expect(
      scalar("authenticated", null, `coalesce(public.get_user_role(auth.uid())::text, 'NULL')`),
    ).toBe("NULL");
    expect(rowCount("authenticated", null, "public.gate_pass_applications")).toBe(0);
    expect(rowCount("authenticated", null, "public.profiles")).toBe(0);
  });

  it("resolves a deleted account (no profile row) to no role and no rows", () => {
    expect(
      scalar("authenticated", UNKNOWN_UID, `coalesce(public.get_user_role(auth.uid())::text, 'NULL')`),
    ).toBe("NULL");
    expect(rowCount("authenticated", UNKNOWN_UID, "public.gate_pass_applications")).toBe(0);
    expect(rowCount("authenticated", UNKNOWN_UID, "public.medical_documents")).toBe(0);
  });

  it("drops a suspended account's role immediately (not at token expiry)", () => {
    expect(
      scalar(
        "authenticated",
        U.studentCse,
        `coalesce(public.get_user_role(auth.uid())::text, 'NULL')`,
        deactivate(U.studentCse),
      ),
    ).toBe("NULL");
    expect(
      scalar("authenticated", U.admin, `coalesce(public.is_admin()::text, 'NULL')`, deactivate(U.admin)),
    ).toBe("false");
  });
});

describe("unauthenticated caller (anon)", () => {
  it.each([...ISOLATED_TABLES, "profiles", "notifications", "departments"])(
    "reads no rows from %s",
    (table) => {
      expect(rowCount("anon", null, `public.${table}`)).toBe(0);
    },
  );

  it("cannot execute an administrative function", () => {
    expect(psqlFailure(roleSql("anon", null, "select public.fn_admin_list_users();"))).toMatch(
      /permission denied for function fn_admin_list_users/i,
    );
  });

  it("cannot call the applicant workflow", () => {
    expect(
      psqlFailure(
        roleSql(
          "anon",
          null,
          `select public.fn_submit_application('personal'::gate_reason, now() + interval '2 hours', now() + interval '3 hours', 'anon probe', '[]'::jsonb);`,
        ),
      ),
    ).toMatch(/permission denied for function fn_submit_application/i);
  });

  it("may use the public verification function without learning pass detail", () => {
    const raw = scalar("anon", null, `public.fn_gate_verify('${HEX_PROBE}')::text`);
    expect(raw).toContain("invalid_token");
    expect(raw).not.toMatch(/medical|storage_path|diagnosis/i);
  });

  it("may read the health probe only through its dedicated function", () => {
    expect(scalar("anon", null, `public.fn_health()::text`)).toBe('{"ok": true}');
    expect(rowCount("anon", null, "public.audit_logs")).toBe(0);
  });
});

describe("role read matrix (seed fixtures)", () => {
  it("student A reads only their own CSE records", () => {
    expect(rowCount("authenticated", U.studentCse, `public.gate_pass_applications where id = '${U.appCseMedical}'`)).toBe(1);
    expect(rowCount("authenticated", U.studentCse, `public.gate_pass_applications where id = '${U.appEcePersonal}'`)).toBe(0);
    expect(rowCount("authenticated", U.studentCse, `public.profiles where id = '${U.studentEce}'`)).toBe(0);
    expect(rowCount("authenticated", U.studentCse, `public.medical_documents where application_id = '${U.appCseMedical}'`)).toBe(1);
    expect(rowCount("authenticated", U.studentCse, `public.medical_documents where application_id = '${U.appEcePersonal}'`)).toBe(0);
    expect(rowCount("authenticated", U.studentCse, `public.gate_passes where id = '${U.passCseEmergency}'`)).toBe(1);
    // Admin-only read surfaces stay empty for a student.
    expect(rowCount("authenticated", U.studentCse, "public.audit_logs")).toBe(0);
    expect(rowCount("authenticated", U.studentCse, "public.approval_rules")).toBe(0);
    expect(rowCount("authenticated", U.studentCse, "public.gate_verification_logs")).toBe(0);
  });

  it("student B cannot read student A's CSE records", () => {
    expect(rowCount("authenticated", U.studentEce, `public.gate_pass_applications where id = '${U.appCseMedical}'`)).toBe(0);
    expect(rowCount("authenticated", U.studentEce, `public.medical_documents where application_id = '${U.appCseMedical}'`)).toBe(0);
    expect(rowCount("authenticated", U.studentEce, `public.gate_passes where id = '${U.passCseEmergency}'`)).toBe(0);
    expect(rowCount("authenticated", U.studentEce, `public.gate_pass_applications where id = '${U.appEcePersonal}'`)).toBe(1);
  });

  it("faculty reads department scope, never another department or the admin console", () => {
    expect(rowCount("authenticated", U.facultyCse, `public.gate_pass_applications where id = '${U.appCseMedical}'`)).toBe(1);
    expect(rowCount("authenticated", U.facultyCse, `public.gate_pass_applications where id = '${U.appEcePersonal}'`)).toBe(0);
    expect(rowCount("authenticated", U.facultyCse, `public.profiles where id = '${U.studentCse}'`)).toBe(1);
    expect(rowCount("authenticated", U.facultyCse, `public.profiles where id = '${U.studentEce}'`)).toBe(0);
    expect(rowCount("authenticated", U.facultyCse, `public.profiles where id = '${U.admin}'`)).toBe(0);
    expect(rowCount("authenticated", U.facultyCse, `public.medical_documents where application_id = '${U.appEcePersonal}'`)).toBe(0);
    expect(rowCount("authenticated", U.facultyCse, "public.audit_logs")).toBe(0);
    expect(rowCount("authenticated", U.facultyCse, "public.gate_verification_logs")).toBe(0);
  });

  it("HOD reads department scope and its issued passes", () => {
    expect(rowCount("authenticated", U.hodCse, `public.gate_pass_applications where id = '${U.appCseMedical}'`)).toBe(1);
    expect(rowCount("authenticated", U.hodCse, `public.gate_pass_applications where id = '${U.appEcePersonal}'`)).toBe(0);
    expect(rowCount("authenticated", U.hodCse, `public.gate_passes where id = '${U.passCseEmergency}'`)).toBe(1);
    expect(rowCount("authenticated", U.hodCse, `public.profiles where id = '${U.studentEce}'`)).toBe(0);
  });

  it("security reads no case file, document, pass or profile", () => {
    expect(rowCount("authenticated", U.security, "public.gate_pass_applications")).toBe(0);
    expect(rowCount("authenticated", U.security, "public.medical_documents")).toBe(0);
    expect(rowCount("authenticated", U.security, "public.gate_passes")).toBe(0);
    expect(rowCount("authenticated", U.security, `public.profiles where id = '${U.studentCse}'`)).toBe(0);
    // Departments are reference data every signed-in account may render.
    expect(rowCount("authenticated", U.security, "public.departments")).toBeGreaterThan(0);
  });

  it("admin reads every record and the admin-only surfaces", () => {
    expect(rowCount("authenticated", U.admin, `public.gate_pass_applications where id = '${U.appCseMedical}'`)).toBe(1);
    expect(rowCount("authenticated", U.admin, `public.gate_pass_applications where id = '${U.appEcePersonal}'`)).toBe(1);
    expect(rowCount("authenticated", U.admin, `public.profiles where id = '${U.studentEce}'`)).toBe(1);
    expect(rowCount("authenticated", U.admin, `public.medical_documents where application_id = '${U.appCseMedical}'`)).toBe(1);
    expect(rowCount("authenticated", U.admin, "public.medical_documents")).toBeGreaterThan(0);
    expect(rowCount("authenticated", U.admin, "public.audit_logs")).toBeGreaterThan(0);
    expect(rowCount("authenticated", U.admin, "public.approval_rules")).toBeGreaterThan(0);
  });
});

describe("direct write grants (defense in depth)", () => {
  it.each(ISOLATED_TABLES)("authenticated has no table-wide INSERT/UPDATE/DELETE on %s", (table) => {
    for (const privilege of ["INSERT", "UPDATE", "DELETE"] as const) {
      expect(
        psql(`select has_table_privilege('authenticated', 'public.${table}', '${privilege}')`),
      ).toBe("f");
    }
  });

  it("profiles self-update is column-scoped: role and is_active are not writable", () => {
    expect(psql("select has_column_privilege('authenticated', 'public.profiles', 'role', 'UPDATE')")).toBe("f");
    expect(psql("select has_column_privilege('authenticated', 'public.profiles', 'is_active', 'UPDATE')")).toBe("f");
    expect(psql("select has_column_privilege('authenticated', 'public.profiles', 'department_id', 'UPDATE')")).toBe("f");
    expect(psql("select has_column_privilege('authenticated', 'public.profiles', 'full_name', 'UPDATE')")).toBe("t");
    expect(psql("select has_column_privilege('authenticated', 'public.profiles', 'phone', 'UPDATE')")).toBe("t");
  });

  it("a student cannot rewrite their own application status", () => {
    expect(
      psqlFailure(
        roleSql(
          "authenticated",
          U.studentCse,
          `update public.gate_pass_applications set status = 'approved' where id = '${U.appCseMedical}';`,
        ),
      ),
    ).toMatch(/permission denied for table gate_pass_applications/i);
  });

  it("a student cannot mint a gate pass row", () => {
    expect(
      psqlFailure(
        roleSql(
          "authenticated",
          U.studentCse,
          `insert into public.gate_passes (application_id, pass_code, token_hash, valid_from, expires_at)
           values ('${U.appCseMedical}', 'MPGI-FAKE00', '${HEX_PROBE}', now(), now() + interval '1 hour');`,
        ),
      ),
    ).toMatch(/permission denied for table gate_passes/i);
  });

  it("even an admin cannot edit or delete append-only history", () => {
    expect(
      psqlFailure(
        roleSql("authenticated", U.admin, `delete from public.approval_actions where application_id = '${U.appCseEmergency}';`),
      ),
    ).toMatch(/permission denied for table approval_actions/i);
    expect(
      psqlFailure(
        roleSql("authenticated", U.admin, `delete from public.audit_logs where actor_id = '${U.admin}';`),
      ),
    ).toMatch(/permission denied for table audit_logs/i);
  });
});

describe("privilege escalation through RPCs", () => {
  it("a student cannot list, promote, deactivate or revoke users", () => {
    const calls = [
      "select public.fn_admin_list_users();",
      `select public.fn_admin_set_user_active('${U.studentCse}', false);`,
      `select public.fn_admin_update_user('${U.studentCse}', 'Aarav Demo', 'admin'::user_role, null, null, null, null);`,
      `select public.fn_admin_create_user('${UNKNOWN_UID}', 'Mallory', 'admin'::user_role, null, null, null, null);`,
      `select public.fn_admin_revoke_sessions('${U.admin}');`,
      `select public.fn_admin_record_password_reset('${U.admin}');`,
    ];
    for (const call of calls) {
      expect(psqlFailure(roleSql("authenticated", U.studentCse, call))).toMatch(
        /Only administrators may manage/i,
      );
    }
  });

  it("a student cannot run analytics, audit, rule or retention administration", () => {
    const calls = [
      "select public.fn_admin_analytics();",
      `select public.fn_admin_list_audit(null, null, null, null, null, 10, 0);`,
      "select public.fn_admin_list_rules();",
      `select public.fn_admin_delete_rule('${U.deptCse}');`,
      "select public.fn_purge_expired_medical_documents(365, true);",
      `select public.fn_admin_create_department('Fake', 'FAKE');`,
      `select public.fn_admin_delete_department('${U.deptCse}');`,
    ];
    for (const call of calls) {
      expect(psqlFailure(roleSql("authenticated", U.studentCse, call))).toMatch(
        /Only administrators may/i,
      );
    }
  });

  it("a faculty member cannot reach the admin console", () => {
    expect(
      psqlFailure(roleSql("authenticated", U.facultyCse, "select public.fn_admin_list_users();")),
    ).toMatch(/Only administrators may manage users/i);
  });

  it("a security officer cannot decide applications", () => {
    expect(
      psqlFailure(
        roleSql(
          "authenticated",
          U.security,
          `select public.fn_decide_application('${U.appCseMedical}', 'approve', null);`,
        ),
      ),
    ).toMatch(/Only faculty, HOD or warden members may decide applications/i);
  });

  it("students and faculty cannot record gate events", () => {
    for (const uid of [U.studentCse, U.facultyCse]) {
      expect(
        psqlFailure(
          roleSql("authenticated", uid, `select public.fn_gate_record('MPGI-ZZZZZZ', 'exit'::verification_event);`),
        ),
      ).toMatch(/Only security staff may record gate events/i);
    }
  });

  it("security cannot submit an application", () => {
    expect(
      psqlFailure(
        roleSql(
          "authenticated",
          U.security,
          `select public.fn_submit_application('personal'::gate_reason, now() + interval '2 hours', now() + interval '3 hours', 'security probe', '[]'::jsonb);`,
        ),
      ),
    ).toMatch(/Only students and teaching staff may submit applications/i);
  });

  it("the security role is authorized to record gate events", () => {
    // Unknown code yields a normal invalid_token result, not an authorization error.
    expect(
      scalar("authenticated", U.security, `public.fn_gate_record('MPGI-ZZZZZZ', 'exit'::verification_event)::text`),
    ).toContain("invalid_token");
  });

  it("admits a hosteller and routes the request to the warden", () => {
    // Two statements on purpose: a volatile function's inserts are not visible
    // to the rest of its own statement, so the chain is read afterwards.
    const out = psql(
      roleSql(
        "authenticated",
        U.studentHostel,
        `select 1 from public.fn_submit_application(
           'personal'::gate_reason,
           now() + interval '2 hours',
           now() + interval '3 hours',
           'hostel chain probe',
           '[]'::jsonb
         );
         select string_agg(s.approver_role::text, ',' order by s.step_order)
           from public.approval_steps s
          where s.application_id = (
            select id from public.gate_pass_applications
             where student_id = auth.uid()
             order by submitted_at desc limit 1
          );`,
      ),
    );
    expect(out.split("\n").at(-1)).toBe("warden");
  });

  it("keeps the warden inside hosteller work", () => {
    // A warden step is the only thing that puts an application in warden scope;
    // the seeded applications have none, so the fixture creates one.
    const setup = `
      insert into public.gate_pass_applications (
        id, student_id, department_id, reason, departure_at, expected_return_at, explanation
      ) values (
        '00000000-0000-4000-8000-0000000000bb', '${U.studentHostel}', '${U.deptCse}',
        'personal', now() + interval '2 hours', now() + interval '3 hours', 'warden scope probe'
      );
      insert into public.approval_steps (application_id, step_order, approver_role, department_id)
      values ('00000000-0000-4000-8000-0000000000bb', 1, 'warden', '${U.deptCse}');
    `;

    expect(
      scalar(
        "authenticated",
        U.warden,
        `count(*) from public.gate_pass_applications
          where id = '00000000-0000-4000-8000-0000000000bb'`,
        setup,
      ),
    ).toBe("1");
    // …and a day-scholar application stays out of it.
    expect(
      scalar(
        "authenticated",
        U.warden,
        `count(*) from public.gate_pass_applications where id = '${U.appCseMedical}'`,
        setup,
      ),
    ).toBe("0");
  });

  it("the HOD may decide a warden step; faculty may not", () => {
    const setup = `
      insert into public.gate_pass_applications (
        id, student_id, department_id, reason, departure_at, expected_return_at, explanation
      ) values (
        '00000000-0000-4000-8000-0000000000bc', '${U.studentHostel}', '${U.deptCse}',
        'personal', now() + interval '2 hours', now() + interval '3 hours', 'warden decision probe'
      );
      insert into public.approval_steps (application_id, step_order, approver_role, department_id)
      values ('00000000-0000-4000-8000-0000000000bc', 1, 'warden', '${U.deptCse}');
    `;

    expect(
      psqlFailure(
        roleSql(
          "authenticated",
          U.facultyCse,
          `select public.fn_decide_application('00000000-0000-4000-8000-0000000000bc', 'approve');`,
          setup,
        ),
      ),
    ).toMatch(/warden or the HOD/i);

    expect(
      scalar(
        "authenticated",
        U.hodCse,
        `(public.fn_decide_application('00000000-0000-4000-8000-0000000000bc', 'approve')).status::text`,
        setup,
      ),
    ).toBe("approved");
  });
});

describe("record-id and body tampering", () => {
  it("student B cannot answer student A's information request", () => {
    expect(
      psqlFailure(
        roleSql(
          "authenticated",
          U.studentEce,
          `select public.fn_provide_info('${U.appCseMedical}', 'tampered');`,
        ),
      ),
    ).toMatch(/Only the owning applicant may provide information/i);
  });

  it("student B cannot mint the QR token for student A's pass", () => {
    expect(
      psqlFailure(
        roleSql("authenticated", U.studentEce, `select public.fn_pass_qr_token('${U.passCseEmergency}');`),
      ),
    ).toMatch(/You cannot view this pass/i);
  });

  it("notification read receipts are scoped to the caller's own ids", () => {
    const setup = `insert into public.notifications (id, user_id, type, title, body)
      values ('${FOREIGN_NOTIFICATION}', '${U.studentCse}', 'application_submitted', 'probe', 'probe');`;
    expect(
      scalar(
        "authenticated",
        U.studentEce,
        `public.fn_mark_notifications_read(array['${FOREIGN_NOTIFICATION}'::uuid])`,
        setup,
      ),
    ).toBe("0");
    expect(
      scalar(
        "authenticated",
        U.studentCse,
        `public.fn_mark_notifications_read(array['${FOREIGN_NOTIFICATION}'::uuid])`,
        setup,
      ),
    ).toBe("1");
  });

  it("an approver cannot decide another department's application", () => {
    expect(
      psqlFailure(
        roleSql(
          "authenticated",
          U.facultyCse,
          `select public.fn_decide_application('${U.appEcePersonal}', 'approve', null);`,
        ),
      ),
    ).toMatch(/another department/i);
  });

  it("a student cannot decide their own application", () => {
    expect(
      psqlFailure(
        roleSql(
          "authenticated",
          U.studentCse,
          `select public.fn_decide_application('${U.appCseMedical}', 'approve', null);`,
        ),
      ),
    ).toMatch(/Only faculty, HOD or warden members may decide applications/i);
  });

  it("the public verification payload never carries medical or storage detail", () => {
    const payload = psqlJson<Record<string, unknown>>(
      roleSql(
        "anon",
        null,
        `select public.fn_gate_verify('${HEX_PROBE}');`,
      ),
    );
    expect(payload).toEqual({ result: "invalid_token" });
  });
});

describe("suspended account", () => {
  it("loses every data read and the applicant workflow", () => {
    const setup = deactivate(U.studentCse);
    expect(rowCount("authenticated", U.studentCse, "public.gate_pass_applications", setup)).toBe(0);
    expect(rowCount("authenticated", U.studentCse, "public.medical_documents", setup)).toBe(0);
    expect(rowCount("authenticated", U.studentCse, "public.gate_passes", setup)).toBe(0);
    expect(
      psqlFailure(
        roleSql(
          "authenticated",
          U.studentCse,
          `select public.fn_submit_application('personal'::gate_reason, now() + interval '2 hours', now() + interval '3 hours', 'suspended probe', '[]'::jsonb);`,
          setup,
        ),
      ),
    ).toMatch(/deactivated/i);
  });

  it("a suspended approver cannot decide", () => {
    expect(
      psqlFailure(
        roleSql(
          "authenticated",
          U.facultyCse,
          `select public.fn_decide_application('${U.appCseMedical}', 'approve', null);`,
          deactivate(U.facultyCse),
        ),
      ),
    ).toMatch(/Only faculty, HOD or warden members may decide applications/i);
  });

  it("a suspended security officer cannot record gate events", () => {
    expect(
      psqlFailure(
        roleSql(
          "authenticated",
          U.security,
          `select public.fn_gate_record('MPGI-ZZZZZZ', 'exit'::verification_event);`,
          deactivate(U.security),
        ),
      ),
    ).toMatch(/Only security staff may record gate events/i);
  });

  it("a suspended administrator loses the console", () => {
    expect(
      psqlFailure(
        roleSql(
          "authenticated",
          U.admin,
          "select public.fn_admin_list_users();",
          deactivate(U.admin),
        ),
      ),
    ).toMatch(/Only administrators may manage users/i);
  });
});

describe("deleted account", () => {
  it("cannot exercise the applicant workflow", () => {
    expect(
      psqlFailure(
        roleSql(
          "authenticated",
          UNKNOWN_UID,
          `select public.fn_submit_application('personal'::gate_reason, now() + interval '2 hours', now() + interval '3 hours', 'deleted probe', '[]'::jsonb);`,
        ),
      ),
    ).toMatch(/provisioned account/i);
  });

  it("cannot call administrative functions", () => {
    expect(
      psqlFailure(roleSql("authenticated", UNKNOWN_UID, "select public.fn_admin_analytics();")),
    ).toMatch(/Only administrators may view analytics/i);
  });
});
