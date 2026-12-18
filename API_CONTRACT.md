# API CONTRACT — PratapPass

Status: **verified** (2026-12-04). This file documents every HTTP endpoint under `app/api/**` with the
eleven attributes a consumer needs, and records how each attribute is *enforced* and *tested* — not
just described.

Three layers, each with exactly one owner:

| Layer | Owner | What it decides |
|---|---|---|
| Wire shape | `lib/api/contracts.ts` | Zod schemas + serializers. Handlers build JSON only through these. |
| Error envelope | `lib/api/json-error.ts` | `{ error: { code, message } }`; the code union comes from the contract. |
| Behaviour | route handler + Postgres functions | status codes, ordering (validate → throttle → auth → scope → act), DB effects. |

`API.md` remains the prose contract; this file is the machine-checkable one. Where they disagree,
the tests in `tests/api-contract.test.ts` and `tests/api-handlers.test.ts` fail.

Verification commands (all run for this document):

```bash
npm test        # 11 files / 139 tests
npm run typecheck
npm run lint
```

---

## 1. Global conventions

### 1.1 Envelope

Success bodies are endpoint-specific and are *strict* Zod objects (`z.object(...).strict()`), so an
added field breaks the contract test rather than silently shipping.

Every JSON error is:

```json
{ "error": { "code": "<enum>", "message": "<user-appropriate sentence>" } }
```

`code` is `API_ERROR_CODES` (`lib/api/contracts.ts`), and `jsonError(status, code, message)` in
`lib/api/json-error.ts` is the only producer, so a handler cannot invent a code:

| Code | Statuses used | Meaning |
|---|---|---|
| `invalid_json` | 400 | Body was not parseable JSON |
| `invalid_request` | 400 | JSON parsed but failed the endpoint's Zod schema |
| `unauthenticated` | 401 | No session |
| `forbidden` | 403 | Session exists, role not permitted |
| `not_found` | 404 | Unknown id, unknown object, **and** out-of-scope id (same answer) |
| `rate_limited` | 429 | Fixed-window limiter tripped; carries `Retry-After` |
| `unauthorized` | 401 | Cron secret missing/wrong |
| `email_not_configured` | 503 | Cron ran but Resend keys are absent |
| `internal_error` | 500 | Unexpected failure; message never carries provider/DB text |

### 1.2 Ordering (identical in every handler)

1. Path param shape (`UUID_PATTERN`) → 404 **before** any session read.
2. JSON parse → 400 `invalid_json`.
3. Zod request schema → 400 `invalid_request`.
4. Rate limit → 429 `rate_limited` (+ `Retry-After: 60`).
5. Session → 401 `unauthenticated`.
6. Role/scope → 403 `forbidden`, or 404 where existence must not leak.
7. Domain call → 200/307, or 500 `internal_error`.

Steps 1–4 never touch user data, which is why the handler tests assert
`expect(mocks.getUser).not.toHaveBeenCalled()` on those paths.

### 1.3 Caching, rate limiting, credentials

- **`Cache-Control: no-store`** on every response that carries PII or a credential: gate verify,
  gate record, document redirect, QR image, health.
- **Rate limiting** is a Postgres fixed-window counter (`fn_rate_limit_hit`, `0021`/`0026`) keyed
  `<route>:sha256(ip)`, called through the service role only. `gate:verify` and `gate:record` are
  **120 req/min per source IP** (`RATE_LIMITS`). It fails open on a database error.
- **Auth** is the Supabase cookie session (`@supabase/ssr`); role/scope is re-read server-side on
  every request. No handler trusts a client-supplied role, id or scope.
- **Cron** auth is `Authorization: Bearer $CRON_SECRET`, compared timing-safely; an unset secret
  means every call is 401.

---

## 2. Endpoint specifications

### 2.1 `POST /api/gate/verify`

