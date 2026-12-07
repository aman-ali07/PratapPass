# API — PratapPass

Status: **implemented** (T-01 → T-15). This file remains the contract; where it and the code
disagree, `DATABASE.md` and the implementation are authoritative.

Two mutation surfaces, one rule behind both: **Zod-validated input at the boundary + Postgres
functions as workflow authority** (see `DATABASE.md` §5). Client code never updates workflow state
directly.

## 1. Transport conventions

- **Server Actions** (`'use server'`) for application mutations driven by forms/dashboard UIs —
  typed domain objects in, typed result out (`{ ok: true, data } | { ok: false, error: { code, message, details? } }`).
- **Route handlers** (`app/api/**`) for operations that are not form mutations: QR image serving,
  signed-URL redirect, gate verification endpoints.
- Sessions: Supabase Auth cookie session via `@supabase/ssr`; every action/handler re-reads the
  user and role server-side (`profiles.role`); nothing operates on a client-supplied role/token.
- HTTP error envelope (route handlers): `{ error: { code, message } }` with
  `400 invalid_json · 400 invalid_request · 401 unauthenticated · 401 unauthorized (cron secret) ·
  403 forbidden · 404 not_found · 429 rate_limited · 500 internal_error ·
  503 email_not_configured (cron)`. The union is owned by `lib/api/contracts.ts` and the only
  producer is `lib/api/json-error.ts`. Server Actions never emit this envelope — they use the typed
  result shape above (`409 conflict` / `422 validation_failed` are Server Action semantics), with
  messages user-appropriate and details carrying field-level errors.
- The machine-checkable version of this contract — every endpoint's method, auth, permissions,
  headers, body, query parameters, response schema, success/error statuses and database effects,
  plus the failure-class matrix — is `API_CONTRACT.md`, enforced by `tests/api-contract.test.ts` and
  `tests/api-handlers.test.ts`.

## 2. Server Actions (internal mutations)

