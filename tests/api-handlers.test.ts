import "./helpers";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Handler-level contract tests.
 *
 * The handers are imported with their server dependencies mocked (Supabase
 * clients, rate limiter, domain functions). That is the whole point: the
 * assertions below are about the HTTP contract — status codes, envelope shape,
 * headers and which inputs are refused BEFORE any database work — not about
 * SQL. Database behaviour is covered by `tests/rls.test.ts` and the smoke
 * scripts.
 */

const h = vi.hoisted(() => {
  const env = {
    NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
    CRON_SECRET: "test-cron-secret-123456",
    RESEND_API_KEY: "re_test_1234567890" as string | undefined,
    EMAIL_FROM: "no-reply@mpgi.test" as string | undefined,
  };
  const mocks = {
    getUser: vi.fn(),
    serverFrom: vi.fn(),
    serverRpc: vi.fn(),
    adminFrom: vi.fn(),
    adminRpc: vi.fn(),
    storageFrom: vi.fn(),
    rateLimited: vi.fn(),
    verifyGatePass: vi.fn(),
    recordGateEvent: vi.fn(),
    sendEmail: vi.fn(),
    purgeExpiredDocuments: vi.fn(),
  };
  const serverClient = {
    auth: { getUser: () => mocks.getUser() },
    from: (name: string) => mocks.serverFrom(name),
    rpc: (name: string, args: unknown) => mocks.serverRpc(name, args),
  };
  const adminClient = {
    from: (name: string) => mocks.adminFrom(name),
    rpc: (name: string, args: unknown) => mocks.adminRpc(name, args),
    storage: { from: (bucket: string) => mocks.storageFrom(bucket) },
  };
  return { env, mocks, serverClient, adminClient };
});

vi.mock("server-only", () => ({}));

vi.mock("@/lib/env", () => ({ env: h.env }));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => h.serverClient,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => h.adminClient,
}));

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, isRateLimited: h.mocks.rateLimited };
});

vi.mock("@/lib/gate/verify", () => ({ verifyGatePass: h.mocks.verifyGatePass }));

vi.mock("@/lib/gate/record", () => ({ recordGateEvent: h.mocks.recordGateEvent }));

vi.mock("@/lib/email/resend", () => ({ sendEmail: h.mocks.sendEmail }));

vi.mock("@/lib/documents/retention", () => ({
  RETENTION_DAYS: 365,
  purgeExpiredDocuments: h.mocks.purgeExpiredDocuments,
}));

import { POST as gateVerifyPOST } from "@/app/api/gate/verify/route";
import { POST as gateRecordPOST } from "@/app/api/gate/record/route";
import { GET as documentsGET } from "@/app/api/documents/[id]/route";
import { GET as passQrGET } from "@/app/api/passes/[id]/qr/route";
import { GET as healthGET } from "@/app/api/health/route";
import {
  GET as outboxGET,
  POST as outboxPOST,
} from "@/app/api/cron/email-outbox/route";
import { GET as purgeGET } from "@/app/api/cron/purge-documents/route";
import {
  apiErrorSchema,
  cronEmailOutboxResponseSchema,
  cronPurgeDocumentsResponseSchema,
  gateRecordResponseSchema,
  gateVerifyResponseSchema,
  healthResponseSchema,
} from "@/lib/api/contracts";

const { env, mocks } = h;

type Resolved = { data: unknown; error: { message: string; code?: string } | null };
type MockQuery = PromiseLike<Resolved> & {
  select: (...args: unknown[]) => MockQuery;
  eq: (...args: unknown[]) => MockQuery;
  order: (...args: unknown[]) => MockQuery;
  limit: (...args: unknown[]) => MockQuery;
  update: (...args: unknown[]) => MockQuery;
  insert: (...args: unknown[]) => MockQuery;
  delete: (...args: unknown[]) => MockQuery;
  maybeSingle: () => Promise<Resolved>;
};

/**
 * PostgREST-shaped query stub: every builder method returns the same thenable,
 * so both `await ...select().eq()` and `...maybeSingle()` resolve to one result.
 */
function chain(
  result: { data?: unknown; error?: { message: string; code?: string } | null } = {},
): MockQuery {
  const resolved: Resolved = { data: result.data ?? null, error: result.error ?? null };
  const api = {} as MockQuery;
  for (const method of ["select", "eq", "order", "limit", "update", "insert", "delete"] as const) {
    api[method] = () => api;
  }
  api.maybeSingle = async () => resolved;
  api.then = (onFulfilled, onRejected) => Promise.resolve(resolved).then(onFulfilled, onRejected);
  return api;
}

