import { describe, expect, it } from "vitest";

import {
  API_ENDPOINTS,
  cronEmailOutboxResponseSchema,
  cronPurgeDocumentsResponseSchema,
  gateRecordResponseBody,
  gateRecordResponseSchema,
  gateVerifyPassSchema,
  gateVerifyResponseBody,
  gateVerifyResponseSchema,
  healthResponseSchema,
  type GateVerifyPass,
} from "@/lib/api/contracts";
import type { GatePassRecordSummary, GateRecording } from "@/lib/gate/record";
import { VERIFY_RESULTS } from "@/lib/gate/results";
import type { GatePassSummary, GateVerification } from "@/lib/gate/verify";
import {
  gateRecordRequestSchema,
  gateVerifyRequestSchema,
} from "@/lib/validation/gate";

/**
 * Domain type ↔ wire schema synchronization (API_CONTRACT.md §5).
 *
 * The serializer is the only bridge between the internal camelCase domain
 * object and the snake_case wire body. If the domain grows a field, a
 * serializer that silently skips it would compile and return a valid-looking
 * body — a *silent* contract drift. The `satisfies` maps below make that a
 * `npm run typecheck` failure: a new domain field is unmapped unless it is
 * added to `WIRE_TO_DOMAIN` or explicitly listed as omitted.
 *
 * The runtime half pins the same mapping to the actual Zod `.shape` and to the
 * bytes the serializer emits, so the types cannot drift from the schemas.
 */

// ---------------------------------------------------------------------------
// `/api/gate/verify` — the anonymous surface deliberately narrows the domain
// ---------------------------------------------------------------------------

const WIRE_TO_DOMAIN = {
  holder_name: ["holderName"],
  department: ["department"],
  departure_window: ["validFrom", "expiresAt"],
  exit_state: ["exitState"],
} as const satisfies Record<keyof typeof gateVerifyPassSchema.shape, readonly (keyof GatePassSummary)[]>;

/** The nested `departure_window` object maps one-to-one onto two domain fields. */
const DEPARTURE_WINDOW_TO_DOMAIN = {
  valid_from: ["validFrom"],
  expires_at: ["expiresAt"],
} as const satisfies Record<
  keyof GateVerifyPass["departure_window"],
  readonly (keyof GatePassSummary)[]
>;

/**
 * Fields the domain carries but the anonymous wire body must never include
 * (D-018: the 24-bit pass code and the revocation timestamp stay internal;
 * residency is gate-side context, not part of the anonymous contract).
 */
const OMITTED_FROM_WIRE = [
  "passCode",
  "revokedAt",
  "residency",
] as const satisfies readonly (keyof GatePassSummary)[];

type CoveredDomainField =
  | (typeof WIRE_TO_DOMAIN)[keyof typeof WIRE_TO_DOMAIN][number]
  | (typeof OMITTED_FROM_WIRE)[number];

// Compile-time exhaustiveness: a new `GatePassSummary` field that is neither
// mapped nor explicitly omitted makes `UncoveredDomainField` non-`never`, so
// the initializer below stops being assignable to `never`.
type UncoveredDomainField = Exclude<keyof GatePassSummary, CoveredDomainField>;
const NO_UNCOVERED_DOMAIN_FIELD: UncoveredDomainField extends never ? true : never = true;

// ---------------------------------------------------------------------------
// `/api/gate/record` — the classification-only surface
// ---------------------------------------------------------------------------

const RECORD_OMITTED = [
  "passCode",
  "holderName",
  "validFrom",
  "expiresAt",
  "revokedAt",
] as const satisfies readonly (keyof GatePassRecordSummary)[];

type UncoveredRecordField = Exclude<
  keyof GatePassRecordSummary,
  (typeof RECORD_OMITTED)[number]
>;
const NO_UNCOVERED_RECORD_FIELD: UncoveredRecordField extends never ? true : never = true;

const samplePass: GatePassSummary = {
  passCode: "MPGI-100F0A",
  holderName: "Aarav Demo",
  department: "Computer Science",
  validFrom: "2026-01-01T00:00:00Z",
  expiresAt: "2026-01-01T08:00:00Z",
  revokedAt: null,
  exitState: "not_exited",
  residency: "hosteller",
};

const sampleVerification: GateVerification = { result: "valid", pass: samplePass };

const sampleRecording: GateRecording = {
  result: "valid",
  pass: {
    passCode: samplePass.passCode,
    holderName: samplePass.holderName,
    validFrom: samplePass.validFrom,
    expiresAt: samplePass.expiresAt,
    revokedAt: samplePass.revokedAt,
  },
};

