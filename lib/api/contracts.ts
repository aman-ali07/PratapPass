import { z } from "zod";

import { GATE_RESULTS, VERIFY_RESULTS } from "@/lib/gate/results";
import type { GateRecording } from "@/lib/gate/record";
import type { GateVerification } from "@/lib/gate/verify";
import { gateRecordRequestSchema, gateVerifyRequestSchema } from "@/lib/validation/gate";

/**
 * Wire contracts for every route handler under `app/api/**` (API.md §3).
 *
 * This module is the single machine-checkable source of truth: route handlers
 * build their bodies through the serializers below, `tests/api-contract.test.ts`
 * validates those bodies plus the request schemas against the 11 failure
 * classes, and `tests/api-handlers.test.ts` exercises the handlers themselves.
 * Everything here is pure (no `server-only`), so schemas are usable from both
 * sides of the boundary.
 */

// ---------------------------------------------------------------------------
// Error envelope (API.md §5): every JSON error is `{ error: { code, message } }`
// ---------------------------------------------------------------------------

export const API_ERROR_CODES = [
  "invalid_json",
  "invalid_request",
  "unauthenticated",
  "forbidden",
  "not_found",
  "rate_limited",
  "internal_error",
  "unauthorized",
  "email_not_configured",
] as const;

export const apiErrorCodeSchema = z.enum(API_ERROR_CODES);
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const apiErrorSchema = z.object({
  error: z.object({
    code: apiErrorCodeSchema,
    message: z.string().min(1),
  }),
});
export type ApiErrorBody = z.infer<typeof apiErrorSchema>;

// ---------------------------------------------------------------------------
// Shared route primitives
// ---------------------------------------------------------------------------

/** Route params are Postgres UUIDs; anything else is answered as 404. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `/api/passes/[id]/qr` query handling. Contract: SVG is the default and the
 * only raster format is `png` — an unknown value falls back to SVG rather than
 * erroring, so a printed/stale link keeps working.
 */
export const QR_FORMATS = ["svg", "png"] as const;
export type QrFormat = (typeof QR_FORMATS)[number];

export function parseQrQuery(url: URL): { format: QrFormat; download: boolean } {
  return {
    format: url.searchParams.get("format") === "png" ? "png" : "svg",
    download: url.searchParams.get("download") === "1",
  };
}

// ---------------------------------------------------------------------------
// Response schemas — the exact JSON a consumer may rely on
// ---------------------------------------------------------------------------

const gateExitStateSchema = z.enum(["not_exited", "exited", "returned"]);

/**
 * `/api/gate/verify` pass payload. Deliberately excludes `pass_code` and
 * `revoked_at`: the anonymous surface is an exit classification, and the
 * 24-bit human code must not become an enumerable identifier (D-018). The
 * serializers below REFUSE to copy those fields, so adding them back is a
 * deliberate contract change, not a refactor accident.
 */
export const gateVerifyPassSchema = z.object({
  holder_name: z.string().min(1),
  department: z.string().nullable(),
  departure_window: z.object({
    valid_from: z.string().min(1),
    expires_at: z.string().min(1),
  }),
  exit_state: gateExitStateSchema,
}).strict();
export type GateVerifyPass = z.infer<typeof gateVerifyPassSchema>;

export const gateVerifyResponseSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("invalid_token"), pass: z.null() }).strict(),
  z.object({ result: z.enum(VERIFY_RESULTS), pass: gateVerifyPassSchema }).strict(),
]);
export type GateVerifyResponseBody = z.infer<typeof gateVerifyResponseSchema>;

/** Recording answers with the classification only — never holder detail. */
export const gateRecordResponseSchema = z.object({ result: z.enum(GATE_RESULTS) }).strict();
export type GateRecordResponseBody = z.infer<typeof gateRecordResponseSchema>;

export const healthResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok") }).strict(),
  z.object({ status: z.literal("unavailable") }).strict(),
]);
export type HealthResponseBody = z.infer<typeof healthResponseSchema>;

export const cronEmailOutboxResponseSchema = z.object({
  processed: z.number().int().nonnegative(),
  sent: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
}).strict();
export type CronEmailOutboxResponseBody = z.infer<typeof cronEmailOutboxResponseSchema>;

