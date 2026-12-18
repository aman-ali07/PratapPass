# ROLE_PERMISSION_MATRIX — PratapPass

Status: **verified locally** against the seeded stack (`supabase start` + `npm run dev`).
Authorization is enforced in Postgres; the browser hides what a role cannot use, but every denial
below was exercised **server-side** (SQL under a role-switched session, route handler contract, or a
real authenticated HTTP request). Evidence commands and results are in §9.

Scope: the roles implemented when this matrix was authored (`student`, `faculty`, `hod`, `security`,
`admin`), the seven identity states from the QA brief, all 25 pages, 8 route handlers, the 13 public
tables, and the `SECURITY DEFINER` function surface. **The `warden` role (S-02, 2026-12-08) was added
after this matrix and is covered in §2.1 rather than being retrofitted into every table.**

---

## 1. Enforcement model (three layers, one authority)

| Layer | What it decides | Can it be bypassed by the client? |
|---|---|---|
| Middleware | session vs anonymous, auth-route bounce | No — it only gates; it never grants |
| Server components / route handlers | UX redirect, explicit scope check before minting a signed URL | No — every check re-reads `profiles` server-side |
| **Postgres (RLS + `SECURITY DEFINER`)** | **which rows and which operations** | **No — the database is the authority** |

Identity is always `auth.uid()` → `public.profiles.id`. No request body, URL segment, header, or
client store is trusted for role, department, ownership, or account status. `get_user_role()` is the
single role oracle used by RLS and by every workflow function.

Account status is part of authorization, not just authentication: migration `0037` makes
`get_user_role()` return `NULL` when `profiles.is_active = false`, so a JWT minted before a
suspension stops authorizing on the next request instead of at token expiry.

---

## 2. Roles

| Role | Portal | Job in the system |
|---|---|---|
| `student` | `/student` | submit applications, answer information requests, view own passes, download own medical document |
| `faculty` | `/approver` (+ `/student` for own passes) | decide assigned steps for **own department**; file their own gate-pass applications |
| `hod` | `/approver` (+ `/student` for own passes) | decide HOD steps, see department passes, skip-to-HOD emergency step; file own applications |
| `security` | `/verify` | verify a presented pass and record exit/return; **no browsing** |
| `admin` | `/admin` | users, departments, rules, analytics, audit, documents, sessions — all through guarded RPCs |
| `warden` (0041/0042) | `/approver` (**no** `/student`) | decide a hosteller's `warden` step; read only applications that carry one. Campus-wide (no department), does not file its own requests |

Staff accounts are provisioned by an admin; only students self-register, and registration always
creates `student`. `profiles.role` is not client-writable.

### 2.1 Warden scope (S-02)

The warden is not a variant of HOD: it is scoped by **the presence of a warden step on the
application**, not by department, and it is deliberately excluded from the applicant surface.

| Surface | Warden result | How it is enforced |
|---|---|---|
| `/approver/requests`, `/approver/requests/[id]`, `/approver/history` | ✅ same pages as faculty/HOD | page guard via `isReviewerRole`; rows come from RLS |
| `/student*` (dashboard, apply, requests, passes) | ↪ `/approver/requests` | `landingPathForRole` + applicant-role check; the "Request a gate pass" CTA is hidden because a warden does not file |
| Other roles' applications | — (0 rows) | `*_select_warden_step` policies require `fn_application_has_warden_step(id)` |
| Hosteller application with a warden step | ✅ read + decide, **including the medical document** via `/api/documents/[id]` (audited, ≤5 min) | `approval_steps`/`approval_actions`/`documents` warden policies + the handler's own scope check |
| Decision on a warden step | ✅ as warden; the applicant's **HOD may also decide it**; faculty may not (`warden or the HOD`) | `fn_decide_application` |
| Emergency hosteller request | — (never reaches a warden) | emergency chain is pinned to `["hod"]` |

Verified by `tests/authorization-matrix.test.ts`: role resolves from the session (6 roles), a
hosteller submit yields a `warden` step, a warden reads an application carrying a warden step and
**not** a day-scholar one, and faculty are refused on a warden step while the HOD succeeds. The
`/student*` redirect and the hidden CTA are code-path facts (page guards), exercised through the
role-aware landing helper and the seeded warden login rather than a browser click-through.

---

## 3. Identity states (QA brief, 1–7)