| Attribute | Value |
|---|---|
| **URL** | `/api/gate/verify` |
| **Method** | `POST` |
| **Authentication** | None — the 256-bit QR token *is* the credential (D-018) |
| **Permissions** | Public. Anonymous callers may present only the raw 64-hex token; a 24-bit human pass code is refused by `fn_gate_verify` for `anon` so codes are not enumerable. Security/admin (session) may also send a code |
| **Request headers** | `Content-Type: application/json` |
| **Request body** | `{ token: string }` — `lib/validation/gate.ts` `gateVerifyRequestSchema`: trimmed, 1–128 chars, **strict** (extra keys rejected) |
| **Query parameters** | none |
| **Response schema** | `gateVerifyResponseSchema` — discriminated union on `result`: `{ result: "invalid_token", pass: null }` or `{ result: <VERIFY_RESULTS>, pass: { holder_name, department \| null, departure_window: { valid_from, expires_at }, exit_state: "not_exited" \| "exited" \| "returned" } }`. Strict; **no `reason`, no medical data, no document links, no `pass_code`, no `revoked_at`** |
| **Success status** | `200` |
| **Error status** | `400` (`invalid_json`, `invalid_request`), `429` (`rate_limited`), `500` (`internal_error`) |
| **Database effects** | `fn_gate_verify` — read-only classification over `gate_passes` / `gate_verification_logs`; `fn_rate_limit_hit` — upserts one `rate_limit_buckets` row. **Writes no `gate_verification_logs` row**: an anonymous scan has no actor to attribute (D-018) |

Notes: every response is `Cache-Control: no-store`. `VERIFY_RESULTS` is
`valid | not_yet_valid | expired | revoked | already_exited | already_returned`; `invalid_token` is the
fourth state
and is modelled separately because it carries no pass. `staff_rejected` is **not** producible here —
only `fn_gate_record` writes it.

### 2.2 `POST /api/gate/record`

| Attribute | Value |
|---|---|
| **URL** | `/api/gate/record` |
| **Method** | `POST` |
| **Authentication** | Supabase session required |
| **Permissions** | `profiles.role ∈ { security, admin }`; the route pre-checks to answer 401/403 cleanly, and `fn_gate_record` re-checks as the authority |
| **Request headers** | `Content-Type: application/json` |
| **Request body** | `{ token: string, event: "exit" \| "return" \| "rejection" }` — `gateRecordRequestSchema`, strict |
| **Query parameters** | none |
| **Response schema** | `gateRecordResponseSchema` — `{ result: <GATE_RESULTS> }` only. Strict: the classification never travels with holder detail |
| **Success status** | `200` |
| **Error status** | `400` (`invalid_json`, `invalid_request`), `401` (`unauthenticated`), `403` (`forbidden`), `429` (`rate_limited`), `500` (`internal_error`) |
| **Database effects** | `fn_gate_record` — appends one `gate_verification_logs` row for a resolved pass, and completes the application on a valid return; unknown token → `invalid_token` with **no** row. `fn_rate_limit_hit` — one counter row |

### 2.3 `GET /api/documents/[id]`

| Attribute | Value |
|---|---|
| **URL** | `/api/documents/[id]` |
| **Method** | `GET` |
| **Authentication** | Supabase session required |
| **Permissions** | `admin`, or `student` owning the application, or `faculty`/`hod` whose `department_id` matches the application's |
| **Request headers** | none (cookie session) |
| **Request body** | none |
| **Query parameters** | none |
| **Response schema** | No body — `307` redirect to a signed storage URL valid ≤300 s, with `Cache-Control: no-store` |
| **Success status** | `307` |
| **Error status** | `401` (`unauthenticated`), `404` (`not_found` — unknown id, non-UUID id **and** out-of-scope id all answer identically), `500` (`internal_error`) |
| **Database effects** | reads `medical_documents` + `gate_pass_applications` (service role); **inserts** `audit_logs` row `document.signed_url_issued`; Storage `createSignedUrl` (no object mutation). The audit append happens *before* the redirect and fails closed |

### 2.4 `GET /api/passes/[id]/qr`