export const cronPurgeDocumentsResponseSchema = z.object({
  removed: z.number().int().nonnegative(),
  retentionDays: z.number().int().positive(),
}).strict();
export type CronPurgeDocumentsResponseBody = z.infer<typeof cronPurgeDocumentsResponseSchema>;

export const cronExpireApplicationsResponseSchema = z.object({
  expired: z.number().int().nonnegative(),
}).strict();
export type CronExpireApplicationsResponseBody = z.infer<
  typeof cronExpireApplicationsResponseSchema
>;

// ---------------------------------------------------------------------------
// Serializers — the only place domain results become wire JSON
// ---------------------------------------------------------------------------

export function gateVerifyResponseBody(verification: GateVerification): GateVerifyResponseBody {
  if (verification.result === "invalid_token") {
    return { result: "invalid_token", pass: null };
  }
  return {
    result: verification.result,
    pass: {
      holder_name: verification.pass.holderName,
      department: verification.pass.department,
      departure_window: {
        valid_from: verification.pass.validFrom,
        expires_at: verification.pass.expiresAt,
      },
      exit_state: verification.pass.exitState,
    },
  };
}

export function gateRecordResponseBody(recording: GateRecording): GateRecordResponseBody {
  return { result: recording.result };
}

// ---------------------------------------------------------------------------
// Endpoint registry — documentation and fixtures in one place
// ---------------------------------------------------------------------------

export type HttpMethod = "GET" | "POST";
export type ApiAuth = "none" | "session" | "cron-secret";

export interface ApiQueryParameter {
  readonly name: string;
  readonly values: string;
  readonly defaultValue: string;
  readonly required: boolean;
}

export type ApiResponseContract =
  | { readonly kind: "json"; readonly schema: z.ZodType }
  | { readonly kind: "binary"; readonly contentType: string; readonly variants?: readonly string[] }
  | { readonly kind: "redirect"; readonly status: 307; readonly to: string };

export interface ApiEndpointContract {
  readonly id: string;
  /** Route template, exactly as it appears under `app/`. */
  readonly path: string;
  readonly methods: readonly HttpMethod[];
  readonly auth: ApiAuth;
  readonly permissions: readonly string[];
  readonly requestHeaders: readonly string[];
  /** `null` when the endpoint takes no body. */
  readonly requestBody: z.ZodType | null;
  readonly queryParameters: readonly ApiQueryParameter[];
  readonly response: ApiResponseContract;
  readonly successStatuses: readonly number[];
  readonly errorStatuses: readonly number[];
  readonly databaseEffects: readonly string[];
}

const JSON_HEADER = "content-type: application/json";

