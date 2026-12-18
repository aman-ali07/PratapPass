import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";

import { describe, expect, it } from "vitest";

import {
  API_ENDPOINTS,
  apiErrorSchema,
  cronEmailOutboxResponseSchema,
  cronPurgeDocumentsResponseSchema,
  gateRecordResponseBody,
  gateRecordResponseSchema,
  gateVerifyResponseBody,
  gateVerifyResponseSchema,
  healthResponseSchema,
  parseQrQuery,
} from "@/lib/api/contracts";
import { GATE_RESULTS, VERIFY_RESULTS } from "@/lib/gate/results";
import {
  gateRecordRequestSchema,
  gateVerifyRequestSchema,
} from "@/lib/validation/gate";

import { psqlJson } from "./helpers";

/**
 * Contract tests (no handlers, no mocks). These pin the wire schemas, the
 * serializers and the endpoint registry to the database and to the filesystem:
 *
 * - every request schema rejects missing/extra/mistyped/null/empty payloads,
 * - every response schema rejects an unexpected shape (including fields the
 *   anonymous surface must not carry),
 * - the gate result vocabulary equals `pg_enum('verification_result')`,
 * - every `app/api/**\/route.ts` file has a registry entry and vice versa.
 *
 * Handler-level behaviour (401/403/404/429/500, real bodies) lives in
 * `tests/api-handlers.test.ts`.
 */

const validPass = {
  holder_name: "Aarav Demo",
  department: "Computer Science",
  departure_window: { valid_from: "2026-01-01T00:00:00Z", expires_at: "2026-01-01T08:00:00Z" },
  exit_state: "not_exited",
} as const;

describe("gate verify request contract", () => {
  const cases: Array<[string, unknown]> = [
    ["missing token", {}],
    ["extra field", { token: "MPGI-100F0A", reason: "medical" }],
    ["numeric token", { token: 42 }],
    ["null token", { token: null }],
    ["empty string", { token: "" }],
    ["whitespace only", { token: "   " }],
    ["over-long token (large payload)", { token: "a".repeat(1_000_000) }],
    ["array body", [{ token: "MPGI-100F0A" }]],
    ["string body", "MPGI-100F0A"],
  ];

  it.each(cases)("rejects %s", (_label, body) => {
    expect(gateVerifyRequestSchema.safeParse(body).success).toBe(false);
  });

  it("trims a valid probe", () => {
    expect(gateVerifyRequestSchema.parse({ token: "  MPGI-100F0A  " })).toEqual({
      token: "MPGI-100F0A",
    });
  });
});

describe("gate record request contract", () => {
  const cases: Array<[string, unknown]> = [
    ["missing token", { event: "exit" }],
    ["missing event", { token: "MPGI-100F0A" }],
    ["extra field", { token: "MPGI-100F0A", event: "exit", note: "x" }],
    ["uppercase enum", { token: "MPGI-100F0A", event: "EXIT" }],
    ["unknown enum", { token: "MPGI-100F0A", event: "entry" }],
    ["empty enum", { token: "MPGI-100F0A", event: "" }],
    ["null enum", { token: "MPGI-100F0A", event: null }],
    ["null token", { token: null, event: "exit" }],
    ["empty token", { token: "", event: "exit" }],
    ["oversize token", { token: "a".repeat(1_000_000), event: "exit" }],
  ];

  it.each(cases)("rejects %s", (_label, body) => {
    expect(gateRecordRequestSchema.safeParse(body).success).toBe(false);
  });

  it("accepts exactly the three gate events", () => {
    for (const event of ["exit", "return", "rejection"] as const) {
      expect(gateRecordRequestSchema.parse({ token: "MPGI-100F0A", event })).toEqual({
        token: "MPGI-100F0A",
        event,
      });
    }
  });
});

describe("error envelope contract", () => {
  it("accepts the documented error shape", () => {
    expect(
      apiErrorSchema.parse({ error: { code: "rate_limited", message: "Too many attempts" } }),
    ).toBeTruthy();
  });

  it("rejects an undocumented code and a bare message", () => {
    expect(apiErrorSchema.safeParse({ error: { code: "teapot", message: "x" } }).success).toBe(
      false,
    );
    expect(apiErrorSchema.safeParse({ error: "nope" }).success).toBe(false);
  });
});