| Action | Actor | Input | Guarantees |
|---|---|---|---|
| `signUpStudent` | guest | roll number, email, password | roll format/prefix rule (KI-001); always role `student`; staff cannot self-grant |
| `signIn` | guest | email, password | session-issued; honors validated `?next=` intra-site path |
| `signOutAction` | any authenticated | — (none) | clears session cookies; failure surfaced via `/login?signout=failed` |
| `submitApplicationAction(prevState, formData)` | student | reason, departure/return (UTC ISO converted client-side), explanation, document file — **required only when the effective rule demands one** (PDF/JPG/PNG ≤4 MB) | reads `fn_rule_for_reason(reason)` for the caller's department and enforces its `requires_medical_document`; server-mediated upload (D-016): magic bytes are the content-type authority (declared/sniffed mismatch rejected), service-role bucket write to the final `{application_id}/{uuid}.{ext}` path, then `fn_submit_application` under the real session with a server-allocated application id (0008); the stored document is labelled by reason (medical vs "Supporting document"); a failed submit removes the uploaded object; audit + notifications |
| `answerAdditionalInfoAction(prevState, formData)` | student | application id, answer ≤ 2000 chars (trimmed) | only while `additional_info_required` (re-checked in `fn_provide_info`); back to `under_review` with step resumed; audit + notify approver |
| `decideApplicationAction(prevState, formData)` | faculty/hod | applicationId (uuid), `action` ∈ `approve \| reject \| request_info`, conditional remarks (required non-empty on reject/request_info, ≤1000) | Postgres `fn_decide_application` enforces chain order & scope (decision panel renders only when the reachable pending step matches the viewer — no dead buttons); immutable history; notifications; stale state (`not awaiting a decision…` / `no pending step`) surfaces as a re-sync banner, not a retry error |
| `markNotificationsReadAction()` | user | — (all own unread) | RLS column-grant `UPDATE (read_at)` own unread rows only; failure surfaced via dashboard banner |
| `recordGateEvent(tokenOrCode, { exit \| return })` | security | token/human pass code | `fn_gate_record`: classification, dedupe, completion |
| `createDepartmentAction(prevState, formData)` | admin | name (2–80), code (2–12; normalized uppercase) | Zod boundary + `fn_admin_create_department`; audit `admin.department_created`; success state resets the form (list revalidated) |
| `updateDepartmentAction(prevState, formData)` | admin | departmentId (uuid shape), name, code | Zod boundary + `fn_admin_update_department`; audit `admin.department_updated`; success state, list + detail revalidated |
| `deleteDepartmentAction(prevState, formData)` | admin | departmentId (uuid shape) | `fn_admin_delete_department`; refuses with the exact profile/application/step/rule counts while referenced; audit `admin.department_deleted`; success redirects to `/admin/departments?notice=deleted` |
| `createUserAction(prevState, formData)` | admin | fullName (2–80), email, role, departmentId, rollNumber (students), designation (staff) | Zod boundary + service-role `auth.admin.createUser` (16-char generated password, `email_confirm`) then `fn_admin_create_user` under the admin session; a failed profile step rolls the fresh account back; success returns the one-time password once (never stored/logged/audited); audit `admin.user_created` |
| `updateUserAction(prevState, formData)` | admin | userId (uuid shape), fullName, role, departmentId, rollNumber, designation | Zod boundary + `fn_admin_update_user`: advisory-lock + admin re-check, self-role and final-admin refusals, approver pending-step and student in-flight guards; audit `admin.user_updated` (previous/new role + department only) |
| `resetUserPasswordAction(prevState, formData)` | admin | userId (uuid shape) | admin pre-check, target lookup via `fn_admin_list_users` (**refuses a deactivated account**), `fn_admin_revoke_sessions` **before** the credential changes, GoTrue `updateUserById`, then `fn_admin_record_password_reset`; returns the new one-time password once. If only the audit write fails, the password is still returned with an explicit warning (never silently lock the user out). Revocation runs first so a failed revoke cannot leave a freshly reset password with live sessions |
| `setUserActiveAction(prevState, formData)` | admin | userId (uuid shape), active (boolean) | Zod boundary; self-deactivation refused; GoTrue ban applied **first** (`ban_duration: "876000h"` to disable, `"none"` to restore) so a database failure is rolled back rather than leaving a disabled profile that can still sign in; then `fn_admin_set_user_active` (refuses the last active administrator, audits `admin.user_activated|deactivated`); both pages revalidated |
| `createRuleAction(prevState, formData)` | admin | departmentId (uuid shape), reason ∈ `medical \| personal \| emergency \| other`, chain (one of the four supported presets), requiresMedicalDocument (checkbox), passValidityHours (1–720) | Zod boundary (incl. emergency ⇒ `hod` only) + `fn_admin_create_rule`; the database re-validates chain shape, department existence, and the duplicate `(department, reason)` key; audit `admin.rule_created`; success state resets the form |
| `updateRuleAction(prevState, formData)` | admin | ruleId (uuid shape), chain, requiresMedicalDocument, passValidityHours | Zod boundary + `fn_admin_update_rule`; the stored `(department, reason)` key is authoritative — the action never sends it, so a rule cannot be moved between scopes; audit `admin.rule_updated` (previous + new chain); emergency cannot be edited away from `["hod"]` |
| `deleteRuleAction(prevState, formData)` | admin | ruleId (uuid shape) | `fn_admin_delete_rule`; **global defaults refuse** (edit instead), overrides delete and revert that department to the global rule; audit `admin.rule_deleted`; success redirects to `/admin/rules?notice=deleted` |
| `purgeDocumentsAction()` | admin | — (uses the configured retention period) | `requireAdmin` first, then the service-role storage client (never constructed for a non-admin); deletes exactly the expired documents it previewed, passes their ids to `fn_purge_expired_medical_documents` so rows and objects cannot drift (`0027`), and reports the count; the RPC re-checks the admin role and still applies the retention predicate |

## 3. Route handlers (public-facing/programmatic)

| Endpoint | Method | Auth | Request | Response |
|---|---|---|---|---|
| `/api/passes/[id]/qr` | GET | student owner / admin | — | QR encoding `{SITE}/verify?token=…`; SVG default, `?format=png` (512 px, raster for downloads/machine checks), `?download=1` → attachment; `Cache-Control: no-store` (the QR **is** the credential); raw token re-derived by `fn_pass_qr_token` under the caller's session; unknown **and out-of-scope ids return the same 404**; anonymous → 401 envelope |
| `/api/documents/[id]` | GET | student owner, scoped approver, admin | — | `307` to short-lived signed URL (≤5 min) **after** audit append `document.signed_url_issued`; unknown **and out-of-scope ids return the same 404** (no existence oracle); audit failure fails closed (no URL is handed out); `Cache-Control: no-store` on the redirect |
| `/api/gate/verify` | POST | none (token is the credential) | `{ token }` | read-only classification `{ result, pass: { holder_name, department, departure_window: { valid_from, expires_at }, exit_state } or null }` — **no reason, no medical data, no doc links**. Anonymous callers: raw 64-hex token only (pass codes refused — 24-bit); security/admin may also send a code. Per-IP rate limit (`429`), `Cache-Control: no-store` |
| `/api/gate/record` | POST | security/admin | `{ token, event: "exit" \| "return" \| "rejection" }` | `{ result }`; appends one `gate_verification_logs` row (unknown token → `invalid_token`, no row); 401 anonymous / 403 other roles; per-IP rate limit (`429`, 120 req/min per source, same policy as verify); `Cache-Control: no-store` |
| `/api/health` | GET | none | — | readiness probe: `{ status: "ok" }` `200`, or `{ status: "unavailable" }` `503` when the database is unreachable or `fn_health()` returns anything but `{ok:true}`; reports no counts, versions or identifiers; `Cache-Control: no-store` |
| `/api/cron/email-outbox` | GET, POST | `Authorization: Bearer $CRON_SECRET` (timing-safe; unset secret ⇒ `401`) | — | drains up to 20 `pending` outbox rows through Resend: claims each row with an `attempts` compare-and-swap (one sender per row), marks `sent` on success, retries to `MAX_ATTEMPTS=5` then `failed`; `200 { processed, sent, failed }`; `503` when `RESEND_API_KEY` is unset; `500` on an unexpected failure |
| `/api/cron/purge-documents` | GET, POST | same cron secret | — | runs `fn_purge_expired_medical_documents` (default 365 days) with `p_document_ids` = the ids whose Storage objects it just deleted, so rows and files cannot drift; `200 { removed, retentionDays }`; `401`/`500` |