| Attribute | Value |
|---|---|
| **URL** | `/api/passes/[id]/qr` |
| **Method** | `GET` |
| **Authentication** | Supabase session required |
| **Permissions** | `student` owning the pass, or `admin`. Gate security does **not** get this route — it consumes the raw token directly |
| **Request headers** | none |
| **Request body** | none |
| **Query parameters** | `format` = `png \| svg` (default `svg`), `download` = `1` (default inline). Unknown values fall back to SVG/inline rather than erroring, so a stale printed link still works — parsed by `parseQrQuery` |
| **Response schema** | Binary. `image/svg+xml` (default) or `image/png` (512 px) + `Content-Disposition: inline \| attachment; filename="mpgi-<code>.<ext>"` |
| **Success status** | `200` |
| **Error status** | `401` (`unauthenticated`), `404` (`not_found` — unknown/out-of-scope/non-UUID), `500` (`internal_error`) |
| **Database effects** | reads `gate_passes` + `gate_pass_applications` (service role); `fn_pass_qr_token` re-derives the raw token under the caller's session (read-only; the secret lives only in `private.app_secrets`) |

### 2.5 `GET /api/health`

| Attribute | Value |
|---|---|
| **URL** | `/api/health` |
| **Method** | `GET` |
| **Authentication** | None |
| **Permissions** | Public |
| **Request headers** | none |
| **Request body** | none |
| **Query parameters** | none |
| **Response schema** | `healthResponseSchema` — `{ status: "ok" }` or `{ status: "unavailable" }`. Strict: no counts, versions or identifiers |
| **Success status** | `200` |
| **Error status** | `503` (database unreachable, or `fn_health()` returns anything but `{ok:true}`) |
| **Database effects** | `fn_health` — read-only |

### 2.6 `GET, POST /api/cron/email-outbox`

| Attribute | Value |
|---|---|
| **URL** | `/api/cron/email-outbox` |
| **Method** | `GET`, `POST` (same handler) |
| **Authentication** | `Authorization: Bearer $CRON_SECRET` (timing-safe; unset secret ⇒ 401) |
| **Permissions** | Cron scheduler / operator with the secret |
| **Request headers** | `authorization: Bearer <CRON_SECRET>` |
| **Request body** | none |
| **Query parameters** | none |
| **Response schema** | `cronEmailOutboxResponseSchema` — `{ processed, sent, failed }` non-negative integers. Strict |
| **Success status** | `200` |
| **Error status** | `401` (`unauthorized`), `500` (`internal_error`), `503` (`email_not_configured`) |
| **Database effects** | reads up to 20 `pending` `email_outbox` rows; **updates** each claimed row (`attempts` compare-and-swap, `sent_at`, `status`); `fn_rate_limit_prune` deletes expired `rate_limit_buckets` rows |

### 2.7 `GET, POST /api/cron/purge-documents`

| Attribute | Value |
|---|---|
| **URL** | `/api/cron/purge-documents` |
| **Method** | `GET`, `POST` (same handler) |
| **Authentication** | `Authorization: Bearer $CRON_SECRET` |
| **Permissions** | Cron scheduler / operator with the secret |
| **Request headers** | `authorization: Bearer <CRON_SECRET>` |
| **Request body** | none |
| **Query parameters** | none |
| **Response schema** | `cronPurgeDocumentsResponseSchema` — `{ removed: int ≥ 0, retentionDays: int > 0 }`. Strict |
| **Success status** | `200` |
| **Error status** | `401` (`unauthorized`), `500` (`internal_error`) |
| **Database effects** | Storage `remove()` for expired objects, then `fn_purge_expired_medical_documents(p_document_ids)` deletes exactly those rows + their audit entries (rows and files cannot drift) |

### 2.8 `GET, POST /api/cron/expire-applications`