describe("response schemas reject unexpected formats", () => {
  it("accepts a resolved pass and an invalid_token answer", () => {
    expect(gateVerifyResponseSchema.safeParse({ result: "valid", pass: validPass }).success).toBe(
      true,
    );
    expect(
      gateVerifyResponseSchema.safeParse({ result: "invalid_token", pass: null }).success,
    ).toBe(true);
  });

  it("rejects a malformed pass (wrong types, missing window, bad exit state)", () => {
    const malformed = [
      { result: "valid", pass: { ...validPass, holder_name: 7 } },
      { result: "valid", pass: { ...validPass, departure_window: { valid_from: 1 } } },
      { result: "valid", pass: { ...validPass, departure_window: null } },
      { result: "valid", pass: { ...validPass, exit_state: "outside" } },
      { result: "valid", pass: null },
      { result: "invalid_token", pass: validPass },
    ];
    for (const body of malformed) {
      expect(gateVerifyResponseSchema.safeParse(body).success).toBe(false);
    }
  });

  it("rejects extra fields on the wire (a leaked reason must fail the contract)", () => {
    expect(
      gateVerifyResponseSchema.safeParse({
        result: "valid",
        pass: { ...validPass, reason: "medical" },
      }).success,
    ).toBe(false);
    expect(
      gateVerifyResponseSchema.safeParse({
        result: "valid",
        pass: validPass,
        holder_email: "a@b.test",
      }).success,
    ).toBe(false);
  });

  it("refuses staff_rejected on the read-only verify surface", () => {
    expect(
      gateVerifyResponseSchema.safeParse({ result: "staff_rejected", pass: validPass }).success,
    ).toBe(false);
  });

  it("accepts every gate record result on the recording surface", () => {
    for (const result of GATE_RESULTS) {
      expect(gateRecordResponseSchema.safeParse({ result }).success).toBe(true);
    }
    expect(gateRecordResponseSchema.safeParse({ result: "valid", pass: validPass }).success).toBe(
      false,
    );
    expect(gateRecordResponseSchema.safeParse({}).success).toBe(false);
  });

  it("pins the health and cron bodies", () => {
    expect(healthResponseSchema.safeParse({ status: "ok" }).success).toBe(true);
    expect(healthResponseSchema.safeParse({ status: "degraded" }).success).toBe(false);
    expect(healthResponseSchema.safeParse({ status: "ok", version: "1" }).success).toBe(false);

    expect(
      cronEmailOutboxResponseSchema.safeParse({ processed: 2, sent: 1, failed: 1 }).success,
    ).toBe(true);
    expect(
      cronEmailOutboxResponseSchema.safeParse({ processed: -1, sent: 0, failed: 0 }).success,
    ).toBe(false);

    expect(
      cronPurgeDocumentsResponseSchema.safeParse({ removed: 3, retentionDays: 365 }).success,
    ).toBe(true);
    expect(
      cronPurgeDocumentsResponseSchema.safeParse({ removed: 0, retentionDays: 0 }).success,
    ).toBe(false);
  });
});