export const API_ENDPOINTS = {
  gateVerify: {
    id: "gateVerify",
    path: "/api/gate/verify",
    methods: ["POST"],
    auth: "none",
    permissions: ["public — the raw QR token is the credential"],
    requestHeaders: [JSON_HEADER],
    requestBody: gateVerifyRequestSchema,
    queryParameters: [],
    response: { kind: "json", schema: gateVerifyResponseSchema },
    successStatuses: [200],
    errorStatuses: [400, 429, 500],
    databaseEffects: [
      "fn_gate_verify: read-only classification over gate_passes / gate_verification_logs",
      "fn_rate_limit_hit: upserts one rate_limit_buckets counter row",
      "never writes gate_verification_logs (anonymous scans are unloggable, D-018)",
    ],
  },
  gateRecord: {
    id: "gateRecord",
    path: "/api/gate/record",
    methods: ["POST"],
    auth: "session",
    permissions: ["security", "admin"],
    requestHeaders: [JSON_HEADER],
    requestBody: gateRecordRequestSchema,
    queryParameters: [],
    response: { kind: "json", schema: gateRecordResponseSchema },
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 429, 500],
    databaseEffects: [
      "fn_gate_record: appends one gate_verification_logs row for a resolved pass",
      "fn_gate_record: completes the application on a valid return",
      "fn_rate_limit_hit: upserts one rate_limit_buckets counter row",
    ],
  },
  documentPreview: {
    id: "documentPreview",
    path: "/api/documents/[id]",
    methods: ["GET"],
    auth: "session",
    permissions: ["student owner", "faculty/hod in the owning department", "admin"],
    requestHeaders: [],
    requestBody: null,
    queryParameters: [],
    response: { kind: "redirect", status: 307, to: "short-lived signed storage URL (≤300 s)" },
    successStatuses: [307],
    errorStatuses: [401, 404, 500],
    databaseEffects: [
      "reads medical_documents + gate_pass_applications (service role)",
      "inserts audit_logs row action=document.signed_url_issued",
      "Storage createSignedUrl (no object mutation)",
    ],
  },
  passQr: {
    id: "passQr",
    path: "/api/passes/[id]/qr",
    methods: ["GET"],
    auth: "session",
    permissions: ["student owner", "admin"],
    requestHeaders: [],
    requestBody: null,
    queryParameters: [
      { name: "format", values: "png | svg", defaultValue: "svg", required: false },
      { name: "download", values: "1", defaultValue: "0 (inline)", required: false },
    ],
    response: {
      kind: "binary",
      contentType: "image/svg+xml | image/png",
      variants: ["svg (default)", "png (?format=png)"],
    },
    successStatuses: [200],
    errorStatuses: [401, 404, 500],
    databaseEffects: [
      "reads gate_passes + gate_pass_applications (service role)",
      "fn_pass_qr_token: re-derives the raw token under the caller's session (read-only)",
    ],
  },
  health: {
    id: "health",
    path: "/api/health",
    methods: ["GET"],
    auth: "none",
    permissions: ["public"],
    requestHeaders: [],
    requestBody: null,
    queryParameters: [],
    response: { kind: "json", schema: healthResponseSchema },
    successStatuses: [200, 503],
    errorStatuses: [],
    databaseEffects: ["fn_health: read-only SELECT"],
  },
  cronEmailOutbox: {
    id: "cronEmailOutbox",
    path: "/api/cron/email-outbox",
    methods: ["GET", "POST"],
    auth: "cron-secret",
    permissions: ["Vercel cron (Authorization: Bearer $CRON_SECRET)"],
    requestHeaders: ["authorization: Bearer <CRON_SECRET>"],
    requestBody: null,
    queryParameters: [],
    response: { kind: "json", schema: cronEmailOutboxResponseSchema },
    successStatuses: [200],
    errorStatuses: [401, 500, 503],
    databaseEffects: [
      "claims and updates email_outbox rows (attempts/sent_at/status)",
      "fn_rate_limit_prune: deletes expired rate_limit_buckets rows",
    ],
  },
  cronPurgeDocuments: {
    id: "cronPurgeDocuments",
    path: "/api/cron/purge-documents",
    methods: ["GET", "POST"],
    auth: "cron-secret",
    permissions: ["Vercel cron (Authorization: Bearer $CRON_SECRET)"],
    requestHeaders: ["authorization: Bearer <CRON_SECRET>"],
    requestBody: null,
    queryParameters: [],
    response: { kind: "json", schema: cronPurgeDocumentsResponseSchema },
    successStatuses: [200],
    errorStatuses: [401, 500],
    databaseEffects: [
      "Storage remove() for expired medical-document objects",
      "fn_purge_expired_medical_documents: deletes those rows + their audit entries",
    ],
  },
  cronExpireApplications: {
    id: "cronExpireApplications",
    path: "/api/cron/expire-applications",
    methods: ["GET", "POST"],
    auth: "cron-secret",
    permissions: ["Vercel cron (Authorization: Bearer $CRON_SECRET)"],
    requestHeaders: ["authorization: Bearer <CRON_SECRET>"],
    requestBody: null,
    queryParameters: [],
    response: { kind: "json", schema: cronExpireApplicationsResponseSchema },
    successStatuses: [200],
    errorStatuses: [401, 500],
    databaseEffects: [
      "fn_expire_stale_applications: cancels open steps, sets status=expired + decided_at",
      "fn_expire_stale_applications: notifies the applicant + writes one audit_logs row",
    ],
  },
} as const satisfies Record<string, ApiEndpointContract>;

export type ApiEndpointId = keyof typeof API_ENDPOINTS;