function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function get(path: string, headers: Record<string, string> = {}) {
  return new Request(`http://localhost${path}`, { headers });
}

function idContext(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function errorBody(response: Response) {
  const body = await response.json();
  return apiErrorSchema.parse(body);
}

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

const domainPass = {
  passCode: "MPGI-100F0A",
  holderName: "Aarav Demo",
  department: "Computer Science",
  validFrom: "2026-01-01T00:00:00Z",
  expiresAt: "2026-01-01T08:00:00Z",
  revokedAt: null,
  exitState: "not_exited" as const,
  residency: "hosteller" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  env.RESEND_API_KEY = "re_test_1234567890";
  env.EMAIL_FROM = "no-reply@mpgi.test";

  mocks.rateLimited.mockResolvedValue(false);
  mocks.getUser.mockResolvedValue({ data: { user: { id: UUID_A } } });
  mocks.serverFrom.mockImplementation((name: string) => {
    throw new Error(`unexpected server table ${name}`);
  });
  mocks.adminFrom.mockImplementation((name: string) => {
    throw new Error(`unexpected admin table ${name}`);
  });
  mocks.storageFrom.mockImplementation((bucket: string) => {
    throw new Error(`unexpected storage bucket ${bucket}`);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/gate/verify", () => {
  it("rejects a body that is not JSON", async () => {
    const response = await gateVerifyPOST(postJson("/api/gate/verify", "{not json"));
    expect(response.status).toBe(400);
    expect((await errorBody(response)).error.code).toBe("invalid_json");
  });

  const invalidBodies: Array<[string, unknown]> = [
    ["missing token", {}],
    ["extra field", { token: "MPGI-100F0A", reason: "medical" }],
    ["numeric token", { token: 42 }],
    ["null token", { token: null }],
    ["empty string", { token: "" }],
    ["whitespace only", { token: "   " }],
    ["large payload", { token: "a".repeat(2_000_000) }],
  ];

  it.each(invalidBodies)("refuses %s before touching the database", async (_label, body) => {
    const response = await gateVerifyPOST(postJson("/api/gate/verify", body));
    expect(response.status).toBe(400);
    expect((await errorBody(response)).error.code).toBe("invalid_request");
    expect(mocks.verifyGatePass).not.toHaveBeenCalled();
  });

  it("returns 429 with Retry-After and no-store when the limiter trips", async () => {
    mocks.rateLimited.mockResolvedValue(true);
    const response = await gateVerifyPOST(postJson("/api/gate/verify", { token: "MPGI-100F0A" }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await errorBody(response)).error.code).toBe("rate_limited");
    expect(mocks.verifyGatePass).not.toHaveBeenCalled();
  });

  it("returns the documented classification for a valid pass", async () => {
    mocks.verifyGatePass.mockResolvedValue({ result: "valid", pass: domainPass });
    const response = await gateVerifyPOST(postJson("/api/gate/verify", { token: " MPGI-100F0A " }));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = gateVerifyResponseSchema.parse(await response.json());
    expect(body).toEqual({
      result: "valid",
      pass: {
        holder_name: "Aarav Demo",
        department: "Computer Science",
        departure_window: {
          valid_from: "2026-01-01T00:00:00Z",
          expires_at: "2026-01-01T08:00:00Z",
        },
        exit_state: "not_exited",
      },
    });
    expect(mocks.verifyGatePass).toHaveBeenCalledWith(expect.anything(), "MPGI-100F0A");
  });

  it("answers invalid_token with a null pass", async () => {
    mocks.verifyGatePass.mockResolvedValue({ result: "invalid_token", pass: null });
    const response = await gateVerifyPOST(postJson("/api/gate/verify", { token: "f".repeat(64) }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "invalid_token", pass: null });
  });

  it("turns an unexpected domain shape into a 500, never a half-filled 200", async () => {
    mocks.verifyGatePass.mockResolvedValue({ result: "valid", pass: null });
    const response = await gateVerifyPOST(postJson("/api/gate/verify", { token: "MPGI-100F0A" }));
    expect(response.status).toBe(500);
    const body = await errorBody(response);
    expect(body.error.code).toBe("internal_error");
    expect(body.error.message).not.toContain("Cannot read");
  });

  it("does not leak the database error text", async () => {
    mocks.verifyGatePass.mockRejectedValue(new Error("fn_gate_verify failed: internal detail"));
    const response = await gateVerifyPOST(postJson("/api/gate/verify", { token: "MPGI-100F0A" }));
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("internal detail");
  });
});

describe("POST /api/gate/record", () => {
  it("rejects a non-JSON body", async () => {
    const response = await gateRecordPOST(postJson("/api/gate/record", "nope"));
    expect(response.status).toBe(400);
    expect((await errorBody(response)).error.code).toBe("invalid_json");
  });

  const invalidBodies: Array<[string, unknown]> = [
    ["missing token", { event: "exit" }],
    ["missing event", { token: "MPGI-100F0A" }],
    ["extra field", { token: "MPGI-100F0A", event: "exit", note: "x" }],
    ["invalid enum", { token: "MPGI-100F0A", event: "entry" }],
    ["null event", { token: "MPGI-100F0A", event: null }],
    ["empty token", { token: "", event: "exit" }],
    ["large payload", { token: "a".repeat(2_000_000), event: "exit" }],
  ];

  it.each(invalidBodies)("refuses %s before auth or the database", async (_label, body) => {
    const response = await gateRecordPOST(postJson("/api/gate/record", body));
    expect(response.status).toBe(400);
    expect((await errorBody(response)).error.code).toBe("invalid_request");
    expect(mocks.recordGateEvent).not.toHaveBeenCalled();
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it("returns 401 for an anonymous caller", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    const response = await gateRecordPOST(
      postJson("/api/gate/record", { token: "MPGI-100F0A", event: "exit" }),
    );
    expect(response.status).toBe(401);
    expect((await errorBody(response)).error.code).toBe("unauthenticated");
    expect(mocks.recordGateEvent).not.toHaveBeenCalled();
  });

  it("returns 403 for a signed-in student, a deactivated officer and a missing profile", async () => {
    for (const profile of [
      { role: "student", is_active: true },
      { role: "security", is_active: false },
      null,
    ]) {
      mocks.serverFrom.mockImplementation(() => chain({ data: profile }));
      const response = await gateRecordPOST(
        postJson("/api/gate/record", { token: "MPGI-100F0A", event: "exit" }),
      );
      expect(response.status).toBe(403);
      expect((await errorBody(response)).error.code).toBe("forbidden");
    }
    expect(mocks.recordGateEvent).not.toHaveBeenCalled();
  });

  it("returns 429 before reading the session", async () => {
    mocks.rateLimited.mockResolvedValue(true);
    const response = await gateRecordPOST(
      postJson("/api/gate/record", { token: "MPGI-100F0A", event: "exit" }),
    );
    expect(response.status).toBe(429);
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it("records for security and admin with the classification-only body", async () => {
    mocks.recordGateEvent.mockResolvedValue({ result: "valid", pass: domainPass });

    for (const role of ["security", "admin"]) {
      mocks.serverFrom.mockImplementation(() => chain({ data: { role, is_active: true } }));
      const response = await gateRecordPOST(
        postJson("/api/gate/record", { token: "MPGI-100F0A", event: "exit" }),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = gateRecordResponseSchema.parse(await response.json());
      expect(body).toEqual({ result: "valid" });
      expect(mocks.recordGateEvent).toHaveBeenCalledWith(expect.anything(), "MPGI-100F0A", "exit");
    }
  });

  it("returns 500 when the recording authority fails", async () => {
    mocks.serverFrom.mockImplementation(() => chain({ data: { role: "security", is_active: true } }));
    mocks.recordGateEvent.mockRejectedValue(new Error("fn_gate_record failed: raw detail"));
    const response = await gateRecordPOST(
      postJson("/api/gate/record", { token: "MPGI-100F0A", event: "exit" }),
    );
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("raw detail");
  });
});

describe("GET /api/documents/[id]", () => {
  const documentRow = {
    id: UUID_B,
    storage_path: `${UUID_A}/scan.pdf`,
    application_id: UUID_A,
    application: { department_id: "dept-1", student_id: UUID_A },
  };

  function serveDocument() {
    mocks.adminFrom.mockImplementation((name: string) =>
      name === "medical_documents"
        ? chain({ data: documentRow })
        : chain({ data: null, error: null }),
    );
  }

  function serveProfile(role: string, departmentId: string | null = null, isActive = true) {
    mocks.serverFrom.mockImplementation(() =>
      chain({ data: { role, department_id: departmentId, is_active: isActive } }),
    );
  }

  function serveSignedUrl(signedUrl = "https://storage.test/signed") {
    mocks.storageFrom.mockReturnValue({
      createSignedUrl: vi.fn(async () => ({ data: { signedUrl }, error: null })),
    });
  }

  it("answers a non-UUID id with 404 without reading the session", async () => {
    const response = await documentsGET(get("/api/documents/not-a-uuid"), idContext("not-a-uuid"));
    expect(response.status).toBe(404);
    expect((await errorBody(response)).error.code).toBe("not_found");
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it("returns 401 for an anonymous caller", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    const response = await documentsGET(get(`/api/documents/${UUID_B}`), idContext(UUID_B));
    expect(response.status).toBe(401);
    expect((await errorBody(response)).error.code).toBe("unauthenticated");
  });

  it("returns 500 when the lookup fails", async () => {
    mocks.adminFrom.mockImplementation(() => chain({ error: { message: "boom", code: "XX000" } }));
    const response = await documentsGET(get(`/api/documents/${UUID_B}`), idContext(UUID_B));
    expect(response.status).toBe(500);
    expect((await errorBody(response)).error.code).toBe("internal_error");
  });

  it("returns the same 404 for an unknown id and an out-of-scope id", async () => {
    mocks.adminFrom.mockImplementation(() => chain({ data: null }));
    const unknown = await documentsGET(get(`/api/documents/${UUID_B}`), idContext(UUID_B));
    const unknownBody = await unknown.json();

    serveDocument();
    serveProfile("student");
    mocks.getUser.mockResolvedValue({ data: { user: { id: UUID_B } } });
    const foreign = await documentsGET(get(`/api/documents/${UUID_B}`), idContext(UUID_B));

    expect(unknown.status).toBe(404);
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual(unknownBody);
  });

  it("refuses security staff and an approver from another department", async () => {
    serveDocument();
    // The fixture document belongs to UUID_A. Sign in as someone else: since
    // T-22 staff may file their own requests, so judging UUID_A's own file as
    // "an approver from another department" would test the applicant path, not
    // the foreign-department denial this case is about.
    mocks.getUser.mockResolvedValue({ data: { user: { id: UUID_B } } });
    for (const [role, department] of [
      ["security", null],
      ["faculty", "dept-2"],
      ["hod", "dept-2"],
    ] as const) {
      serveProfile(role, department);
      const response = await documentsGET(get(`/api/documents/${UUID_B}`), idContext(UUID_B));
      expect(response.status).toBe(404);
    }
  });

  it("redirects the owning student with no-store and refuses to skip the audit", async () => {
    serveDocument();
    serveProfile("student");
    serveSignedUrl();

    const response = await documentsGET(get(`/api/documents/${UUID_B}`), idContext(UUID_B));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://storage.test/signed");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("allows an admin and a same-department approver", async () => {
    serveDocument();
    serveSignedUrl();

    for (const [role, department] of [
      ["admin", null],
      ["faculty", "dept-1"],
      ["hod", "dept-1"],
    ] as const) {
      serveProfile(role, department);
      const response = await documentsGET(get(`/api/documents/${UUID_B}`), idContext(UUID_B));
      expect(response.status).toBe(307);
    }
  });

  it("refuses a deactivated account even when its role would otherwise pass", async () => {
    serveDocument();
    serveSignedUrl();
    for (const [role, department] of [
      ["admin", null],
      ["student", null],
      ["faculty", "dept-1"],
    ] as const) {
      serveProfile(role, department, false);
      const response = await documentsGET(get(`/api/documents/${UUID_B}`), idContext(UUID_B));
      expect(response.status).toBe(404);
    }
  });

  it("fails closed when signing or the audit append fails", async () => {
    serveDocument();
    serveProfile("student");

    mocks.storageFrom.mockReturnValue({
      createSignedUrl: vi.fn(async () => ({ data: null, error: { message: "storage down" } })),
    });
    const signing = await documentsGET(get(`/api/documents/${UUID_B}`), idContext(UUID_B));
    expect(signing.status).toBe(500);

    serveSignedUrl();
    mocks.adminFrom.mockImplementation((name: string) =>
      name === "medical_documents"
        ? chain({ data: documentRow })
        : chain({ error: { message: "audit down", code: "XX000" } }),
    );
    const audit = await documentsGET(get(`/api/documents/${UUID_B}`), idContext(UUID_B));
    expect(audit.status).toBe(500);
    expect(audit.headers.get("location")).toBeNull();
  });
});

describe("GET /api/passes/[id]/qr", () => {
  function servePass(studentId = UUID_A) {
    mocks.adminFrom.mockImplementation(() =>
      chain({
        data: {
          id: UUID_B,
          pass_code: "MPGI-100F0A",
          application: { student_id: studentId },
        },
      }),
    );
  }

  function serveRole(role: string, isActive = true) {
    mocks.serverFrom.mockImplementation(() => chain({ data: { role, is_active: isActive } }));
  }

  function serveRawToken(raw: unknown, error: { message: string } | null = null) {
    mocks.serverRpc.mockResolvedValue({ data: raw, error });
  }

  it("answers a non-UUID id with 404 without reading the session", async () => {
    const response = await passQrGET(get("/api/passes/nope/qr"), idContext("nope"));
    expect(response.status).toBe(404);
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it("returns 401 for an anonymous caller", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    const response = await passQrGET(get(`/api/passes/${UUID_B}/qr`), idContext(UUID_B));
    expect(response.status).toBe(401);
  });

  it("returns 500 when the pass lookup fails and 404 when it is unknown", async () => {
    mocks.adminFrom.mockImplementation(() => chain({ error: { message: "boom", code: "XX000" } }));
    const failed = await passQrGET(get(`/api/passes/${UUID_B}/qr`), idContext(UUID_B));
    expect(failed.status).toBe(500);

    mocks.adminFrom.mockImplementation(() => chain({ data: null }));
    const unknown = await passQrGET(get(`/api/passes/${UUID_B}/qr`), idContext(UUID_B));
    expect(unknown.status).toBe(404);
  });

  it("refuses a foreign student and gate-staff roles with the same 404", async () => {
    servePass(UUID_A);
    mocks.getUser.mockResolvedValue({ data: { user: { id: UUID_B } } });
    for (const role of ["student", "security", "faculty", "hod"]) {
      serveRole(role);
      const response = await passQrGET(get(`/api/passes/${UUID_B}/qr`), idContext(UUID_B));
      expect(response.status).toBe(404);
    }
  });

  it("refuses a deactivated account even with an allowed role", async () => {
    servePass(UUID_A);
    for (const role of ["admin", "student"]) {
      serveRole(role, false);
      const response = await passQrGET(get(`/api/passes/${UUID_B}/qr`), idContext(UUID_B));
      expect(response.status).toBe(404);
    }
  });

  it("returns 500 when the QR secret is not configured", async () => {
    servePass();
    serveRole("student");
    serveRawToken(null, { message: "QR secret is not configured" });
    const response = await passQrGET(get(`/api/passes/${UUID_B}/qr`), idContext(UUID_B));
    expect(response.status).toBe(500);
    expect((await errorBody(response)).error.code).toBe("internal_error");
  });

  it("returns 404 when token re-derivation yields no token", async () => {
    servePass();
    serveRole("student");
    serveRawToken(null);
    const response = await passQrGET(get(`/api/passes/${UUID_B}/qr`), idContext(UUID_B));
    expect(response.status).toBe(404);
  });

  it("serves inline SVG by default with no-store", async () => {
    servePass();
    serveRole("student");
    serveRawToken("a".repeat(64));

    const response = await passQrGET(get(`/api/passes/${UUID_B}/qr`), idContext(UUID_B));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(response.headers.get("content-disposition")).toBe("inline");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toContain("<svg");
  });

  it("serves a PNG attachment for ?format=png&download=1", async () => {
    servePass();
    serveRole("admin");
    serveRawToken("b".repeat(64));

    const response = await passQrGET(
      get(`/api/passes/${UUID_B}/qr?format=png&download=1`),
      idContext(UUID_B),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="mpgi-100f0a.png"',
    );
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});

describe("GET /api/health", () => {
  it("returns 200 {status:ok} for a healthy database", async () => {
    mocks.serverRpc.mockResolvedValue({ data: { ok: true }, error: null });
    const response = await healthGET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(healthResponseSchema.parse(await response.json())).toEqual({ status: "ok" });
  });

  it("returns 503 when the database errors", async () => {
    mocks.serverRpc.mockResolvedValue({ data: null, error: { message: "down", code: "XX000" } });
    const response = await healthGET();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "unavailable" });
  });

  it("returns 503 for an unexpected RPC payload instead of trusting it", async () => {
    for (const payload of [true, { ok: "true" }, {}, [1]]) {
      mocks.serverRpc.mockResolvedValue({ data: payload, error: null });
      const response = await healthGET();
      expect(response.status).toBe(503);
    }
  });
});

describe("cron routes", () => {
  const bearer = { authorization: `Bearer ${env.CRON_SECRET}` };

  it("rejects a missing or wrong cron secret on both handlers", async () => {
    for (const handler of [outboxGET, outboxPOST]) {
      const missing = await handler(get("/api/cron/email-outbox"));
      expect(missing.status).toBe(401);
      expect((await errorBody(missing)).error.code).toBe("unauthorized");

      const wrong = await handler(
        get("/api/cron/email-outbox", { authorization: "Bearer wrong-secret" }),
      );
      expect(wrong.status).toBe(401);
    }

    const purge = await purgeGET(get("/api/cron/purge-documents"));
    expect(purge.status).toBe(401);
  });

  it("returns 503 when Resend is not configured", async () => {
    env.RESEND_API_KEY = undefined;
    const response = await outboxGET(get("/api/cron/email-outbox", bearer));
    expect(response.status).toBe(503);
    expect((await errorBody(response)).error.code).toBe("email_not_configured");
  });

  it("drains the outbox with a compare-and-swap claim", async () => {
    const row = {
      id: UUID_B,
      recipient_email: "student@mpgi.test",
      subject: "Decision",
      body: "Approved",
      attempts: 0,
    };
    let call = 0;
    mocks.adminFrom.mockImplementation((name: string) => {
      if (name !== "email_outbox") throw new Error(`unexpected table ${name}`);
      call += 1;
      if (call === 1) return chain({ data: [row] });
      if (call === 2) return chain({ data: { id: row.id } });
      return chain({});
    });
    mocks.sendEmail.mockResolvedValue({ ok: true });
    mocks.adminRpc.mockResolvedValue({ data: null, error: null });

    const response = await outboxGET(get("/api/cron/email-outbox", bearer));
    expect(response.status).toBe(200);
    expect(cronEmailOutboxResponseSchema.parse(await response.json())).toEqual({
      processed: 1,
      sent: 1,
      failed: 0,
    });
    expect(mocks.sendEmail).toHaveBeenCalledWith({
      to: "student@mpgi.test",
      subject: "Decision",
      text: "Approved",
      // KI-035: the outbox row id is the provider idempotency key.
      idempotencyKey: UUID_B,
    });
  });

  it("counts a provider failure and leaves the row retryable", async () => {
    mocks.adminFrom.mockImplementation((name: string) => {
      if (name !== "email_outbox") throw new Error(`unexpected table ${name}`);
      return chain({
        data: [
          {
            id: UUID_B,
            recipient_email: "student@mpgi.test",
            subject: "Decision",
            body: "Approved",
            attempts: 1,
          },
        ],
      });
    });
    mocks.sendEmail.mockResolvedValue({ ok: false, error: "smtp down" });
    mocks.adminRpc.mockResolvedValue({ data: null, error: null });

    const response = await outboxPOST(get("/api/cron/email-outbox", bearer));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ processed: 1, sent: 0, failed: 1 });
  });

  it("returns 500 when the outbox read fails", async () => {
    mocks.adminFrom.mockImplementation(() => chain({ error: { message: "boom", code: "XX000" } }));
    const response = await outboxGET(get("/api/cron/email-outbox", bearer));
    expect(response.status).toBe(500);
    expect((await errorBody(response)).error.code).toBe("internal_error");
  });

  it("purges documents and reports the retention window", async () => {
    mocks.purgeExpiredDocuments.mockResolvedValue({ removed: 3 });
    const response = await purgeGET(get("/api/cron/purge-documents", bearer));
    expect(response.status).toBe(200);
    expect(cronPurgeDocumentsResponseSchema.parse(await response.json())).toEqual({
      removed: 3,
      retentionDays: 365,
    });
  });

  it("returns 500 when the purge fails", async () => {
    mocks.purgeExpiredDocuments.mockRejectedValue(new Error("storage removal failed"));
    const response = await purgeGET(get("/api/cron/purge-documents", bearer));
    expect(response.status).toBe(500);
    expect((await errorBody(response)).error.code).toBe("internal_error");
  });
});