describe("serializers own the wire shape", () => {
  it("drops the pass code and revocation timestamp from the anonymous surface", () => {
    const body = gateVerifyResponseBody({
      result: "valid",
      pass: {
        passCode: "MPGI-100F0A",
        holderName: "Aarav Demo",
        department: "Computer Science",
        validFrom: "2026-01-01T00:00:00Z",
        expiresAt: "2026-01-01T08:00:00Z",
        revokedAt: null,
        exitState: "not_exited",
        residency: null,
      },
    });

    expect(gateVerifyResponseSchema.parse(body)).toEqual(body);
    expect(Object.keys(body.pass ?? {}).sort()).toEqual([
      "department",
      "departure_window",
      "exit_state",
      "holder_name",
    ]);
    expect(JSON.stringify(body)).not.toContain("MPGI-100F0A");
    expect(JSON.stringify(body)).not.toContain("revoked");
  });

  it("serializes invalid_token with a null pass", () => {
    expect(gateVerifyResponseBody({ result: "invalid_token", pass: null })).toEqual({
      result: "invalid_token",
      pass: null,
    });
  });

  it("serializes recording as the classification only", () => {
    const body = gateRecordResponseBody({
      result: "valid",
      pass: {
        passCode: "MPGI-100F0A",
        holderName: "Aarav Demo",
        validFrom: "2026-01-01T00:00:00Z",
        expiresAt: "2026-01-01T08:00:00Z",
        revokedAt: null,
      },
    });
    expect(body).toEqual({ result: "valid" });
    expect(gateRecordResponseSchema.parse(body)).toEqual(body);
  });
});

describe("QR query contract", () => {
  const parse = (search: string) => parseQrQuery(new URL(`http://x/api/passes/id/qr${search}`));

  it("defaults to inline SVG", () => {
    expect(parse("")).toEqual({ format: "svg", download: false });
  });

  it("honours the documented values", () => {
    expect(parse("?format=png")).toEqual({ format: "png", download: false });
    expect(parse("?format=png&download=1")).toEqual({ format: "png", download: true });
    expect(parse("?download=1")).toEqual({ format: "svg", download: true });
  });

  it("falls back to SVG and inline for unknown values", () => {
    expect(parse("?format=webp")).toEqual({ format: "svg", download: false });
    expect(parse("?download=true")).toEqual({ format: "svg", download: false });
  });
});

describe("database vocabulary stays synchronized", () => {
  it("matches pg_enum('verification_result')", () => {
    const dbResults = psqlJson<string[]>(`
      select jsonb_agg(e.enumlabel order by e.enumsortorder)
      from pg_type t
      join pg_enum e on e.enumtypid = t.oid
      join pg_namespace n on n.oid = t.typnamespace
      where n.nspname = 'public' and t.typname = 'verification_result';
    `);

    expect([...dbResults].sort()).toEqual([...GATE_RESULTS].sort());
    for (const result of VERIFY_RESULTS) {
      expect(dbResults).toContain(result);
    }
    expect(dbResults).toContain("staff_rejected");
    expect(VERIFY_RESULTS).not.toContain("staff_rejected");
  });
});

describe("endpoint registry stays synchronized with the filesystem", () => {
  const appRoot = resolve(process.cwd(), "app");

  function routeTemplates(dir: string): string[] {
    const found: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        found.push(...routeTemplates(full));
      } else if (entry.name === "route.ts") {
        found.push(`/${dir.slice(appRoot.length + 1).split(sep).join("/")}`);
      }
    }
    return found;
  }

  const endpoints = Object.values(API_ENDPOINTS);

  it("documents every route handler and invents none", () => {
    const onDisk = routeTemplates(join(appRoot, "api")).sort();
    const documented = endpoints.map((endpoint) => endpoint.path).sort();
    expect(documented).toEqual(onDisk);
  });

  it("exports exactly the documented methods", () => {
    for (const endpoint of endpoints) {
      const source = readFileSync(join(appRoot, endpoint.path, "route.ts"), "utf8");
      for (const method of endpoint.methods) {
        expect(
          new RegExp(`export (async function|const) ${method}\\b`).test(source),
          `${endpoint.path} should export ${method}`,
        ).toBe(true);
      }
    }
  });

  it("declares complete metadata", () => {
    for (const endpoint of endpoints) {
      expect(endpoint.path.startsWith("/api/")).toBe(true);
      expect(endpoint.methods.length).toBeGreaterThan(0);
      expect(endpoint.permissions.length).toBeGreaterThan(0);
      expect(endpoint.databaseEffects.length).toBeGreaterThan(0);
      expect(endpoint.successStatuses.length).toBeGreaterThan(0);
      expect(
        endpoint.errorStatuses.every((status) => status >= 400 && status < 600),
      ).toBe(true);
    }
  });
});