| # | State | How it is represented | Effective role | Result |
|---|---|---|---|---|
| 1 | Unauthenticated | no session / `auth.uid()` NULL | none | public pages and token-gated verify only; 0 rows, 401 on protected handlers |
| 2 | Normal user | own session | own role | own rows / department scope exactly as §4–§6 |
| 3 | Different normal user | another student's session | own role | 0 rows on the first student's records; id swaps return 404 |
| 4 | Admin | admin session | `admin` | all reads; writes only via admin functions; append-only history still immutable |
| 5 | Restricted / suspended | `profiles.is_active = false` (+ GoTrue ban) | **NULL** | every workflow and department read returns 0 rows, every workflow/admin function refuses, portal redirects out; only the caller's own profile row and own notifications remain readable by design |
| 6 | Expired session | no valid `sub` claim | none | identical to unauthenticated |
| 7 | Deleted account | no `profiles` row (or GoTrue user gone) | **NULL** | `applicant_eligibility` → `no_profile`; no rows, no function access |

"Suspended" is deliberately not a sixth database role. Deactivation is a status on the existing
role, so reactivation restores the same permissions without re-provisioning.

---

## 4. Page matrix

Legend: ✅ allowed · ↪ server redirect to the caller's own portal · 🔒 sign-in required (→ `/login`)
· — not applicable.

| Page | Anon | Student | Faculty | HOD | Security | Admin |
|---|---|---|---|---|---|---|
| `/` landing | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `/login`, `/register`, `/forgot-password`, `/reset-password` | ✅ | ↪ | ↪ | ↪ | ↪ | ↪ |
| `/verify` (token in query) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `/student` dashboard | 🔒 | ✅ | ✅ own | ✅ own | ↪ `/verify` | ↪ `/admin` |
| `/student/apply` | 🔒 | ✅ if day-scholar; ineligible roles see a refusal panel, no form | ✅ | ✅ | ↪ | ↪ |
| `/student/requests`, `/student/requests/[id]` | 🔒 | ✅ own · 404 foreign | ✅ rows RLS returns (own + dept) · 404 out of scope | ✅ same | ↪ | ↪ |
| `/student/passes`, `/student/passes/[id]` | 🔒 | ✅ own · 404 foreign | ✅ own · 404 foreign | ✅ own · 404 foreign | ↪ | ↪ |
| `/approver/requests`, `/approver/requests/[id]` | 🔒 | ↪ `/student` | ✅ dept | ✅ dept | ↪ | ↪ |
| `/approver/history` | 🔒 | ↪ | ✅ dept | ✅ dept | ↪ | ↪ |
| `/admin` and `/admin/*` (users, users/[id], departments, departments/[id], rules, rules/[id], documents, analytics, audit) | 🔒 | ↪ `/student` | ↪ `/approver/requests` | ↪ `/approver/requests` | ↪ `/verify` | ✅ |

`/verify` is public **by design**: the QR token is the credential, and the page returns only the
holder name, department, pass code, window, and exit state (`KI-028`). It never returns reason text,
medical content, or document links.

Wrong-portal redirects are computed server-side by `lib/auth/landing.ts#landingPathForRole`
(`/approver/requests` for faculty/HOD, `/verify` for security, `/admin` for admin), and every student
page repeats the applicant check before rendering, so security/admin never get the applicant shell
even for one frame.

Faculty and HOD are **dual-surface**: staff are applicants for their own passes (PRD FA-0,
`APPLICANT_ROLES`), so `/student*` renders for them and `/approver*` is their landing portal. The URL
prefix is therefore a layout label, not a tenant boundary — the boundary is RLS row scope. A CSE
faculty member opening `/student/requests/<cse-id>` sees a case they are entitled to read as an
approver, in the applicant layout; a row outside their scope renders *Page not found*. Writes stay
owner-only (`fn_provide_info` refuses a non-owner). Recorded as a residual risk in §10.6.

---

## 5. Route-handler matrix

| Endpoint | Anon | Student | Faculty / HOD | Security | Admin |
|---|---|---|---|---|---|
| `GET /api/health` | ✅ `{ok}` only | ✅ | ✅ | ✅ | ✅ |
| `POST /api/gate/verify` | ✅ token-gated, rate-limited | ✅ | ✅ | ✅ | ✅ |
| `POST /api/gate/record` | 401 | 403 | 403 | ✅ | ✅ |
| `GET /api/passes/[id]/qr` | 401 | ✅ owner · 404 foreign | 404 | 404 | ✅ any |
| `GET /api/documents/[id]` | 401 | 307 owner · 404 foreign | 307 same dept · 404 foreign | 404 | 307 any |
| `GET /api/cron/email-outbox` | 401/403 (no secret) | — | — | — | 401/403 (secret only) |
| `GET /api/cron/purge-documents` | 401/403 (no secret) | — | — | — | 401/403 (secret only) |
| `GET /auth/callback` | ✅ code exchange | ✅ | ✅ | ✅ | ✅ |