`/verify` itself is a **public server-rendered page** (reads `?token=`, calls the read-only
`fn_gate_verify`) — the QR encodes the page URL, so scanning requires no native app. Holder, pass
code, department, validity window and exit state render for anyone holding the token (the token is
the credential); reason/document/health data never does. Security/admin additionally get the
code-entry form and, once a pass resolves, exit/return/rejection recording actions (server action →
`fn_gate_record`). The page sends `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and
`X-Robots-Tag: noindex` (`next.config.ts`).

## 4. Reads

Page reads go through Server Components with the anon-key server client (RLS applies; service-role
module never used for student/approver listings). Search/filter params (student, department, date
range, reason, status) are server-side, index-backed (`DATABASE.md` §2 indexes).

Aggregations PostgREST cannot express (`GROUP BY`) go through admin-only, read-only SECURITY DEFINER
RPCs (0016, T-13) — they return metrics only and never write (a dashboard view is not an auditable
event; the log records mutations and document access):

| RPC | Returns | Notes |
|---|---|---|
| `fn_admin_analytics()` | one row: total / pending / approved / rejected / approval rate / avg processing seconds / overdue | `pending` = submitted + under_review + additional_info_required; `approved` includes completed; rate is NULL until a decision exists |
| `fn_admin_analytics_breakdown()` | rows tagged `reason` or `department` with the same status buckets | one round trip for both tables; department is the submit-time snapshot |
| `fn_admin_list_audit(p_actor_id?, p_system_actor?, p_action?, p_from?, p_to?, p_limit?, p_offset?)` | audit rows + `total_count`, newest first | `p_action` is a **literal prefix** (`%`/`_` are not wildcards); `p_system_actor` selects NULL-actor rows; limit clamped 1–200 |
| `fn_admin_audit_actors()` | actors present in the log + entry counts (plus the system pseudo-actor) | backs the actor filter options |

Student-facing rule lookups (0020) are `SECURITY DEFINER` and caller-scoped, because
`approval_rules` is admin-only under RLS. They return the effective rule for the caller's own
department (department override → global default, the same order `fn_submit_application` uses) and
**never** the approval chain:

| RPC | Returns | Notes |
|---|---|---|
| `fn_rule_for_reason(p_reason)` | at most one row: `requires_medical_document`, `pass_validity_hours` | 0 rows when the reason has no configured rule — the apply form warns instead of guessing; backs the conditional file input |
| `fn_student_rules()` | one row per `gate_reason` describing the caller's effective rule | single round trip for `/student/apply`; EXECUTE revoked from anon |

## 5. Error & edge rules

- Validation failures return **field-level** errors; unknown/extra fields are rejected, not ignored.
- Stale decisions (another approver acted while the form was open) surface as `409 conflict` /
  re-synced state — never a silent overwrite.
- File rejections enumerate concrete reasons (type/size/count).
- Rate limiting is **implemented** (`0021` + `0026`): a fixed-window Postgres counter keyed
  `<route>:<fingerprint>`, called through the service role from `lib/rate-limit.ts` only. It covers
  sign-in, password reset/forgot, student sign-up, gate verify and gate record. `/api/gate/verify`
  and `/api/gate/record` return `429` **before** touching the workflow; the public `/verify` page
  relies on the token being unguessable (256-bit) rather than a limiter. The limiter **fails open**
  if Postgres is unreachable (the database is required by every protected flow anyway) — noted in
  `KNOWN_ISSUES.md`.
- Logging is `console.error` with identifiers/messages only — never tokens, passwords, emails or
  document contents. There is no log aggregator yet (`KI-002` deployment gap).
- Audit trail: `SE-1..AD-5` audit events (`DATABASE.md` §2 `audit_logs`) emitted on submissions,
  document URL issuance, decisions, gate events, staff/admin mutations.