| Attribute | Value |
|---|---|
| **URL** | `/api/cron/expire-applications` |
| **Method** | `GET`, `POST` (same handler) |
| **Authentication** | `Authorization: Bearer $CRON_SECRET` (timing-safe; unset secret ⇒ 401) |
| **Permissions** | Vercel cron scheduler / operator with the secret |
| **Request headers** | `authorization: Bearer <CRON_SECRET>` |
| **Request body** | none |
| **Query parameters** | none |
| **Response schema** | `cronExpireApplicationsResponseSchema` — `{ expired: int ≥ 0 }`. Strict |
| **Success status** | `200` |
| **Error status** | `401` (`unauthorized`), `500` (`internal_error`) |
| **Database effects** | `fn_expire_stale_applications` closes open approval steps, sets `status=expired` + `decided_at`, notifies the applicant and writes one append-only audit row per closed request (idempotent; at most 500 rows per call) |

---

## 3. Frontend ↔ backend comparison

The client surface is deliberately thin. **No client component performs a JSON `fetch` of any API
route** — every JSON body is produced for non-browser consumers (cron, machine checks) or consumed
server-side. This section is *checked*, not asserted: `tests/api-consumers.test.ts` scans
`app/**`, `components/**` and `scripts/dev/**` for every `/api/...` literal, resolves each against
`API_ENDPOINTS`, rejects an undocumented query parameter, and fails if a call-site file is missing
from this table.

Browser call sites (all `GET`, no body):

| Consumer | Call | Contract match |
|---|---|---|
| `components/student/qr-pass-card.tsx` | `<img src="/api/passes/${passId}/qr">` | ✅ no query ⇒ SVG inline |
| `components/student/qr-pass-card.tsx` | `?format=png&download=1` (PNG download) | ✅ documented `format` + `download` |
| `components/student/qr-pass-card.tsx` | `?download=1` (SVG download) | ✅ documented `download` |
| `app/student/passes/[id]/page.tsx` | `<img src="/api/passes/${pass.id}/qr">` | ✅ SVG inline |
| `app/student/requests/[id]/page.tsx` | `<a href="/api/documents/${doc.id}">` | ✅ browser follows the 307 |
| `app/approver/requests/[id]/page.tsx` | `<a href="/api/documents/${doc.id}">` | ✅ browser follows the 307 |
| `components/approver/document-preview.tsx` | `<a href="/api/documents/${documentId}">` | ✅ browser follows the 307; the preview re-mints after the five-minute TTL |

Non-browser consumers:

- `scripts/dev/gate-smoke.mjs` — asserts 400 on extra field and invalid JSON, `no-store`, and the
  verify body keys. Matches §2.1.
- `scripts/dev/pass-smoke.mjs` — asserts `image/svg+xml` default, `image/png` for `?format=png`,
  attachment filename, foreign/anon 404/401. Matches §2.4.
- `scripts/dev/approver-smoke.mjs` — asserts 307 + `redirect: manual`, 404 for foreign/unknown.
  Matches §2.3.
- `tests/e2e/api-contract.spec.ts` — process-level HTTP suite for the anonymous paths. Matches
  §2.1/§2.3/§2.4/§2.5/§2.6/§2.7.

`scripts/dev/interaction-audit.mjs` mentions `/api/` only to *skip* such links
(`href.startsWith("/api/")`), so it is not a consumer and the scanner ignores it.

Server-side domain consumers (typed, not HTTP — hence no wire duplication):

| Consumer | Call | Why not HTTP |
|---|---|---|
| `app/verify/page.tsx` | `verifyGatePass(supabase, token)` | Same server runtime; the page renders the typed `GateVerification` directly. The HTTP endpoint exists for external checks, and both share `gateVerifyResponseBody`'s source fields |
| `lib/gate/record.ts` via `recordGateEvent` server action | `fn_gate_record` | Server action, not a route; the route and the action call the same function |

**Consequence:** a wire-shape drift cannot break a UI, and a UI refactor cannot silently change the
documented API. The remaining risk is the opposite direction — a handler change breaking cron/smoke
consumers — which is why the handler tests assert bodies, not just statuses.

---

## 4. Failure-class matrix