Notes that matter for the brief:

- The document route performs its **own** scope check with the service-role client before signing,
  rather than trusting RLS as a side effect (`app/api/documents/[id]/route.ts`). A denied read is
  `404`, identical to an unknown id, so ids cannot be used as an existence oracle.
- Both sensitive routes re-read `profiles.is_active`; a suspended account gets the same
  unauthorized answer as a stranger.
- Cron routes are authorized by `CRON_SECRET`, not by a user role.

---

## 6. Table matrix (13 public tables)

`✅` = row-scoped read permitted · `—` = no rows · write column names the only direct client write.

| Table | Student | Faculty | HOD | Security | Admin | Direct client write |
|---|---|---|---|---|---|---|
| `profiles` | ✅ self | ✅ own dept | ✅ own dept | ✅ self only | ✅ all | `UPDATE(full_name, phone)` own row |
| `departments` | ✅ read | ✅ read | ✅ read | ✅ read | ✅ read | none (admin RPCs only) |
| `approval_rules` | — | — | — | — | ✅ read | none (admin RPCs only) |
| `gate_pass_applications` | ✅ own | ✅ dept | ✅ dept | — | ✅ all | none |
| `approval_steps` | ✅ own | ✅ dept | ✅ dept | — | ✅ all | none |
| `approval_actions` | ✅ own | ✅ dept | ✅ dept | — | ✅ all | none · append-only |
| `gate_passes` | ✅ own | — | ✅ dept | — | ✅ all | none |
| `gate_verification_logs` | — | — | — | — | ✅ all | none · append-only |
| `medical_documents` | ✅ own | ✅ dept | ✅ dept | — | ✅ all | none |
| `notifications` | ✅ own | ✅ own | ✅ own | ✅ own | ✅ own | `UPDATE(read_at)` own row |
| `audit_logs` | — | — | — | — | ✅ all | none · append-only |
| `email_outbox` | — | — | — | — | — | none (service role only) |
| `rate_limit_buckets` | — | — | — | — | — | none (service role only) |

All 13 have RLS enabled. Students fetch only the **effective** approval rule through
`fn_student_rules()` (definer, caller-scoped), never the `approval_rules` table, so chain internals
are not exposed.

Workflow writes do not exist as table privileges. They are `SECURITY DEFINER` functions that derive
the actor from `auth.uid()` and re-validate role, department, step role, and step order:

| Function | Allowed actor | Enforced (not just checked) |
|---|---|---|
| `fn_submit_application` | active applicant: day-scholar student, or faculty/HOD | applicant id from `auth.uid()`; no `student_id` argument; re-checks `private.applicant_eligibility` |
| `fn_decide_application` | active faculty/HOD | own department + assigned active step + status |
| `fn_provide_info` | owning applicant | row ownership inside the function |
| `fn_gate_record` | active security/admin | role check; classification from token |
| `fn_gate_verify` | anyone (token is the credential) | returns no medical/reason data |
| `fn_issue_pass` / `fn_pass_qr_token` | workflow / owner / admin | pass ownership |
| `fn_mark_notifications_read` | any signed-in user | scoped to `auth.uid()` |
| `fn_admin_*` (17 functions) | active admin | `is_admin()` guard inside every function |

---

## 7. Tampering attempts (all refused)

| Attempt | Result |
|---|---|
| Swap the id in `/api/documents/<id>` for another student's document | 404 (`404` not `403`, no existence leak) |
| Swap the id in `/api/passes/<id>/qr` for another student's pass | 404 |
| Open `/admin/users` directly as student / faculty / HOD / security | server redirect to own portal; no console HTML |
| POST `/api/gate/record` as student / faculty / HOD | 403 before any gate write |
| Send `student_id`, `actor_id`, `role`, or `department_id` in a request body | ignored — the function uses `auth.uid()` |
| Call an admin RPC (`fn_admin_list_users`, `fn_admin_update_user`, `fn_admin_set_user_active`, …) as a student | `Only administrators may …` (P0001) |
| Call `fn_decide_application` for another department or out of step order | refused (`another department` / `not the assigned approver`) |
| Call `fn_decide_application` on your own application as a student | refused (`Only faculty or HOD`) |
| Answer another student's information request via `fn_provide_info` | refused (`Only the owning applicant`) |
| `UPDATE profiles SET role='admin'` from PostgREST | column privilege denied; `role`/`is_active` are not grantable |
| `UPDATE/DELETE` on `approval_actions`, `audit_logs`, `gate_verification_logs` — including as admin | no grant, no policy; append-only triggers also refuse |
| Insert an application, pass, or document row directly | no table INSERT grant |
| Mark another user's notification read | function scopes to `auth.uid()`; policy is own-row |
| Reuse a pre-suspension JWT after `is_active = false` | role resolves NULL → 0 rows, function guards refuse, portals redirect |
| Present an expired/empty session cookie | treated as anonymous (401 / 0 rows) |