describe("domain → wire field mapping is exhaustive", () => {
  it("covers every domain field exactly once (compile-time guard ran)", () => {
    expect(NO_UNCOVERED_DOMAIN_FIELD).toBe(true);
    expect(NO_UNCOVERED_RECORD_FIELD).toBe(true);
  });

  it("maps exactly the keys the wire schema declares", () => {
    expect(Object.keys(WIRE_TO_DOMAIN).sort()).toEqual(
      Object.keys(gateVerifyPassSchema.shape).sort(),
    );
  });

  it("maps every non-omitted domain field and no more", () => {
    const mapped = Object.values(WIRE_TO_DOMAIN).flat();
    const accounted = [...mapped, ...OMITTED_FROM_WIRE].sort();
    expect(accounted).toEqual(Object.keys(samplePass).sort());
    expect(new Set(accounted).size).toBe(accounted.length);
  });

  it("emits exactly the mapped keys plus the nested window", () => {
    const body = gateVerifyResponseBody(sampleVerification);
    expect(body.result).toBe("valid");
    expect(Object.keys(body.pass ?? {}).sort()).toEqual(
      Object.keys(WIRE_TO_DOMAIN).sort(),
    );
    expect(Object.keys(body.pass?.departure_window ?? {}).sort()).toEqual(
      Object.keys(DEPARTURE_WINDOW_TO_DOMAIN).sort(),
    );
    for (const [wireKey, domainKeys] of Object.entries(DEPARTURE_WINDOW_TO_DOMAIN)) {
      expect(wireKey).toBeTruthy();
      expect(domainKeys).toHaveLength(1);
    }
    expect(body.pass?.departure_window.valid_from).toBe(samplePass.validFrom);
    expect(body.pass?.departure_window.expires_at).toBe(samplePass.expiresAt);
    // The serializer refuses the internal fields even though the domain has them.
    expect(JSON.stringify(body)).not.toContain(samplePass.passCode!);
    expect(gateVerifyResponseSchema.safeParse(body).success).toBe(true);
  });

  it("serializes the recording surface as the classification only", () => {
    const body = gateRecordResponseBody(sampleRecording);
    expect(body).toEqual({ result: "valid" });
    expect(Object.keys(body)).toEqual(["result"]);
    // Every record-domain field is deliberately dropped from the wire body.
    expect([...RECORD_OMITTED].sort()).toEqual(Object.keys(sampleRecording.pass!).sort());
    expect(JSON.stringify(body)).not.toContain(samplePass.holderName);
    expect(gateRecordResponseSchema.safeParse(body).success).toBe(true);
  });

  it("keeps the verify union to what fn_gate_verify can return", () => {
    const parsedKeys = (value: unknown) => gateVerifyResponseSchema.safeParse(value).success;
    for (const result of VERIFY_RESULTS) {
      expect(parsedKeys(gateVerifyResponseBody({ result, pass: samplePass }))).toBe(true);
    }
    expect(
      parsedKeys(
        gateVerifyResponseBody({
          // @ts-expect-error — `staff_rejected` is a record-only result.
          result: "staff_rejected",
          pass: samplePass,
        }),
      ),
    ).toBe(false);
  });
});

describe("registry pins the schemas the handlers actually use", () => {
  it("reuses the one request schema per endpoint", () => {
    expect(API_ENDPOINTS.gateVerify.requestBody).toBe(gateVerifyRequestSchema);
    expect(API_ENDPOINTS.gateRecord.requestBody).toBe(gateRecordRequestSchema);
  });

  it("reuses the one response schema per endpoint", () => {
    expect(API_ENDPOINTS.gateVerify.response).toEqual({
      kind: "json",
      schema: gateVerifyResponseSchema,
    });
    expect(API_ENDPOINTS.gateRecord.response).toEqual({
      kind: "json",
      schema: gateRecordResponseSchema,
    });
    expect(API_ENDPOINTS.health.response).toEqual({
      kind: "json",
      schema: healthResponseSchema,
    });
    expect(API_ENDPOINTS.cronEmailOutbox.response).toEqual({
      kind: "json",
      schema: cronEmailOutboxResponseSchema,
    });
    expect(API_ENDPOINTS.cronPurgeDocuments.response).toEqual({
      kind: "json",
      schema: cronPurgeDocumentsResponseSchema,
    });
  });

  it("declares no body for read-only endpoints", () => {
    for (const id of ["documentPreview", "passQr", "health"] as const) {
      expect(API_ENDPOINTS[id].requestBody).toBeNull();
    }
  });
});