`tests/api-contract.test.ts` (schemas, 39 tests) and `tests/api-handlers.test.ts` (handlers, 52
tests) cover the eleven required classes. Every class is asserted at **both** levels where a level
applies: the schema must reject it, and the handler must answer with the documented status *before*
doing work.

| # | Failure class | Schema test | Handler test |
|---|---|---|---|
| 1 | Missing fields | `gate verify/record request contract` (`{}`, missing `event`) | 400 `invalid_request`, `recordGateEvent`/`verifyGatePass` not called |
| 2 | Extra fields | verify/record strict schemas; response: leaked `reason`/`holder_email` rejected | 400 `invalid_request` for `{token, reason}` |
| 3 | Incorrect field types | numeric token, array body, string body, non-object JSON | 400 `invalid_request` |
| 4 | Null values | `{token:null}`, `{event:null}`, `departure_window:null` | 400 `invalid_request` |
| 5 | Empty strings | `""`, `"   "` (trim ⇒ empty) | 400 `invalid_request` |
| 6 | Invalid enum values | `event:"entry"`, `"EXIT"`, `exit_state:"outside"`, `result:"staff_rejected"` on verify | 400 `invalid_request` |
| 7 | Incorrect identifiers | non-UUID path param; `UUID_PATTERN` unit-pinned | 404 `not_found` with **no session read** (documents + QR) |
| 8 | Expired sessions | `{user: null}` shape | 401 `unauthenticated` on record/documents/QR |
| 9 | Unauthorized requests | role enum vocabulary | 403 `forbidden` (record: student/missing profile); 404 (documents/QR: security, foreign approver, foreign student); 401 for cron without/with wrong secret |
| 10 | Unexpected response formats | response schemas reject wrong shape, extra keys, `invalid_token` with a pass, health `{status:"degraded"}`, negative cron counts | domain returning `{result:"valid", pass:null}` ⇒ 500 `internal_error`, never a half-filled 200; health RPC payload `true`/`{ok:"true"}`/`[]` ⇒ 503 |
| 11 | Large payloads | 1 MB token rejected by schema | 400 `invalid_request` for a 2 MB token on both gate endpoints; never reaches the DB |

Additional assertions beyond the required eleven:

- **Leak guards** — verify 500 body must not contain the thrown DB text; documents/QR 500 must not
  contain storage/provider text; health never reports counts.
- **404 indistinguishability** — unknown id and out-of-scope id must return byte-identical bodies.
- **Audit fail-closed** — if the `audit_logs` insert fails, no `Location` header is emitted.
- **Cron semantics** — outbox claims with a compare-and-swap (only one sender per row), counts a
  provider failure as `failed` while leaving the row retryable, 500 when the outbox read fails.
- **Registration completeness** — every `app/api/**/route.ts` on disk has a registry entry, and every
  registry entry has a file; each declared method is actually exported.

---

## 5. Type / validation synchronization

The project has no generated OpenAPI client; synchronization is enforced by construction:

| Concern | Mechanism | Fails how |
|---|---|---|
| Domain → wire field names | `gateVerifyResponseBody` / `gateRecordResponseBody` map `camelCase` domain objects to `snake_case` wire keys once | Contract test asserts exact key set; adding `pass_code` back fails `drops the pass code…` |
| Domain field coverage | `tests/api-types-sync.test.ts` maps every `GatePassSummary` / `GatePassRecordSummary` field to a wire key or to an explicit `OMITTED_FROM_WIRE` list, using `satisfies Record<keyof <WireShape>, …>` | **`npm run typecheck`** fails when a new domain field is neither serialized nor documented as omitted — no silent skip |
| Consumer call sites | `tests/api-consumers.test.ts` scans `app/**`, `components/**`, `scripts/dev/**` for `/api/...` literals and resolves them (and their query parameters) against `API_ENDPOINTS` | An undocumented endpoint or query parameter, or a call-site file missing from §3, fails |
| Endpoint docs | `tests/api-consumers.test.ts` requires one §2 heading per registry entry with all eleven attribute rows and the exact declared status codes | A new endpoint, a renamed attribute or an undocumented status fails |
| Handler → wire shape | `NextResponse.json(serializer(...))`; no inline object literals, no `as` casts | Typecheck: serializer return type is the schema's inferred type |
| Error codes | `jsonError(status, ApiErrorCode, …)` | Typecheck rejects an undocumented code; `apiErrorSchema` rejects it at runtime |
| Request validation | one Zod schema per endpoint in `lib/validation/gate.ts`, strict | Schema + handler tests |
| DB vocabulary | `GATE_RESULTS` equals `pg_enum('verification_result')`; `VERIFY_RESULTS ⊂ GATE_RESULTS` minus `staff_rejected` | `database vocabulary stays synchronized` queries `pg_enum`; a new enum label fails the test |
| Path params | `UUID_PATTERN` in the contract module (previously duplicated in two handlers) | Non-UUID ⇒ 404; a permissive pattern fails both id tests |
| QR query | `parseQrQuery` (previously inline `searchParams.get` twice per request) | `QR query contract` blocks |