---

## 8. Defects found and fixed

### AUTH-01 — a deactivated account kept full role access until JWT expiry (fixed)

**Severity: high.** `fn_admin_set_user_active` set `profiles.is_active = false` and banned the
account in GoTrue. That stopped a **new** login, but `get_user_role()` read `profiles.role`
regardless of status, so a session minted before deactivation continued to read department records,
decide applications, record gate events, and open the admin console until the access token expired.
Reproduced in `tests/authorization-matrix.test.ts` (suspended student read 41 applications;
suspended faculty decided; suspended security recorded; suspended admin opened the console).

**Fix (migration `0037_deactivated_accounts_denied.sql`):**

- `get_user_role()` returns the role **only** while `is_active` is true, so every RLS policy and
  every function that derives the actor from it denies immediately. (The two own-row policies —
  `profiles_select_self`, `notifications_select_own` — still show the caller their own row; that is
  their own data, not another role's scope.)
- `private.applicant_eligibility()` reports `'inactive'`, and `fn_submit_application()` raises
  `This account has been deactivated — contact the administration` instead of treating the account
  as eligible.
- Server boundaries re-check the same fact: `app/api/documents/[id]/route.ts`,
  `app/api/passes/[id]/qr/route.ts`, `app/api/gate/record/route.ts`, `app/verify/actions.ts`, and
  `lib/auth/require-admin.ts`.

Reactivation is the inverse: restoring `is_active` restores the role on the next request. No token
or session has to be revoked first.

### AUTH-02 — NULL-propagating guards could skip a denial (fixed)

While fixing AUTH-01, three workflow guards and the admin predicate were found to be unsafe for a
`NULL` role:

- `if v_role not in ('faculty','hod')` → `NULL not in (...)` is `NULL`, so the branch is skipped.
- `if not is_admin()` → `NOT NULL` is `NULL`, so the branch is skipped.

A deactivated account (role `NULL`) would therefore have slipped past `fn_decide_application`,
`fn_gate_record`, `fn_provide_info`, and had `is_admin()` return `NULL` to callers that assumed a
boolean. Migration `0037` rewrites those functions with an explicit `v_role is null or …` and makes
`is_admin()` return `coalesce(…, false)`. This is a fail-closed change: a missing role can never be
mistaken for permission.

No other authorization defect was found. The remaining open items are accepted risks, not bypasses
(§10).

---

## 9. Evidence

All commands were run in this session against the seeded local stack.

| Check | Command | Result |
|---|---|---|
| Authorization matrix (61 cases) | `npx vitest run tests/authorization-matrix.test.ts` | **61 passed** (re-run at `9873b8f`, 19.2 s) |
| Handler contracts + matrix | `npx vitest run tests/api-handlers.test.ts tests/authorization-matrix.test.ts` | **115 passed** |
| Anonymous HTTP contracts | `npm run test:http` | **14 passed** (1.6 m) |
| Authenticated HTTP ID-swap / console / role surface | `npx playwright test tests/e2e/authorization.spec.ts --project=chromium` | **5 passed** (extended faculty case, 2.1 m on a warm server) |
| Full unit suite | `npm test` | **274 passed / 0 failed** (20 files, post-merge run). The T-23 run recorded 3 failures in `tests/api-types-sync.test.ts`; that file is tracked and its `WIRE_TO_DOMAIN` map omitted `department`, repaired during T-24 |
| Type check | `npm run typecheck` | **0 errors** |
| Lint | `npm run lint` | 0 errors, 3 warnings (`scripts/dev/interaction-audit.mjs`, pre-existing) |

The 61-case matrix covers, per identity: identity resolution (5 roles, expired, deleted,
suspended), anonymous reads/execution across all 11 client-readable tables, the role × table read
matrix on fixed seed ids, direct-write defense, RPC escalation, record-id and body tampering, and the
suspended/deleted account workflows. It asserts **row counts and named Postgres errors**, so a
policy that silently widens shows up as a failure.

`tests/e2e/authorization.spec.ts` is the live-HTTP proof: a real signed-in browser calls the
handlers with its own cookie jar and attempts another user's document, another user's pass QR, the
gate endpoint, and the admin console by URL. Five sessions run the whole ladder — anonymous,
student A (positive control: own pass QR is `200`), student B in another department, faculty,
security, then admin after a sign-out. Every negative case is paired with a positive one so it
cannot pass vacuously, and the console assertions read the rendered body for an admin-only string,
so "redirected" and "no data leaked" are checked separately.

The faculty case pins the **merged** contract: `/admin/users` bounces to `/approver/requests` and the
gate endpoint is `403`, but `/student` is now a legitimate landing page for a staff applicant (PRD
FA-0 / T-25) and renders their own empty dashboard. The same session backs the §4 staff-applicant
cells: `/student/apply` renders the form (not the residency refusal panel), `/student/passes` opens,
a foreign-department application (`ECE_APPLICATION`) renders *Page not found*, and the CSE case the
caller may read as an approver renders as *Medical gate pass* — the RLS-scope behaviour pinned
rather than merely described. The DB layer behind those columns was read back too:
`private.eligibility_of` returns `eligible` for `faculty`/`hod` regardless of residency and gates a
student on `residency = 'day_scholar'`, while `fn_submit_application` derives the applicant from
`auth.uid()` and takes no `student_id` argument.

Two dev-mode details the spec accounts for rather than works around silently: a page route that
calls `notFound()` after an `await` has already flushed a `200` shell (the rendered not-found page
is the observable proof), and an authorized document read stops at `500` because the seed ships
metadata without the storage object. `DOCUMENT_AUTHORIZED` therefore accepts `307` or `500`, and the
`Cache-Control: no-store` assertion is required only when the status is `307` — the response that
actually hands out a signed URL.

---

## 10. Residual risks (accepted, not bypasses)

1. **Deactivation does not revoke the JWT.** The token stays cryptographically valid until its TTL,
   but it authorizes nothing: role is `NULL`, server boundaries refuse, portals redirect. Revoking
   sessions (`fn_admin_revoke_sessions`) is available when the institution wants the sign-in itself
   terminated immediately.
2. **`fn_gate_verify` is anonymous-callable** and returns holder name + department for a valid
   256-bit token. This is the intended gate read (`KI-028`); the token is the credential.
3. **The rate limiter fails open** during a database outage (`KI-023`) — availability over
   throttling, bounded by the outage window.
4. **No authenticated E2E credential for a suspended account** exists, because the GoTrue ban
   prevents sign-in. The suspended state is therefore proven at the database and handler layers,
   which are the ones that authorize.
5. **`tests/api-types-sync.test.ts` was fixed, not merely recorded.** It is a tracked file, not
   another contributor's uncommitted work. Its 3 failures were real: `WIRE_TO_DOMAIN` mapped the wire
   body to `GatePassSummary` without `department`, so a new domain field could have gone unserialized
   while the guard stayed green. The mapping is now complete; `npx vitest run
   tests/api-types-sync.test.ts` → 9 passed and `npm run typecheck` → 0 errors.
6. **The `/student/*` URL prefix is a surface label, not an authorization boundary.** Since T-25 a
   CSE faculty member is both an applicant and an approver, and RLS legitimately returns CSE
   applications to them; opening `/student/requests/<cse-id>` therefore renders a case they are
   entitled to read, in the applicant layout. Writes stay owner-only (`fn_provide_info` refuses a
   non-owner), and foreign-department rows are absent. Fixing the label would be a routing change,
   not a security fix.

---

## 11. How to re-verify

```bash
supabase start                      # seeded local stack
npx vitest run tests/authorization-matrix.test.ts
npx vitest run tests/api-handlers.test.ts
npm run test:http                   # anonymous HTTP contracts
npx playwright test tests/e2e/authorization.spec.ts --project=chromium
```

After any schema change, also run `npm test` — `tests/least-privilege.test.ts` fails on a widened
grant, and `tests/rls.test.ts` fails on a widened policy.

`/student*` for staff is expected, not a leak: §4's faculty/HOD cells and §10.6 explain the row-scope
rule, and the E2E case asserts both the in-scope render and the foreign *Page not found*.