**Deliberate asymmetries** (documented, not bugs — do not "fix" them):

1. Verify's wire payload omits `pass_code` and `revoked_at`, which the internal `GatePassSummary`
   carries. Broadening an anonymous surface is a contract change requiring a decision record.
2. `staff_rejected` exists in the DB enum and on the record surface, but verify cannot produce it.
3. Route handlers answer 400/401/403/404/429/500/503 only. `409 conflict` and `422 validation_failed`
   belong to Server Actions (typed results, `API.md` §1–§2) and are never emitted over HTTP JSON.

---

## 6. Mismatches found and fixed

| # | Mismatch | Layer | Fix |
|---|---|---|---|
| 1 | No machine-checkable contract existed; handlers built inline object literals, so wire shape was only pinned by prose and smoke scripts | contract | Added `lib/api/contracts.ts` (schemas, serializers, endpoint registry) and `tests/api-contract.test.ts` |
| 2 | `verifyGatePass`'s result schema accepted `staff_rejected`, which `fn_gate_verify` can never return, while the verify handler's documented union excluded it — two vocabularies for one function | domain type | `lib/gate/results.ts` now exports `VERIFY_RESULTS` + `VerifyGateResult`; `lib/gate/verify.ts` uses them |
| 3 | `jsonError` accepted any `string` code, so a handler typo became an undocumented error code | error envelope | `ApiErrorCode` union; typecheck enforces membership |
| 4 | `UUID_PATTERN` and a local `jsonError` were duplicated in `app/api/documents/[id]` and `app/api/passes/[id]/qr` | shared primitive | Both import the single definitions |
| 5 | QR query parsing was written inline (`new URL(...).searchParams.get` twice) and undocumented | shared primitive | `parseQrQuery` with a unit-pinned fallback contract |
| 6 | Cron handlers built their own error bodies instead of the documented envelope | error envelope | Both use `jsonError` (`unauthorized`, `email_not_configured`, `internal_error`) |
| 7 | Cron/health success bodies were untyped object literals | contract | Typed `HealthResponseBody` / `Cron*ResponseBody` constants |
| 8 | `API.md` §1 listed `409 conflict` / `422 validation_failed` as HTTP envelope codes — those are Server Action semantics and no route handler emits them | documentation | §1 now lists the real route-handler codes |
| 9 | `API.md` §3 said gate record has a "per-actor rate limit"; the code limits per source IP (`callerFingerprint`) | documentation | §3 corrected to per-IP |

Red→green evidence for the guards themselves (mutations applied, tests run, reverted):

```
# 1. leak pass_code onto the verify wire
× drops the pass code and revocation timestamp from the anonymous surface
× returns the documented classification for a valid pass
      Tests  2 failed | 89 passed (91)

# 2. relax UUID_PATTERN to /.*/
× answers a non-UUID id with 404 without reading the session   (documents)
× answers a non-UUID id with 404 without reading the session   (QR)
      Tests  2 failed | 50 passed (52)
```

---

## 7. Verification gaps — closed 2026-12-05

The three gaps this section previously listed are now covered. Each closure is a real test against
the thing that was missing, not a prose assertion.

| Gap | Closure | Evidence |
|---|---|---|
| No process-level HTTP test | `tests/e2e/api-contract.spec.ts` (14 tests) drives a running `next dev` through Playwright's `request` fixture: real routing, dynamic segments, method dispatch, Next's JSON parser, response headers. Anonymous only, so it needs no seeded session. Run with `npm run test:http` (the `api` Playwright project) or as part of `npm run test:e2e`. | 14 passed (36.7s) |
| `vercel.json` schedules unverified | `tests/cron-schedule.test.ts` (5 tests) pins the schedule file ↔ `API_ENDPOINTS` ↔ route files in both directions, checks every expression parses inside standard cron ranges, and asserts the Hobby one-run-per-day limit. | 9 passed (with the rate-limit suite) |
| Rate limiting mocked | `tests/rate-limit.integration.test.ts` (4 tests) runs the real `isRateLimited` → `fn_rate_limit_hit` → Postgres path: exactly 120 allowed then denied, persisted counter (proving the fail-open path was not taken), distinct-caller isolation, hashed bucket keys, and stale-window pruning. | 4 passed |
| Frontend/consumer comparison was prose only | `tests/api-consumers.test.ts` re-derives every call site from the source and fails on an undocumented endpoint, query key, or missing §3 row; it also checks §2 headings and status codes against the registry. It immediately caught a missing `app/student/requests/[id]/page.tsx` row and a stray "`400` none" in §2.3. | see §8 |
| Domain type ↔ wire schema drift | `tests/api-types-sync.test.ts` (9 tests) makes an unmapped domain field a **typecheck** failure and pins the serializer's emitted key set to the Zod `.shape`. | see §8 |

### What the process-level suite actually asserts

- `/api/health` → `200 {status:"ok"}`, `Cache-Control: no-store`, `POST` → `405`.
- Non-UUID document/QR ids → `404` **without a session**, while a well-formed UUID → `401`: routing
  and the documented ordering are observable over HTTP for the first time.
- `/api/gate/verify` → `400 invalid_json` for a malformed body, `400 invalid_request` for a wrong
  type, unknown field, and a 5,000-character probe, and `200 {result:"invalid_token", pass:null}` for
  a well-formed unknown token with no `pass_code` anywhere in the body.
- Both cron routes → `401 unauthorized` with a missing or wrong `Bearer` secret.

### Residual, and why it is acceptable

- **Session-bearing success paths are not anonymous-testable.** `GET /api/documents/[id]` (307),
  `GET /api/passes/[id]/qr` (SVG/PNG) and `POST /api/gate/record` (200) need a Supabase cookie
  session. They stay covered by `tests/api-handlers.test.ts` (mock-injected session) and by the UI
  E2E flows that exercise the same routes through the pages.
- **Cron success bodies are not asserted over HTTP.** `.env.local` has no `CRON_SECRET` or Resend
  key, so the process-level assertion is the 401 path. The 200 outbox/purge bodies are handler-tested
  (`CronEmailOutboxResponseBody`, `CronPurgeDocumentsResponseBody`).
- **The signed-URL redirect is not followed.** The documents handler's 307 `Location` is asserted at
  the handler level; the HTTP suite stops at the status.
- **No OpenAPI document.** The registry remains the contract. Exporting OpenAPI is only worth doing
  when a consumer outside this repo appears.
- **Opt-in cost.** `npm run test:http` needs the local Supabase stack and a Next server, so it is not
  part of `npm test` (plain Vitest) — it runs under `npm run test:e2e`, which starts the server when
  one is not already listening.

Red → green for the live rate-limit suite (mutation applied, run, reverted — `lib/rate-limit.ts`):

```
# `return data !== true;` → `return false;`  (limiter never reports "limited")
× allows exactly the configured number of hits, then denies the next
× keeps distinct callers in separate buckets
      Tests  2 failed | 2 passed (4)          (after revert: 4 passed)
```
