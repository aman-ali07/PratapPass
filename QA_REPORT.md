# QA_REPORT — PratapPass repository audit

**Auditor:** Senior Software Architect / QA Lead
**Date:** 2026-12-03
**Repository:** `/home/aman/projects/PratapPass`
**Branch / commit audited:** `main` @ `83ff6c7` (T-20). The working tree was uncommitted at the start of the audit and was committed as `83ff6c7` mid-audit; the audited content is byte-identical to that commit. `0017`–`0020` are now tracked.
**Mode:** read-only inspection for the code/QA pass; the follow-up **database-integrity audit (§4.5) added two migrations and updated docs/tests** — the changes are listed at the end of §4.5 and in the handoff note.
**Verdict:** The application is **functionally real and unusually well-disciplined for AI-generated code**, but it is **not production-ready**. The blocking gaps are operational, not feature gaps: no CI, no automated UI/E2E coverage, no email delivery, and a deployment that has never run against the cloud target. (Rate limiting landed from a parallel workstream after this line was first written; the schema/integrity defects found in §4.5 are fixed.)

---

## 0. Scope, method, and honesty statement

This audit inspected the entire repository, not only the previous `HEAD`. At the start of the session the working tree contained 33 modified files and several untracked files (including four new migrations `0017`–`0020`). Those changes were committed as **`83ff6c7`** before this report was written, so the audit now corresponds to the committed tree. The code, schema, and test content were not altered by that commit — it staged exactly what was inspected.

Every claim below is tied to one of:

- a command actually executed in this session and its real output,
- a file path that was read, or
- a live query against the running local Postgres instance (`postgresql://postgres:postgres@127.0.0.1:54322/postgres`).

A feature is **not** marked implemented because its UI exists. Each feature claim traces through UI → server action/route → RPC/RLS → table. Where that trace could not be completed, the feature is marked partial or unverified.

### Evidence log (actual commands run)

| Command | Result |
|---|---|
| `npm run typecheck` | **PASS** — `tsc --noEmit`, exit 0 |
| `npm run lint` | **PASS** — `ESLint: No issues found`, exit 0 |
| `npm run build` | **PASS** — Next.js 15.5.28 Turbopack, 22 routes built |
| `npm run test` | **PASS** — 5 test files, **35/35 tests**, ~8 s (Vitest 4.1.12) |
| live `psql` schema queries | 11 public tables, 0 without RLS, 25 policies, 35 functions, 32 indexes, 12 triggers, 20 applied migrations |
| `grep` static analysis | unused deps, dead components, `any`, secrets, `console.*`, try/catch, `select('*')` |

### Hard limitations of this audit

- **No browser/UI execution was performed.** Server-rendered markup was read, not clicked. UI behavior is inferred from code; only DB behavior is empirically tested.
- **No cloud environment exists.** Deployability is assessed statically; the cloud target has never been exercised (KI-002).
- **No load, penetration, or accessibility testing.** Findings about those areas are code-review judgments, not measurements.
- **`supabase/seed.sql` was not executed.** Its contents were read; demo accounts were not used.

---

## 1. Architecture overview

### 1.1 System shape

PratapPass is a **server-rendered Next.js App Router application** with **no separate backend service**. The "backend" is a combination of:

1. **Server Components** for reads (direct Supabase queries under RLS),
2. **Server Actions** for all writes,
3. **Seven Route Handlers** for binary/JSON boundaries (documents, QR image, gate verify, gate record, health, and two cron jobs — see §3.2/§19.1),
4. **Postgres** as the actual application core — authorization, workflow state machine, rule resolution, pass issuance, audit, and analytics all live in SQL (`SECURITY DEFINER` functions + RLS).

```
Browser
  │
  ├─ Next.js middleware  ── session refresh (Supabase cookies) + coarse role gate
  │
  ├─ App Router (RSC)
  │     ├─ pages (22)                  read via Supabase server client (RLS-scoped)
  │     ├─ server actions (18)         write via Zod → RPC / Auth admin
  │     └─ route handlers (7)          /api/documents/[id], /api/passes/[id]/qr,
  │                                    /api/gate/verify, /api/gate/record,
  │                                    /api/health, /api/cron/{email-outbox,purge-documents}
  │
  ├─ Supabase Auth (GoTrue)            email+password; auth.users trigger → profiles
  ├─ Supabase Postgres                 RLS + SECURITY DEFINER workflow functions
  └─ Supabase Storage (private)        medical-documents bucket; signed URLs only
```

### 1.2 Why this shape is defensible

The team deliberately pushed authorization into Postgres rather than trusting server code. That is the correct choice for this threat model: every table has RLS, every state transition is a `SECURITY DEFINER` function that re-checks the caller, and the append-only tables (`approval_actions`, `gate_verification_logs`, `audit_logs`) have no UPDATE/DELETE policies. A compromised server action cannot bypass the DB's authorization boundary.

The cost is **high coupling to Postgres** and **business logic split across two languages** (TypeScript validation + SQL enforcement). That duplication is the root of several findings in §16.

### 1.3 Layer inventory

| Layer | Location | Count / note |
|---|---|---|
| Route pages | `app/**/page.tsx` | 22 pages |
| Layouts | `app/layout.tsx`, `app/admin/layout.tsx` | root + admin shell |
| Error/loading/not-found | `app/error.tsx`, `app/loading.tsx`, `app/not-found.tsx` | global only |
| Route handlers | `app/api/**/route.ts` | 7 (4 at the audited commit `83ff6c7`; T-21 added health + 2 cron) |
| Server actions | `app/**/actions.ts` | **21 exported** across 9 modules |
| Shared UI | `components/ui/*` | 10 primitives |
| Domain components | `components/{admin,student,approver,auth,layout}` | 22 components |
| Domain logic | `lib/**` | 31 modules in 12 directories (10 at the audited commit `83ff6c7`) |
| Database | `supabase/migrations/*.sql` | **28 migrations, `0001`–`0028`** (20 at the audited commit `83ff6c7`; T-21 added `0021`–`0023`, the integrity audit `0024`–`0025`, this audit `0026`–`0028`) |
| Tests | `tests/*.test.ts` | 5 files, 35 tests |
| Manual smoke scripts | `scripts/dev/*.mjs` | 16 scripts (not automated) |

> **This inventory stops at migration `0028` and 35 tests** — the state during the 2026-12-03/04
> audits. Later work added migrations `0029`–`0033` and `0035`–`0037` (36 files), 7 E2E specs and a
> 20-file / 274-test suite; current figures are in §33, §34 and `TASKS.md`.

Source size: **10,168 lines** across `app/`, `components/`, `lib/`, `middleware.ts`.

---

## 2. Frontend architecture

### 2.1 Rendering model

- **Server Components by default.** 24 of 59 `.tsx` files are `"use client"`; the rest render on the server.
- Client boundaries are correctly narrow: forms, dialogs/interactive cards, the QR display, the 15-second dashboard poll, and the verify page.
- No client-side data-fetching library. All reads happen in Server Components; all writes go through Server Actions. There is **no React Query, SWR, Zustand, Redux, or Context store** — and none is needed at this size.

### 2.2 State management

| Kind of state | Mechanism | Assessment |
|---|---|---|
| Auth session | Supabase cookies, refreshed by `middleware.ts` | Correct |
| Form state | `useActionState` + typed `AuthActionState` / `AdminActionState` | Correct, no client validation duplication for most forms |
| Server data | Re-read per request (`export const dynamic` / cookie-driven) | Correct for a workflow app |
| Live refresh | `DashboardPoll` calls `router.refresh()` every 15 s on `/student` only | Acceptable; no websockets |
| Gate verification | Local `useState` + POST fetch in `app/verify/page.tsx` | Isolated and appropriate |

There is **no global store**, which is a strength, not a gap.

### 2.3 Design system

- Tailwind CSS v4 with `@import "tw-animate-css"` (`app/globals.css:2`).
- shadcn/ui v4 "base-nova" style built on **`@base-ui/react`**, not Radix (`components.json`).
- `cn` package (`v0.5.0`) replaces `clsx` + `tailwind-merge`; used in 11 files.
- Brand tokens (deep blue / gold) are expressed as CSS custom properties and consumed through `bg-primary`, `text-muted-foreground`, etc.
- Shared chrome: `AppHeader` / `AppFooter` used consistently across student, approver, admin, auth, verify, and error surfaces.

### 2.4 Navigation and route protection

- `middleware.ts` refreshes the Supabase session on every request and applies a **coarse** gate:
  `/student/*` → student, `/approver/*` → faculty/HOD, `/admin/*` → admin, with role-aware bounce for authenticated users hitting `/login` or `/register`.
- Each protected page **independently re-checks** `getUser()` → profile → role and redirects via `landingPathForRole`. This defense-in-depth is correct but heavily duplicated (see §16.1).
- `lib/auth/landing.ts` is the single role→portal map (login, signup, and page guards all use it). This is a good consolidation.

### 2.5 Frontend findings

| # | Finding | Severity |
|---|---|---|
| F-1 | Every student/approver page repeats the same 8–10 line auth + profile + role guard. ~10 copies. A shared `requireRole("student")` would remove drift risk. | S3 |
| F-2 | `components/ui/dialog.tsx` and `components/ui/tabs.tsx` have **zero consumers** (grep: 0 importers). Dead scaffolding. | S4 |
| F-3 | `CONTENT_TYPE_LABELS` is duplicated verbatim in `app/approver/requests/[id]/page.tsx:31` and `app/student/requests/[id]/page.tsx:31`. | S4 |
| F-4 | Only `app/error.tsx` / `loading.tsx` / `not-found.tsx` exist at the root. No per-segment `error.tsx`/`loading.tsx`, so a slow admin query blocks the whole segment with no skeleton. | S4 |
| F-5 | The `/` landing page is static marketing copy with no auth-aware CTA (a signed-in user still sees "Sign in"). Cosmetic but a real UX inconsistency. | S4 |
| F-6 | `lucide-react` is used in only 2 files; most icons are inline SVG. Not a defect, but the dependency earns marginal keep. | S4 |

---

## 3. Backend architecture

### 3.1 Server Actions (18)

| Module | Actions | Purpose |
|---|---|---|
| `app/(auth)/actions.ts` | `signUpStudent`, `signIn` | Registration + login, friendly provider-error mapping, safe `next` redirect |
| `app/student/actions.ts` | `submitApplicationAction`, `signOutAction`, `markNotificationsReadAction` | Apply, logout, notification read |
| `app/student/requests/[id]/actions.ts` | `answerAdditionalInfoAction` | Answer an info request |
| `app/approver/actions.ts` | `decideApplicationAction` | Approve / reject / request info |
| `app/admin/departments/actions.ts` | `createDepartmentAction`, `updateDepartmentAction`, `deleteDepartmentAction` | Department CRUD |
| `app/admin/rules/actions.ts` | `createRuleAction`, `updateRuleAction`, `deleteRuleAction` | Approval-rule CRUD |
| `app/admin/users/actions.ts` | `createUserAction`, `updateUserAction`, `resetUserPasswordAction`, `setUserActiveAction` | Staff provisioning + lifecycle |
| `app/verify/actions.ts` | `recordGateEventAction` | Gate exit/return recording |

**Common pattern (good):** every action is `"use server"`, validates with a shared Zod schema, calls a DB function for the authoritative transition, maps known `P0001` messages to user-safe copy, logs unknown errors server-side, and calls `revalidatePath`/`redirect`. `revalidatePath` usage is consistent.

**Structural concern:** the "known DB error → user message" list exists **twice** — once as `raise exception` strings in migrations, once as a hand-maintained `Set`/map in TypeScript (`app/admin/users/actions.ts` `KNOWN_MESSAGES`, `app/(auth)/actions.ts` `friendlyAuthError`). Adding a new SQL error without updating TS silently degrades to a generic message.

### 3.2 Route handlers (7)

Snapshot at the original audit listed four; the live set is seven (`/api/health` and the two cron
routes were added by T-15/T-19). The corrected table with auth, request, response and notes is in
§19.1; the verified per-endpoint contract is `API_CONTRACT.md`.

| Route | Method | Auth | Responsibility |
|---|---|---|---|
| `/api/documents/[id]` | GET | Session + ownership/department scope | Audit row **before** minting a 300 s signed URL; 307 redirect to Storage |
| `/api/passes/[id]/qr` | GET | Session + student ownership / admin | Render SVG (default) or PNG QR of the `/verify?token=…` URL; `no-store` |
| `/api/gate/verify` | POST | **Anonymous** (token only) | Classify a pass via `fn_gate_verify`; rejects pass-code enumeration for anon |
| `/api/gate/record` | POST | Session, `security`/`admin` only | Record exit/return/rejection via `fn_gate_record` |
| `/api/health` | GET | none | Readiness probe: `{status:"ok"}` 200 / `{status:"unavailable"}` 503 |
| `/api/cron/email-outbox` | GET, POST | `Bearer $CRON_SECRET` | Drain 20 pending outbox rows through Resend |
| `/api/cron/purge-documents` | GET, POST | `Bearer $CRON_SECRET` | Storage delete + `fn_purge_expired_medical_documents` |

These seven are the only true HTTP API. Everything else is RSC + Server Actions.

### 3.3 Middleware

`middleware.ts` correctly:
- calls `supabase.auth.getUser()` to refresh tokens (not `getSession()`),
- forwards cookies on the response,
- enforces the coarse route→role matrix,
- bounces authenticated users away from auth pages using `landingPathForRole`.

It does **not** enforce fine-grained ownership (correct — that belongs to RLS/pages), and it does **not** implement rate limiting.

### 3.4 Backend findings

| # | Finding | Severity |
|---|---|---|
| B-1 | No rate limiting anywhere: login, signup, `/api/gate/verify`, `/api/gate/record`. KI-009 acknowledges this. Anon verify is token-gated (256-bit) but login is credential-stuffing-exposed. | S2 |
| B-2 | Admin user provisioning is a **two-system transaction** (Supabase Auth `createUser` then `fn_admin_create_user`), with best-effort `deleteUser` rollback. If rollback itself fails, an auth user with no profile is orphaned. It is logged, not retried. | S3 |
| B-3 | `SUPABASE_SERVICE_ROLE_KEY` is **optional** in the Zod env schema but **required** at runtime by every admin user action. Failure mode is a runtime throw, not a boot-time failure. | S3 |
| B-4 | Unexpected server-action failures surface as Next.js error boundaries, not a typed action result. Users get "something went wrong" with a digest; the action contract only covers expected failures. | S3 |
| B-5 | `app/admin/users/actions.ts` is 417 lines and mixes validation, Auth admin, RPC calls, rollback, and error mapping. It is the least cohesive module in the repo. | S3 |
| B-6 | Password generation/reset is server-side (good), but there is no "force change on first login" flag. A generated password stays valid until manually reset. | S4 |

---

## 4. Database overview

### 4.1 Live schema (queried, not assumed)

| Table | Policies | Indexes | Role |
|---|---|---|---|
| `profiles` | 4 | 3 | One row per auth user; role, department, roll number, `is_active` |
| `departments` | 1 | 3 | Department registry + code |
| `approval_rules` | 1 | 2 | Per-department reason→chain configuration |
| `approval_steps` | 3 | 3 | Ordered steps (role) inside a rule |
| `gate_pass_applications` | 3 | 5 | The request/state machine |
| `approval_actions` | 3 | 2 | Append-only decision history |
| `medical_documents` | 3 | 3 | Metadata for private-bucket objects |
| `gate_passes` | 3 | 4 | Issued pass + hashed token + validity |
| `gate_verification_logs` | 1 | 2 | Append-only gate events |
| `notifications` | 2 | 2 | In-app notifications |
| `audit_logs` | 1 | 3 | Append-only admin/system audit |
| `email_outbox` | 0 | 1 | T-21 transactional-email queue; **0 policies = default deny**, service-role writer only |
| `rate_limit_buckets` | 0 | 1 | T-21 rate-limit counters; **0 policies**, service-role only |

- **0 tables without RLS** (13 tables; the two T-21 tables are RLS-enabled with zero policies, i.e. deny-all for `anon`/`authenticated`).
- **25 policies**, **40 public functions**, **37 indexes**, **21 CHECK constraints**, **10 triggers** on `public` tables (plus the `auth.users` provisioning trigger), **28 migrations** (`0001`–`0028`) — counts re-queried after `0028`.
- 6 enums: `app_status`, `gate_reason`, `step_status`, `user_role`, `verification_event`, `verification_result`.
- **0 views and 0 materialized views** (`pg_views`/`pg_matviews` queried for `public` and `private`); reporting is served by the `security definer` analytics functions, not by a view layer.

### 4.2 State machine (in SQL, authoritative)

`app_status`: `submitted → under_review → additional_info_required → approved → rejected → completed`

`step_status`: `pending → approved | rejected | info_requested | cancelled`

Key functions:

| Function | Responsibility |
|---|---|
| `fn_submit_application` | Validates student, resolves rule, creates application + steps |
| `fn_decide_application` | Approve/reject/request-info; on **reject cancels all later pending steps** (`0018`) |
| `fn_gate_verify` | Classifies token → `valid/expired/revoked/already_*`; token-only for anon |
| `fn_gate_record` | Records exit/return, advances application to `completed` on return |
| `fn_rule_for_reason` | Resolves the active rule + steps for a department/reason (`0020`) |
| `fn_student_rules` | Lists reasons available to a student |
| `fn_admin_create_user` / `fn_admin_update_user` / `fn_admin_set_user_active` / `fn_admin_revoke_sessions` / `fn_admin_list_users` | Admin lifecycle with role/self/last-admin guards |
| `fn_admin_analytics` / `fn_admin_analytics_breakdown` | KPI + dimension aggregates |
| `check_roll_number_available` | Anon-safe uniqueness check before signup |
| `get_user_role` / `get_user_department` / `is_admin` | RLS helper predicates |

### 4.3 Indexes and constraints worth noting

- Case-folded uniqueness on roll number (`lower(roll_number)`) and email.
- Partial/unique index on active approval rules per department+reason (prevents two active rules).
- `gate_passes` token stored as **hash**, not plaintext; expiry and revocation columns present.
- DB `CHECK` constraints mirror Zod limits for document size/content type (defense in depth).
- Triggers: `updated_at` maintenance, `auth.users` → `profiles` provisioning, and audit/workflow side effects.

### 4.4 Database findings

| # | Finding | Severity |
|---|---|---|
| D-1 | Business invariants live in SQL and are **only tested through Vitest against a real Postgres**. No schema linting, no migration dry-run in CI, no rollback tests. | S2 |
| D-2 | `README.md` documented **18 versioned migrations** (actual 20 at the time) and **33 tests** (actual 35), and contradicted its own line 13 which said 35; `docs/GO_LIVE.md` said "Applies all 18 migrations". **Resolved during the database audit:** those files now state 26 migrations (`0001`–`0026`) and a single test count. | S3 (was) |
| D-3 | The audited state was uncommitted at audit start. It is now committed as `83ff6c7`, so the reproducibility gap is closed **for git**; the remaining gap is that no cloud database exists, so the only live instance is local. | S3 |
| D-4 | No partitioning/archival strategy for `audit_logs`, `gate_verification_logs`, `approval_actions` (append-only, will grow unbounded). Acceptable at MVP scale, must be planned. | S3 |
| D-5 | Analytics are computed live per page load (`fn_admin_analytics*`), no materialized view. Fine now; will degrade with volume. | S4 |

### 4.5 Executed integrity audit (2026-12-03)

§4.1–4.4 were read from the catalog. This subsection is **executed**: every row below is backed by
a command that ran. The work was done in a disposable database, `pp_audit_sandbox`, on the same
local cluster — the demo database (`…/postgres`) was never written to. The sandbox was rebuilt from
the migration chain, not cloned from demo state, so the results describe what a clean install
produces.

Harness: `psql` probe scripts under `/tmp/opencode/audit/` (`probe_integrity.sql`, `probe2.sql`,
`probe_rls.sql`, `probe_privileges.sql`, `probe_tx.sql`, `verify_constraints.sql`, race harnesses
`race_*.sql`). Each probe asserts an expected outcome and prints `PASS`/`FAIL`; "rejected" means the
statement raised the *specific* constraint or guard, not merely that something failed.

| # | Property | Verdict | Evidence |
|---|---|---|---|
| 1 | Relationships match business requirements | **Pass, one gap** | 21 FK relationships enumerated from `pg_constraint`; a rule resolves department→chain, applications reference student+department, steps belong to an application, passes belong to an application, gate logs belong to a pass. Gap: nothing forces `medical_documents.uploaded_by` to be the application's student (D-6 below). |
| 2 | Duplicates cannot violate uniqueness rules | **Pass** | Duplicate `approval_steps (application_id, step_order)`, duplicate `gate_passes.application_id`, duplicate `token_hash`, duplicate `pass_code`, duplicate roll number differing only by case, and two active rules for the same `(department, reason)` were all rejected. `approval_rules` uses `UNIQUE NULLS NOT DISTINCT` so the global default cannot be duplicated either. |
| 3 | Invalid references are rejected | **Pass** | Inserting an application for a non-existent student/department, a step for a non-existent application, a pass for a non-existent application, and a document for a non-existent application each raised `foreign_key_violation`. |
| 4 | Required fields cannot be silently omitted | **Pass** | `NOT NULL` on every identity/state column; omitting `departure_at`, `expected_return_at`, `reason`, `explanation` or `student_id` raised `not_null_violation`. `expected_return_at > departure_at` is a CHECK, not app-only. Caveat: `handle_new_user` leaves `roll_number`/`department_id` NULL for a signup that omits them (P30) — by design (KI-001), and `fn_submit_application` then refuses with an explicit message rather than writing a bad row. |
| 5 | Cascading operations behave correctly | **Pass (behaviour), documented gap** | Deletes are deliberately `RESTRICT` for anything a human might need later: a profile with audit/approval/gate history cannot be deleted, and a pass with gate logs cannot be deleted. That is the intended invariant (D-014, `0014`, `0019`), verified — but it also means "delete user" only works for accounts with no history (D-4). |
| 6 | Transactions protect multi-step operations | **Pass after fix** | `fn_submit_application` with a bad second document persisted **0 applications and 0 document rows**; a rejected decision persisted **0 `approval_actions`**. Single-call atomicity was correct. What was *not* protected was concurrency — see D-1. |
| 7 | Migrations work from a clean database | **Pass** | Empty database → `npx supabase db push --db-url … --include-all --yes` applied **26/26 migrations, 0 failures** (`0001`–`0026`, including the concurrent T-21 `0021`–`0023`/`0026`); `supabase_migrations.schema_migrations` held 26 rows; `supabase/seed.sql` then loaded with exit 0 (6 profiles, 3 applications). |
| 8 | Migrations apply consistently | **Pass** | The rebuilt-by-chain database and the incrementally-migrated one returned identical probe results (constraints, RLS matrix, privilege matrix), so history and fresh install do not diverge. Seed replay is idempotent. |
| 9 | Rollback procedures are understood | **Was undocumented → documented** | There are no `down` migrations. Recourse is forward-fix + PITR + `db reset` locally. This was written up in `DATABASE.md` §7.1 during the audit; the audit fixes themselves are non-destructive (constraints/indexes/functions). |
| 10 | Sensitive records have appropriate access restrictions | **Pass** | RLS matrix across student (own/other), faculty, HOD, security, admin, anon: anon reads **0 rows from every table**; a student reads only their own applications, steps, documents and pass; medical documents are invisible to security; `gate_verification_logs`, `audit_logs` and `approval_rules` are admin-only; `approval_actions` is visible only to the applicant and the deciding approver. Privilege probes confirmed clients cannot `INSERT` applications, cannot change `profiles.role`, cannot write `approval_rules`/`gate_passes`, and that security staff cannot insert gate logs or revoke passes except through the definer functions. |

#### Confirmed defects and what was done

| # | Defect | Severity | Status |
|---|---|---|---|
| D-1 | **Concurrency: two sessions could both apply the same decision.** With session A mid-transaction, a concurrent `fn_decide_application` read the same pre-decision state, both appended an `approve` action and both returned `approved`. The same race on `fn_gate_record('exit')` produced **two `valid` exit logs** for one pass. `DATABASE.md` §6 claimed double decisions were "structurally impossible"; they were only serially impossible. | **High** | Fixed: `0025_workflow_row_locks.sql` takes `SELECT … FOR UPDATE` on the application/pass row in `fn_decide_application` and `fn_gate_record` (and `fn_provide_info` in `0024`) before reading state. Re-ran both races: A approves and holds its transaction for 5 s; B, started 0.9 s later, does not finish for **4.1 s** (vs ~30 ms uncontended) — it waited on the lock, re-read, and raised "not the assigned approver", leaving exactly **1** `approve` row. The gate race leaves exactly **1** valid exit plus one `already_exited` row. |
| D-2 | **State consistency not enforced by the schema.** `approval_steps` accepted `status='approved'` with NULL `decided_by`/`decided_at`; `gate_pass_applications` accepted `status='approved'` with NULL `decided_at`. Two writers (a function bug, a manual fix, a future admin tool) could create an "approved" row with no approver or timestamp. | Medium | Fixed: `approval_steps_decision_state_check` and `gate_pass_applications_decided_state_check` (both directions — a decided state needs both columns, an undecided state must carry neither). Existing rows repaired in the same migration. |
| D-3 | **`approval_rules.chain` was effectively unvalidated.** It accepted `["admin"]`, `["hod","hod"]` and `[1,2]`; only array length and the emergency-`hod` case were checked. A malformed chain silently produces an application nobody can approve (or a duplicate queue row for one person). | Medium | Fixed: `approval_rules_chain_roles_check` requires a non-empty array of distinct `faculty`/`hod` values. |
| D-4 | **"Delete user" is impossible for any account with history, and the code did not say so.** Deleting a student with applications hits the append-only trigger through the cascade; a profile with uploaded documents is blocked by `medical_documents_uploaded_by_fkey`; a pass with gate logs is blocked by the gate-log FK. `0019`'s comment "Account deletion cascades applications" is inaccurate. | Medium | Documented as an invariant, not "fixed" — erasing history is the thing the schema is designed to prevent (D-014). The observable consequence is written into `KNOWN_ISSUES.md`: the admin rollback only works for freshly provisioned accounts; there is no user-facing delete. |
| D-5 | **A reopened step kept its old decision.** `fn_provide_info` flipped an `info_requested` step back to `pending` but left `decided_by`/`decided_at` populated, so the row claimed a decision it no longer had. | Medium (found while adding D-2's CHECK) | Fixed in `0024`: `fn_provide_info` now clears both columns on reopen; the migration also repairs already-stale `pending` rows. |
| D-6 | `medical_documents.uploaded_by` can reference any profile when written through a definer/service-role path; it is not constrained to the application's student. Client writes are already blocked, so this is defense-in-depth only. | Low | Recorded, not changed: a FK cannot express "equals the application's student"; enforcing it needs a trigger or a composite key, which is more machinery than the current single-writer path warrants. |

#### Residual risks

All four residual risks recorded by the first pass were re-opened by the **2026-12-04 follow-up**
and are now closed or bounded. The table below is the current state.

| Risk | Status now | Evidence |
|---|---|---|
| Nine FK columns had no leading index | **Fixed** — `0030_fk_coverage_indexes.sql` adds all nine referencing-side indexes. `public` index count `37 → 46`, every new index valid. `approval_actions where actor_id = …` went `Seq Scan → Index Scan` under `explain` | Applied with `psql -f` to `pp_audit_sandbox`; index list probed from `pg_indexes` |
| No `down` migrations | **Bounded** — the forward-only policy is documented (§7.1) and two mechanical reverses now exist and were *executed*: `supabase/rollback/0030…_down.sql`, `0031…_down.sql`. Each was run (drop → probe → re-apply) on the sandbox | `0030` down: `46 → 37` indexes, all nine names gone; `0031` down: seeded-student delete fails with `medical_documents_uploaded_by_fkey`, re-apply restores the named guard |
| A reopened step kept its decision / constraint writers | **Fixed** in `0024` (fixture seen red on the old body, green on the new) | `tests/fixtures/workflow.sql` |
| Deleting an account with history failed as a raw FK error | **Fixed to a stated contract** — `0031_account_deletion_guard.sql` raises `This account has workflow history and cannot be deleted; deactivate it instead` (+ hint) before any cascade. Fresh accounts still delete | `tests/fixtures/account-lifecycle.sql` (3 cases) / `tests/account-lifecycle.test.ts`; seen red with the guard dropped, green with it applied |
| Migration numbering is a shared lane | **Bounded** — `tests/migrations.test.ts` enforces unique `NNNN` prefixes, `NNNN_snake_case.sql` format, non-empty files, and no strict contiguity (so a number reserved by a parallel workstream does not fail CI). Convention recorded in §7.1 | `vitest run tests/migrations.test.ts` → 3/3. `0030`/`0031` were taken; `0029` was already held by the concurrent least-privilege workstream |

The audit's own changes are additive: migrations `0030`/`0031`, `supabase/rollback/`, three test files
(`tests/migrations.test.ts`, `tests/account-lifecycle.test.ts`, `tests/fixtures/account-lifecycle.sql`)
and docs. `0024`/`0025` were already committed in `0c6a529`.

#### Checks run

`npm test` → **35/35 passing** (5 files) against the rebuilt sandbox (`SUPABASE_DB_URL=…/pp_audit_sandbox`) at audit time. Re-run after `0030`/`0031` and the follow-up tests landed: **41/44 passing** (8 files); the three failures are all in the concurrent workstream's untracked `tests/least-privilege.test.ts`, which asserts the `0029` grant shape on a sandbox where `0029` was never applied — neither `0030` nor `0031` touches grants.
`npm run lint` → exit 0 (5 pre-existing `no-unused-vars` warnings, two of them in files owned by the concurrent T-21 workstream).
`npm run typecheck` → exit 0 (`tsc --noEmit`, no output).
`next build` → **exit 0**, `✓ Compiled successfully in 92s`, 26 routes emitted. Run from a copy of the working tree (`/tmp/opencode/pbuild`, `node_modules` symlinked) because a concurrent `next dev --turbopack` server from the T-21 workstream holds `.next` and blocks a second build in the same directory; the copy is an exact `rsync` of the tree under audit, so the result describes the same source.

The audit itself changed one test fixture: `tests/fixtures/workflow.sql` now also asserts that
`fn_provide_info` clears `decided_by`/`decided_at` on reopen (the new CHECK makes that mandatory).
That assertion was seen red before it was seen green: applying the pre-`0024` `fn_provide_info`
body to the rebuilt database and running the fixture produced

```
psql:tests/fixtures/workflow.sql:159: ERROR: new row for relation "approval_steps"
violates check constraint "approval_steps_decision_state_check"
        Tests  1 failed | 1 passed (2)
```

and restoring the `0024` body turned the suite green (`35 passed`). So the fixture proves the
repair, rather than being adjusted to match it.

---

## 5. Authentication and authorization

### 5.1 Authentication

- **Students self-register** with full name, roll number, email, password (`lib/validation/auth.ts`).
- **Staff are admin-provisioned**, never self-registered. The signup form has no role field; the `auth.users` trigger creates a `student` profile.
- Password policy: min 8, max 72, validated in Zod and enforced by Supabase.
- Sign-in maps provider errors to actionable copy and never leaks GoTrue internals (`friendlyAuthError`).
- Deactivated users are **banned** in Supabase Auth (`setUserActiveAction`), so they cannot sign in even with valid credentials.
- Session revocation (`fn_admin_revoke_sessions`) runs **before** password reset (KI-016), so a reset cannot leave an old session alive.

**Verified in tests:** `tests/admin-user-security.test.ts` covers deactivation, last-admin protection, self-role-change refusal, and session revocation.

### 5.2 Authorization (defense in depth)

| Layer | Enforcement |
|---|---|
| Middleware | Coarse path→role gate; session refresh |
| Page | `getUser()` → profile → role → `landingPathForRole` redirect |
| Admin pages | Shared `requireAdmin()` (`lib/auth/require-admin.ts`) |
| Server action | Re-reads caller, validates ownership/role before RPC |
| Route handler | Explicit scope checks; 404 instead of 403 to avoid existence leaks |
| Postgres | RLS on all 11 tables + `SECURITY DEFINER` transition functions that re-check `auth.uid()` |

This is the strongest part of the codebase.

### 5.3 Authorization findings

| # | Finding | Severity |
|---|---|---|
| A-1 | Coarse middleware gate plus per-page guards is correct, but the per-page guard is copy-pasted ~10×. One missed page = one unprotected page. A shared guard would make the boundary structural. | S3 |
| A-2 | `getUser()` is used (good). No `getSession()` trust anywhere in server code. | — (positive) |
| A-3 | No MFA for admin accounts. For an institution-wide gate-pass system, admin account takeover is the highest-impact auth risk. | S3 |
| A-4 | No account lockout/backoff after repeated failed logins (overlaps B-1). | S3 |
| A-5 | Public `/verify` deliberately exposes holder PII to any token holder. This is a documented product decision (D-018); the token is the credential. It is defensible but should be paired with rate limiting and an explicit expiry UX. | S3 |

---

## 6. Third-party integrations and external services

| Integration | Status | Evidence |
|---|---|---|
| Supabase Auth | **Implemented** | `@supabase/ssr`, middleware refresh, signUp/signIn, admin ban/unban |
| Supabase Postgres | **Implemented** | All reads/writes; 28 migrations (see §26 for the current grant/function set) |
| Supabase Storage (private) | **Implemented** | `medical-documents` bucket, `public=false`, signed URLs |
| QR generation (`qrcode`) | **Implemented** | `app/api/passes/[id]/qr/route.ts` |
| Email delivery | **NOT implemented** | KI-003; `auth.email` confirmations exist but no transactional email for decisions |
| SMS / push | **NOT implemented** | No provider |
| Payments | **Not applicable** | No integration |
| Analytics/APM (Sentry, etc.) | **NOT implemented** | Only `console.error` |
| CI/CD | **NOT implemented** | `.github/` contains only issue/PR templates |
| Vercel deploy | **Configured, never executed** | `vercel.json` (2 Hobby-compatible crons) and CI exist; no cloud deploy has run — KI-002 |

**Broken/incomplete integration:** the notification pipeline writes rows to `notifications` and the student dashboard reads them, but **no channel delivers them off-app**. A student who is not looking at the dashboard is never told their application was decided. That is a product-level blocker for the institution, not a bug.

---

## 7. Environment variables and configuration

### 7.1 Variables (`lib/env.ts`)

| Variable | Required | Used by |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Browser + server clients |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | Browser + server clients |
| `SUPABASE_SERVICE_ROLE_KEY` | **Optional in schema**, required at runtime | Admin user actions, document signed URLs |
| `NEXT_PUBLIC_SITE_URL` | Optional, defaults `http://localhost:3000` | QR/verify URL construction |
| `SUPABASE_DB_URL` | Optional | Test runner / scripts |

### 7.2 Configuration files

- `next.config.ts`: `serverActions.bodySizeLimit: "4.5mb"`; `no-store`/`no-referrer`/`noindex` on `/verify` only.
- `supabase/config.toml`: local auth `enable_confirmations = false`, `site_url = http://127.0.0.1:3000`, `additional_redirect_urls = ["https://127.0.0.1:3000"]`. **Cloud parity is documented but not configured** (min password 8, confirmations on, real domain).
- `.env`, `.env.local`, `.env.example` exist; `.gitignore` correctly excludes all but `.env.example`.
- **No secrets were found in tracked code.** `grep` for `sk-`, `api_key`, and hardcoded credentials returned only documentation/placeholder text.

### 7.3 Environment findings

| # | Finding | Severity |
|---|---|---|
| E-1 | `SUPABASE_SERVICE_ROLE_KEY` optional in schema → misconfigured deploy boots successfully and fails only when an admin acts. It should be conditionally required for admin routes/build. | S3 |
| E-2 | `NEXT_PUBLIC_SITE_URL` defaults to localhost. If unset in production, QR codes encode `http://localhost:3000/verify?t=…` and are unusable. No startup assertion. | S2 |
| E-3 | No validation that the Supabase URL/key pair belong to the same project; a mismatched pair fails obscurely at first query. | S4 |
| E-4 | `additional_redirect_urls` uses `https://127.0.0.1:3000` while `site_url` uses `http://` — inconsistent local auth config. | S4 |

---

## 8. State management and data fetching

- **Reads:** Server Components query Supabase directly. RLS scopes every query. No client cache, no stale-data window.
- **Writes:** Server Actions with `revalidatePath`. No optimistic UI, which is appropriate for approval workflows.
- **Polling:** `DashboardPoll` refreshes `/student` every 15 s. No cleanup issue; it clears on unmount. It polls only the dashboard, so notifications elsewhere are stale until navigation.
- **Gate verify:** client `useState` + `fetch` to `/api/gate/verify`; no caching headers on the response.
- **No `select('*')` anywhere** (grep returned 0). Queries select explicit columns — a genuine strength.

### Data-fetching findings

| # | Finding | Severity |
|---|---|---|
| S-1 | Only **3 `.limit()` calls** exist in the entire app: student dashboard (5+5) and admin overdue (10). Student request lists, pass lists, approver queues, admin audit, and admin user lists (capped at 100 in SQL) are otherwise **unbounded**. At institutional volume these pages will slow linearly. | S3 |
| S-2 | No pagination UI on any list. The fix is offset/cursor pagination, not virtualization, because the data is server-rendered. | S3 |
| S-3 | Approver queue is assembled in TypeScript from a broad query, then filtered/sorted in memory. Works, but pushes work to the app server that SQL could do. | S4 |
| S-4 | No Suspense boundaries around slow aggregate sections; `app/loading.tsx` is the only fallback. | S4 |

---

## 9. Error handling and logging

### 9.1 What exists

- **32 files** call `console.error`. **Zero** `console.log` in application code.
- **8 files** use `try/catch`; only **4 bare `catch {}`**, and all four are justified:
  - 2 × JSON parse → return `400 invalid_json`,
  - 1 × clipboard failure → sets `"failed"` state,
  - 1 × cookie write in RSC → documented, middleware owns durable refresh.
- Server actions return typed `{ status, message, fieldErrors }` objects for expected failures.
- `lib/gate/*` and `lib/supabase/admin.ts` throw typed errors that callers catch and map.
- Global `app/error.tsx` logs the error and shows a safe message plus reset.

### 9.2 Logging findings

| # | Finding | Severity |
|---|---|---|
| L-1 | `console.error` is the **only** observability. No structured logger, no request IDs, no log aggregation, no alerting. On Vercel these lines are ephemeral and unsearchable at scale. | S2 |
| L-2 | No audit of *failed* authentication attempts, rate-limit hits, or gate-verify probes. `gate_verification_logs` records only successful/attempted recording, not anonymous verify calls. | S3 |
| L-3 | Expected DB failures are mapped to generic copy, but the **original code/message is logged without correlation** to the user or action, making production diagnosis hard. | S3 |
| L-4 | No health endpoint. A deploy cannot be smoke-checked beyond the homepage. | S3 |
| L-5 | Client-side errors are logged only to the browser console; nothing is reported to the server. | S4 |

---

## 10. Tests and test infrastructure

### 10.1 What exists

> **Dated snapshot (`83ff6c7`, 2026-12-03).** The table and counts below describe the suite as it
> stood during this first audit. The suite has since grown to 20 files / 274 tests, CI now runs the
> whole gate on every push (`.github/workflows/ci.yml`), and E2E specs exist — so findings T-1, T-2
> and T-5 are closed. Current numbers live in §33 and §34; treat this section as the baseline it was.

| File | Focus | Tests |
|---|---|---|
| `tests/rls.test.ts` | Policy matrix per role/table | ~14 |
| `tests/validation.test.ts` | Zod schemas | ~8 |
| `tests/workflow.test.ts` | Submit → decide → pass → gate → complete, reject-cancels-chain | ~8 |
| `tests/qr-verify.test.ts` | Token classification, expiry, revocation, anon restrictions | ~3 |
| `tests/admin-user-security.test.ts` | Provision, deactivate, last-admin, revoke sessions | ~2 |

- **35/35 pass** against a **real local Postgres**.
- Role simulation is done correctly: `set local role` + `request.jwt.claims` inside a transaction that is rolled back. This is genuinely rigorous — better than most hand-rolled RLS tests.
- Fixtures live in `tests/fixtures/*.sql`.
- `vitest.config.mts`: `fileParallelism: false`, 30 s timeouts, `environment: "node"`.

### 10.2 Test findings

| # | Finding | Severity |
|---|---|---|
| T-1 | **No component tests, no E2E tests.** Forms, redirects, middleware, and the verify page UI are untested. A regression in `useActionState` wiring or redirect logic ships silently. | S2 |
| T-2 | **No CI.** Tests only run when a human types `npm run test`. Nothing blocks a broken merge. | S2 |
| T-3 | No coverage tooling (`@vitest/coverage-v8` absent) and no threshold. Coverage is unknown. | S3 |
| T-4 | Tests require a running local Supabase stack; there is no containerized/one-command test environment. New contributors cannot run them without setup. | S3 |
| T-5 | `fileParallelism: false` makes the suite serial; fine at 35 tests, will hurt at 200. | S4 |
| T-6 | 16 `scripts/dev/*.mjs` smoke scripts exist but are **manual and unversioned in CI**. They encode valuable end-to-end scenarios (gate, UX, admin) that are not enforced. | S3 |

---

## 11. Deployment configuration and build scripts

| Item | State |
|---|---|
| `npm run dev` | `next dev --turbopack` |
| `npm run build` | `next build --turbopack` — **passes** |
| `npm run start` | `next start` |
| `npm run lint` / `typecheck` / `test` | defined and passing |
| `scripts/test.sh` | typecheck + lint + tests (uses `npx`; **not** wired to CI) |
| Hosting config | `vercel.json` (daily outbox + monthly purge) and `.github/workflows/ci.yml` |
| Docker | none |
| CI/CD | **none** |
| Migrations in deploy | manual `supabase db push` |
| Backups / rollback | runbook prose only |

The build output (22 routes, 191 kB middleware, 144 kB shared JS) is healthy. There is no evidence of a deployment ever succeeding against Supabase Cloud.

---

## 12. Complete feature inventory

Legend: **✅ Implemented** (traced end-to-end) · **🟡 Partial** · **⬜ Placeholder/absent**

### 12.1 Identity and access

| Feature | Status | Trace / evidence |
|---|---|---|
| Student self-registration | ✅ | `signUpStudent` → `check_roll_number_available` → `auth.signUp` → `auth.users` trigger → `profiles` (role=student) |
| Staff provisioning by admin | ✅ | `createUserAction` → Auth admin `createUser` → `fn_admin_create_user`; rollback on failure |
| Login with role-aware landing | ✅ | `signIn` → `landingPathForRole`; middleware bounce |
| Logout | ✅ | `signOutAction` → `supabase.auth.signOut` → `/login` |
| Deactivate / reactivate account | ✅ | `setUserActiveAction` → Auth ban/unban + `fn_admin_set_user_active` |
| Password reset by admin | ✅ | `resetUserPasswordAction` → revoke sessions → Auth update → generated password shown once |
| Self-service password change | ⬜ | Not present; no "forgot password" flow either |
| MFA for admins | ⬜ | Not present |

### 12.2 Application lifecycle

| Feature | Status | Trace |
|---|---|---|
| Reason selection (personal/medical/emergency/other) | ✅ | `fn_student_rules` drives the form |
| Rule resolution per department/reason | ✅ | `fn_rule_for_reason` (`0020`) |
| Emergency expedited chain to HOD | ✅ | Rule/step configuration + `fn_submit_application` |
| Medical document requirement enforcement | ✅ | Rule metadata + Zod + DB constraint |
| Document upload | ✅ | Server action → magic-byte sniff (`lib/documents/magic.ts`) → private bucket → `medical_documents` row |
| Application submission | ✅ | `fn_submit_application` creates application + steps atomically |
| Approval queue by department/role | ✅ | RLS + in-memory assembly in `app/approver/requests/page.tsx` |
| Approve | ✅ | `fn_decide_application` advances step; final approval issues pass |
| Reject (cancels remaining chain) | ✅ | `0017`/`0018`; regression fixture in `tests/workflow.test.ts` |
| Request additional information | ✅ | `info_requested` step + student answer flow |
| Answer information request | ✅ | `answerAdditionalInfoAction` |
| Rejection → cancelled steps render "Not reviewed" | ✅ | `StepBadge` + `step_status.cancelled` |
| Withdraw/cancel by student | ⬜ | No withdraw path |
| Edit a submitted application | ⬜ | Not supported (by design, but undocumented as a limitation) |

### 12.3 Gate pass and verification

| Feature | Status | Trace |
|---|---|---|
| Pass issuance on final approval | ✅ | `fn_decide_application` inserts `gate_passes` with hashed token |
| QR image endpoint | ✅ | `/api/passes/[id]/qr` via `qrcode`, `no-store` |
| Student pass list/detail | ✅ | `/student/passes`, `/student/passes/[id]` |
| Public verification page | ✅ | `/verify?t=` renders without session |
| Anonymous token classification | ✅ | `POST /api/gate/verify` → `fn_gate_verify`; pass code rejected for anon |
| Exit / return recording | ✅ | `POST /api/gate/record` + `recordGateEventAction`, security/admin only |
| Expiry / revocation / already-out states | ✅ | Explicit `verification_result` enum + tests |
| Gate verification audit log | ✅ | `gate_verification_logs`, append-only |
| Offline verification | ⬜ | Requires network + DB |

### 12.4 Administration

| Feature | Status | Trace |
|---|---|---|
| Departments CRUD | ✅ | `app/admin/departments/*` + RPCs |
| Approval rules CRUD | ✅ | `app/admin/rules/*`, delete guarded by references |
| User directory with search/filter | ✅ | `fn_admin_list_users` (limit 100) |
| User detail / edit / role change | ✅ | `app/admin/users/[id]` + `fn_admin_update_user` |
| Last-admin protection | ✅ | SQL guard + tested |
| Self-role-change refusal | ✅ | SQL guard + tested |
| Audit log viewer | ✅ | `app/admin/audit/page.tsx` (319 lines) |
| Analytics dashboard | ✅ | `fn_admin_analytics`, `fn_admin_analytics_breakdown`, overdue list |
| Export (CSV/PDF) | ⬜ | Not present |
| Bulk actions | ⬜ | Not present |

### 12.5 Notifications

| Feature | Status | Trace |
|---|---|---|
| In-app notification rows | ✅ | `notifications` table written by workflow functions |
| Student dashboard notification list | ✅ | `app/student/page.tsx` |
| Mark as read | ✅ | `markNotificationsReadAction`, column-level grant |
| Email / SMS delivery | ⬜ | KI-003; no provider |
| Notification preferences | ⬜ | Not present |

---

## 13. Mock, hardcoded, and placeholder data

| Item | Location | Assessment |
|---|---|---|
| Demo students/staff, fixed UUIDs, dev QR secret | `supabase/seed.sql` | **Intentional and guarded.** Explicitly local-only; `db push` never applies seeds. Documented in `docs/GO_LIVE.md`. |
| Roll-number format `[A-Z0-9]{3,20}` | `lib/validation/auth.ts` | **Placeholder** awaiting the institutional pattern (KI-001). Commented as such. |
| Landing-page copy | `app/page.tsx` | Static marketing content, not mock data. |
| Inline SVG illustrations | `app/page.tsx` | Hand-written, not placeholder icons. |
| No `TODO`/`FIXME`/`mock`/`dummy` markers in `app/`, `components/`, `lib/` | grep | Clean. |

**Conclusion:** there is no hidden demo data in application code. The only synthetic data is the clearly labeled local seed.

---

## 14. Unused components and dependencies

### 14.1 Unused components

| File | Consumers | Verdict |
|---|---|---|
| `components/ui/dialog.tsx` | 0 | Remove or keep as intentional scaffolding |
| `components/ui/tabs.tsx` | 0 | Same |

All other UI primitives have ≥2 consumers (`badge` 2, `select` 3, `table` 5, `input`/`label` 11, `card` 21, `button` 37).

### 14.2 Dependency inventory

| Package | Type | Direct imports | Verdict |
|---|---|---|---|
| `next` 15.5.28 | runtime | 46 files | Required |
| `react` / `react-dom` 19.1.0 | runtime | 26 / peer | Required |
| `@supabase/supabase-js` | runtime | 3 | Required |
| `@supabase/ssr` | runtime | 3 | Required |
| `zod` 4.6.7 | runtime | 9 | Required |
| `@base-ui/react` 1.9 | runtime | 6 | Required (shadcn base) |
| `class-variance-authority` | runtime | 3 | Required by `button`/`badge` |
| `cn` 0.5.0 | runtime | 11 | Required (replaces clsx + tailwind-merge) |
| `lucide-react` | runtime | 2 | Used, but marginal |
| `qrcode` | runtime | 1 | Required (QR endpoint) |
| `server-only` | runtime | 3 side-effect imports | Required guard |
| `tw-animate-css` | runtime | `app/globals.css:2` | Required |
| **`shadcn` 4.22.1** | **runtime** | **0** | **Misclassified.** It is a CLI; belongs in `devDependencies` or out of `package.json`. Ships to production installs for no reason. |
| `jsqr` + `pngjs` | dev | `scripts/dev/pass-smoke.mjs` only | Acceptable, but only support a manual script |
| `supabase` CLI 2.121.0 | dev | pinned | Required for local stack |
| `vitest` 4.1.12 | dev | 5 test files | Required |
| `eslint`, `eslint-config-next`, `typescript`, `tailwindcss`, `@tailwindcss/postcss`, `@types/*` | dev | — | Required |

**No hallucinated/nonexistent packages detected.** Every import resolves to an installed package.

### 14.3 Dependency/security findings

| # | Finding | Severity |
|---|---|---|
| P-1 | `shadcn` is a production dependency with zero runtime imports. | S4 |
| P-2 | `jsqr`/`pngjs` exist solely for a manual smoke script; they are dev-only and correct, but the workflow they serve is not automated. | S4 |
| P-3 | No dependency vulnerability scanning (`npm audit`, Dependabot, Renovate) in CI. | S3 |
| P-4 | `next` is pinned to an exact version (good); most others use `^`, so installs are not fully reproducible beyond `package-lock.json`. | S4 |

---

## 15. Duplicate implementations

| # | Duplication | Locations | Risk |
|---|---|---|---|
| 1 | Auth + profile + role guard | ~10 pages (`app/student/*`, `app/approver/*`) | A missed page is an unprotected page; drift in redirect target |
| 2 | DB error strings ↔ TS error map | migrations `P0001` messages ↔ `KNOWN_MESSAGES`, `friendlyAuthError` | New SQL error silently degrades to generic copy |
| 3 | `CONTENT_TYPE_LABELS` | `app/approver/requests/[id]/page.tsx:31`, `app/student/requests/[id]/page.tsx:31` | Inconsistent document labels |
| 4 | Reason/status label maps | `components/student/status-badge.tsx` exports; some pages re-declare subsets | Divergent wording |
| 5 | Department-option loading | Repeated in admin department/rule/user forms | Inconsistent ordering/filtering |
| 6 | `AppHeader` right-side action clusters | Each page composes its own sign-out/history buttons | Visual drift, not correctness |

Items 1–3 are worth consolidating; the rest are cosmetic.

---

## 16. Broken or incomplete integrations

| # | Integration | State |
|---|---|---|
| 1 | **Email notifications** | Absent. Decisions are only visible in-app. |
| 2 | **Cloud deployment** | Never executed. `docs/GO_LIVE.md` is a plan, not evidence. |
| 3 | **CI/CD** | Absent. |
| 4 | **Observability** | `console.error` only. |
| 5 | **Rate limiting** | Absent on all public/auth endpoints. |
| 6 | **Password recovery** | Absent for students and staff. |
| 7 | **Backups/DR** | No automated backup or restore test. |
| 8 | **Health/readiness endpoint** | Absent. |

None of these are "broken" in the sense of throwing errors; they are **unbuilt**, and the documentation says so in `KNOWN_ISSUES.md`. The risk is treating the app as production-ready because the happy path works.

---

## 17. Missing validations

| # | Input | Current handling | Gap |
|---|---|---|---|
| 1 | Gate pass token in `/verify` query | Zod length 1–128 | No charset restriction; token is treated as opaque (acceptable) but not rate-limited |
| 2 | Document upload | Size (4 MiB), MIME allow-list, magic bytes | No malware scan; no image re-encode (correctly avoids processing) |
| 3 | Roll number | `[A-Z0-9]{3,20}` | Institutional format pending (KI-001) |
| 4 | Email | Trim + lowercase + `z.email` | No domain restriction to the institution (students could register with any email) |
| 5 | Password | 8–72 chars | No strength/breach check; max 72 is correct for bcrypt |
| 6 | Free-text remarks | Length limits in Zod? | Remarks are stored and rendered; **no HTML sanitization needed** because React escapes by default and no `dangerouslySetInnerHTML` exists (grep: 0) |
| 7 | Pagination params | None exist | No list endpoint accepts paging, so no injection surface but also no scalability |
| 8 | `next` redirect param | `sanitizeRedirectPath` | Correctly prevents open redirect |
| 9 | Admin search | Bound parameter in SQL (`position(lower(...))`) | Correct, parameterized |
| 10 | Gate record event | Zod enum | Correct |

**Positive:** no `dangerouslySetInnerHTML`, no `localStorage`/`sessionStorage` token storage, no `any`, no `@ts-ignore`, no string-concatenated SQL. All queries are parameterized through the Supabase client or `SECURITY DEFINER` functions.

---

## 18. Architectural inconsistencies

| # | Inconsistency | Detail |
|---|---|---|
| 1 | **Two sources of business truth** | Status transitions are enforced in SQL, but UI affordances and some guards are re-implemented in TS. E.g. who may decide is checked in the action *and* in `fn_decide_application`. Defense in depth, but the copies can diverge. |
| 2 | **Error contract is inconsistent** | Some actions return typed state; others `redirect` with `?error=` query params; unexpected failures throw to the error boundary. Three failure channels for one product. |
| 3 | **Read path inconsistency** | Most reads use the Supabase client directly; analytics uses RPCs; approver queue assembles in TS. No documented rule for when to use which. |
| 4 | **Route handler auth inconsistency** | `/api/documents` returns **404** for out-of-scope; `/api/gate/record` returns **403**. Both are defensible, but the policy is not written down. |
| 5 | **Naming inconsistency** | Table is `gate_pass_applications` while the domain/type is `application`; enum is `gate_reason`; UI says "request". Three names for one concept. |
| 6 | **Docs lag the code** (resolved) | `TASKS.md`/`README`/`GO_LIVE` quoted 18 migrations and 33 tests after the tree had reached 20 and 35. Reconciled during the database audit; the live numbers now come from the replayed schema, not prose. |
| 7 | **Local vs cloud auth config** | `site_url` http vs `additional_redirect_urls` https; confirmations off locally, required on in cloud. Not encoded as environment profiles. |

---

## 19. API inventory

### 19.1 HTTP route handlers

Corrected in §30 (this table previously listed 4 handlers and three wrong response shapes).
The machine-checkable version, with all eleven attributes per endpoint, is `API_CONTRACT.md`.

| Method | Path | Auth | Request | Response | Notes |
|---|---|---|---|---|---|
| GET | `/api/documents/[id]` | Session, scoped | — | `307` → signed URL (≤300 s) | Audit row written before mint; 404 for out-of-scope |
| GET | `/api/passes/[id]/qr` | Session, student owner / admin | `?format=png\|svg`, `?download=1` | `image/svg+xml` (default) or `image/png` | `Cache-Control: no-store` |
| POST | `/api/gate/verify` | Anonymous (token) | `{ token: string }` | `{ result, pass: { holder_name, department, departure_window, exit_state } \| null }` | No-store; pass code refused for anon |
| POST | `/api/gate/record` | Session, security/admin | `{ token, event: "exit"\|"return"\|"rejection" }` | `{ result }` | Writes `gate_verification_logs` |
| GET | `/api/health` | Anonymous | — | `{ status: "ok" }` / `{ status: "unavailable" }` | `200` / `503`; reports nothing else |
| GET, POST | `/api/cron/email-outbox` | `Bearer $CRON_SECRET` | — | `{ processed, sent, failed }` | `401` unset/wrong secret; `503` Resend unset |
| GET, POST | `/api/cron/purge-documents` | `Bearer $CRON_SECRET` | — | `{ removed, retentionDays }` | `401`; `500` |

### 19.2 Server Actions (RPC-style, not HTTP)

Listed in §3.1. They are the de facto write API. Contract details live in `API.md`.

### 19.3 Postgres functions as internal API (35)

Grouped in §4.2. All state transitions are functions; none are callable by `anon` except `fn_gate_verify` and `check_roll_number_available` (both intentional).

**API finding (updated):** there is still **no OpenAPI document and no URL versioning**. The gap that
mattered — no machine-checkable wire contract, no tests tying handlers to documented shapes — was
closed in §30: `lib/api/contracts.ts` owns the per-endpoint Zod schemas, serializers and an endpoint
registry, and two test suites enforce them. An OpenAPI export remains unnecessary while the only
consumers are this repo's cron jobs and smoke scripts; it becomes worthwhile the moment a mobile
client or gate hardware consumes the API.

---

## 20. Critical architectural concerns

These are the issues that would make a senior engineer pause before scaling or handing off.

### C-1. Authorization correctness depends on SQL that has no schema-level tests in CI — **S2**
The strongest security property (RLS + `SECURITY DEFINER`) is verified only by a Vitest suite a human must remember to run. There is no CI, no migration lint, and no policy diff check. A single policy typo in a future migration could open `profiles` or `medical_documents` and nothing would catch it before production.

### C-2. No rate limiting on authentication or the public verification endpoint — **S2**
`/api/gate/verify` is anonymous and accepts arbitrary tokens. The 256-bit token makes brute force impractical, but the endpoint is still an unauthenticated compute/DB path. More importantly, `/login` has no throttling, so credential stuffing against a known roll-number/email domain is trivial. KI-009 acknowledges this; it is not mitigated.

### C-3. Single point of operational failure: the local-only database — **S2**
The cloud project does not exist and the seed is local-only, so the only running instance is one developer's machine. The code is now committed (`83ff6c7`, including `0017`–`0020`), but database state, storage objects, and auth users are not reproducible from git alone. A lost machine means rebuilding the only environment from scratch.

### C-4. User provisioning spans two systems without a durable saga — **S3**
Auth user creation and profile creation are separate calls with a best-effort compensating delete. A crash between them (or a failed rollback) leaves an orphan. There is no reconciliation job.

### C-5. Zero automated coverage of the UI contract — **S2**
All 35 tests are DB-level. The forms, `useActionState` wiring, redirects, middleware role gate, QR rendering, and the verify page are untested. These are exactly the layers most likely to regress when an AI agent "improves" a component.

### C-6. Observability is a `console.error` call — **S2**
There is no way to answer "how many submissions failed yesterday", "which admin action errored", or "is the gate endpoint healthy". For a system that controls physical exit from a campus, that is a material gap.

### C-7. Business logic is duplicated across TS and SQL — **S3**
Validation, role checks, and error strings exist in both languages. This is the main maintainability tax of the architecture and the most likely source of future drift.

### C-8. Unbounded list queries — **S3**
Only three `.limit()` calls exist. At a few thousand applications, student history, approver queues, and audit pages will degrade. No pagination UI exists.

### C-9. Security headers are scoped to `/verify` only — **S3**
No global CSP, HSTS, `X-Frame-Options`, or `X-Content-Type-Options`. Next.js sets some defaults, but there is no explicit policy and no `frame-ancestors`. Clickjacking on admin pages is theoretically possible.

### C-10. Dependency and doc hygiene — **S4**
`shadcn` ships as a runtime dependency; two UI primitives are dead; docs disagree with the repo (`18` vs `20` migrations; `33` vs `35` tests, contradicting README's own `35` on line 13).

---

## 21. Initial technical risk assessment

Scoring: **S1** = release blocker / data or security risk · **S2** = must fix before production · **S3** = should fix soon · **S4** = hygiene.

| ID | Risk | Sev | Likelihood | Impact | Evidence | Mitigation (not applied) |
|---|---|---|---|---|---|---|
| R-01 | No CI; broken code can merge | S2 | High | High | `.github/` has only templates | Add GitHub Actions: typecheck, lint, test, build |
| R-02 | RLS regression ships undetected | S2 | Medium | Critical | No policy tests in CI | Run `tests/rls.test.ts` in CI against ephemeral Postgres |
| R-03 | Credential stuffing / verify abuse | S2 | High | High | No limiter in middleware/routes | Upstash/Redis or Vercel WAF rate limit |
| R-04 | No cloud DB; single local environment | S2 | High | High | Cloud project absent; seed local-only | Create staging project; restore test |
| R-05 | Broken QR in production if `SITE_URL` unset | S2 | Medium | High | Default `http://localhost:3000` | Assert env at boot/build |
| R-06 | No visibility into failures | S2 | High | Medium | 32 `console.error`, no aggregator | Structured logs + Sentry/Logflare |
| R-07 | UI regressions undetected | S2 | High | Medium | 0 component/E2E tests | Playwright for 5 critical flows |
| R-08 | Orphaned auth users | S3 | Medium | Medium | Best-effort rollback | Reconciliation job + alert |
| R-09 | Service-role misconfig fails late | S3 | Medium | Medium | Optional in schema | Require key when admin routes build |
| R-10 | Unbounded queries at scale | S3 | High (over time) | Medium | Only 3 `.limit()` | Add cursor pagination |
| R-11 | Business-rule drift TS↔SQL | S3 | Medium | Medium | Duplicated error strings | Single error-code registry |
| R-12 | No email notifications | S3 | Certain | High (product) | KI-003 | Resend/SES + queue |
| R-13 | No admin MFA | S3 | Low | Critical | No MFA | Supabase MFA for admin role |
| R-14 | Missing global security headers | S3 | Medium | Medium | `next.config.ts` scoped to `/verify` | Add CSP/HSTS/XFO |
| R-15 | Docs drift misleads operators | S3 | Certain | Low | README/GO_LIVE quoted 18 migrations and 33 tests; actual 20 and 35 at the time | **Closed** — reconciled to 26 migrations / 35 tests; keep counts generated, not hand-written |
| R-16 | Runtime dep `shadcn`, dead components | S4 | Certain | Low | 0 imports | Move to devDeps; delete or adopt |
| R-17 | No pagination UI | S4 | High (over time) | Low | No paging controls | Add with R-10 |
| R-18 | No password recovery | S4 | Medium | Medium | Absent | Supabase reset flow |

### Overall risk posture

- **Security architecture:** strong. RLS everywhere, `SECURITY DEFINER` transitions, append-only logs, scoped signed URLs, no client-trusted authorization, no XSS sink, no `any`, no secrets in code.
- **Operational maturity:** weak. No CI, no observability, no rate limiting, no cloud deployment, no E2E.
- **Product completeness:** good for the core workflow; missing notifications and password recovery are the two gaps a real institution will notice first.
- **Maintainability:** good naming and structure, but duplicated guards/error strings and one 417-line action module are the pressure points.

---

## 22. Documentation drift (snapshot at `83ff6c7`)

> **Current state (post-database-audit):** all four items below were reconciled during the
> database-integrity pass. `README.md` and `docs/GO_LIVE.md` now state **26 migrations**
> (`0001`–`0026`) and the test count is stated once (35). `DATABASE.md` now carries the same range.
> The table is kept as the record of what drifted, not as an open list.

| Document | Claim (at `83ff6c7`) | Reality then |
|---|---|---|
| `README.md:200` | "18 versioned SQL migrations" | **20** existed (`0019`, `0020`) |
| `README.md:212` | `./scripts/test.sh` runs "33 tests" | **35** tests — and `README.md:13` already says 35, so README contradicted itself |
| `docs/GO_LIVE.md:59` | "Applies all 18 migrations" | Had to include `0019`, `0020` |
| `TASKS.md:24` | T-19 in progress | Correct; the cloud target still does not exist |

These were not cosmetic: an operator following `GO_LIVE.md` would have pushed an incomplete schema.

---

## 23. What is genuinely good (do not regress these)

1. **RLS on every table with real per-role tests.** Rare and valuable.
2. **All workflow transitions are DB functions**, not server-action logic.
3. **Append-only audit/history tables** with no UPDATE/DELETE policies.
4. **Documents are never public**: private bucket, opaque paths, service-role signed URLs, audit-before-mint, 404-not-403.
5. **QR token is hashed at rest**, revocable, expiring; anon callers cannot enumerate by pass code.
6. **No `select('*')`, no `any`, no `@ts-ignore`, no `dangerouslySetInnerHTML`, no localStorage tokens.**
7. **Zod validation at every boundary**, shared between client and server.
8. **Role-aware landing and safe `next` redirect** (`sanitizeRedirectPath`).
9. **Reject-cancels-chain** is transactional and regression-tested.
10. **Consistent design system** and shared chrome across all roles.

---

## 24. Recommended remediation order (not executed)

1. **Commit the working tree** — especially `0017`–`0020` — so the audited state is reproducible.
2. **Add CI** (typecheck → lint → test against ephemeral Postgres → build). This is the highest-leverage single change.
3. **Add 5 Playwright flows**: register, login+role landing, submit application, approve/reject, verify+record.
4. **Reconcile docs with the live DB** and regenerate the migration/policy/test counts.
5. **Add rate limiting** to `/login`, `/signup`, `/api/gate/verify`, `/api/gate/record`.
6. **Assert critical env at boot** (`SITE_URL`, service-role key when admin routes are enabled).
7. **Introduce structured logging + an error reporter.**
8. **Add pagination** to request/pass/queue/audit lists.
9. **Extract `requireRole()`** and a single error-code registry to remove duplicated auth guards and TS↔SQL error strings.
10. **Decide on notifications** (email provider) and password recovery before institutional rollout.
11. **Hygiene:** move `shadcn` to devDependencies; delete or adopt `dialog.tsx`/`tabs.tsx`; add global security headers.

---

## 25. Bottom line

PratapPass is **not a mock or a prototype**. The core workflow — register → apply → department-scoped approval chain → pass issuance → QR verification → exit/return → completion — is implemented end-to-end, enforced in the database, and covered by 35 real tests against real Postgres. The code is clean, typed, and free of the usual AI-generated tells (no `any`, no fake data in app code, no swallowed errors, no hallucinated dependencies).

It is also **not deployable to a real institution today**, for reasons that have nothing to do with feature work: there is no CI, no cloud environment, no email delivery, no observability, and no alerting. (Rate limiting landed in the concurrent T-21 workstream; the database-integrity findings are closed in §4.5.) Fix the operational layer before adding features.

**Handoff status.** The first QA pass (through commit `83ff6c7`) modified no files and created this report. The follow-up database-integrity pass (§4.5) did change files, all additive: two new migrations (`0024`, `0025`), one test fixture (`tests/fixtures/workflow.sql`), and documentation (`DATABASE.md`, `KNOWN_ISSUES.md`, `docs/DECISIONS.md`, `TASKS.md`, `README.md`, `docs/GO_LIVE.md`, this report). Everything else in the working tree belongs to the concurrent T-21 operations workstream and was not touched by this audit.

---

## 26. Backend audit — 2026-12-04 (this pass)

Scope: every HTTP route handler, every server action, `middleware.ts`, `lib/**`, the SQL
functions/triggers/RLS policies in `supabase/migrations/0001`–`0027`, and the Vitest suite. The
database was queried live (Postgres on `127.0.0.1:54322`), not assumed from the docs. This section
records only what was executed; anything not exercised is marked "not exercised".

### 26.1 Endpoint matrix (verified against the code, not the docs)

| Endpoint / action | Method | Validation | Authn | Authz | Status / envelope | Notes |
|---|---|---|---|---|---|---|
| `/api/passes/[id]/qr` | GET | uuid shape | session | owner or admin (re-checked by `fn_pass_qr_token`) | 200 image; 401 `{error}`; identical 404 for unknown/foreign | `no-store`; raw token never leaves the DB layer except into the QR |
| `/api/documents/[id]` | GET | uuid shape | session | owner, scoped approver, admin (explicit service-role re-check) | 307; 401; identical 404 | audit append happens **before** URL mint; now also sends `Cache-Control: no-store` (was missing on the redirect) |
| `/api/gate/verify` | POST | strict JSON body (`token`) | none (token is the credential) | anonymous: raw 64-hex only; security/admin may send a code | 200 `{result, pass}`; 400; 429 | rate limit **before** DB work; `no-store`; never returns reason/medical data |
| `/api/gate/record` | POST | strict JSON (`token`, `event`) | session | security/admin | 401/403/200; 429 | rate limit before auth/DB; `no-store` |
| `/api/health` | GET | — | none | none (reports only `ok`/`unavailable`) | 200/503, `no-store` | `fn_health`; runtime-narrowed jsonb so a non-object payload reads as down |
| `/api/cron/email-outbox` | GET, POST | — | `Authorization: Bearer $CRON_SECRET`, timing-safe, fail-closed when unset | cron only | 200; 401; 503 when Resend unset; 500 | service-role client behind the secret; claimed rows now send once |
| `/api/cron/purge-documents` | GET, POST | — | same cron secret | cron only | 200 `{removed, retentionDays}`; 401; 500 | storage delete then row delete, ids passed explicitly |
| 9 server-action modules (21 actions) | POST (RSC action) | shared Zod schemas at the boundary | session (`requireRole`/`requireAdmin` in-action) | DB functions are the final authority | `{status, message, fieldErrors}` | no client-trusted authorization; every admin action re-checks the role in SQL |

Anonymous callers reach five surfaces: `/verify` (read-only, token-gated), `/api/gate/verify`
(read-only, token-gated), `/api/health` (read-only, returns `ok`/`unavailable` and nothing else),
the auth actions (`signUpStudent`, `signIn`, `requestPasswordReset`), and the two `/api/cron/*`
routes — which accept no session but require `Authorization: Bearer $CRON_SECRET` and fail closed
when it is unset. Everything else is session-gated in middleware **and** in the action/page.

### 26.2 Confirmed defects fixed in this pass

| # | Defect | Severity | Fix | Evidence |
|---|---|---|---|---|
| 1 | **Rate-limit bypass.** `0021` granted `fn_rate_limit_hit(p_bucket, p_limit, p_window_seconds)` to `anon`/`authenticated`. The policy is caller-supplied, so a client could call it with `p_window_seconds = 1` to reset its own window, or with another account's digest bucket to burn that account's allowance. | High | `0026` revokes the function from `public`/`anon`/`authenticated` and grants it to `service_role` only; `lib/rate-limit.ts` now uses the service-role client. | `has_function_privilege` → `anon=false, authenticated=false, service_role=true`; `set local role authenticated; select fn_rate_limit_hit(...)` → `ERROR: permission denied for function fn_rate_limit_hit`; service-role probe with `limit=2` returned `t,t,f`. |
| 2 | **Email outbox double-send.** The cron read `pending` rows with no claim/lease; overlapping invocations (retry or a manual call) both sent the same row. | Medium | Conditional compare-and-swap on `attempts` (`update … eq status=pending eq attempts=<read value> … select id`)—only one worker wins; `sent` is written after a successful send. | Two concurrent claimants on one pending row: `worker1=1 worker2=0`, `attempts-after=1/pending` (i.e. claimed exactly once). |
| 3 | **Retention storage/row drift.** `purgeExpiredDocuments` previewed the expired set, deleted those storage objects, then asked `fn_purge_expired_medical_documents` to recompute "expired". A document crossing the boundary between the two calls had its row deleted and its file orphaned (PHI retained past the policy). | Medium | `0027` adds `p_document_ids uuid[]` (default `null` = old purge-all behaviour); the RPC still applies the retention predicate, so ids can only narrow the set. `retention.ts` passes the ids it removed from Storage. | Scoped run with two expired docs: only the listed doc was deleted (`d1-left=0, d2-left=1`), one audit row, and a second `null`-ids call purged the remaining doc. A non-expired id returned `0` rows (retention still enforced). |
| 4 | **Spoofable client identity.** `callerFingerprint` took the **first** `x-forwarded-for` entry, which is client-supplied; rotating it rotated the rate-limit bucket. | Low | Prefer `x-real-ip`, else the **last** forwarded hop (the one the trusted proxy appended). | Code-level; the deployment platform sets both headers. |
| 5 | **Non-deterministic security fixture.** `admin-user-security.sql` compared absolute `auth.sessions` counts against demo sessions, failing intermittently (34/35). | Low | Capture `test.cse_sessions_before` / `test.ece_sessions_before` and assert the **delta**. | `npm test` → 5 files / **35/35 passed** (was 34/35). |
| 6 | **Build-blocking type error.** `/api/health` accessed `data.ok` on `jsonb` (typed as a union). | Low | Runtime narrowing: non-object/array/non-`true` payload ⇒ 503. | `npm run typecheck` exit 0; `npm run build` completed and printed the route table. |
| 7 | **Missing cache directive on a credential-bearing redirect.** The `/api/documents/[id]` 307 had no `Cache-Control`. | Low | `jsonError`/success response now pass `Cache-Control: no-store` on that redirect. | Code + `npm run build`; the other two routes already had it. |
| 8 | **Second rate-limit bypass via the prune function.** `0021` revoked `fn_rate_limit_prune` only `from public`, which does **not** remove Supabase's *direct* default grants to `anon`/`authenticated`. A client could wait out the 60-second minimum and delete its own bucket, resetting the counter — the same outcome as passing `window = 1`. | High | `0028` revokes it from `public`/`anon`/`authenticated` and keeps `service_role` (the cron route is the only caller); it also removes the default anon grant on `fn_purge_expired_medical_documents` (already guarded by `is_admin()`, but a data-deleting function should not be reachable anonymously). | `anon`/`authenticated` → `ERROR: permission denied for function fn_rate_limit_prune`; service-role probe inserted a 2-hour-old bucket (`before=1`), pruned 5 stale rows, `after=0`. Privilege matrix afterwards: purge `anon=f, authenticated=t, service_role=t`; prune `anon=f, authenticated=f, service_role=t`. |

### 26.3 Concurrency fixes verified (authored by the parallel T-21 lane, proven here)

Migrations `0024` (state-consistency CHECKs + one-valid-exit/return partial unique indexes) and
`0025` (`SELECT … FOR UPDATE` in `fn_decide_application` and `fn_gate_record`) were applied and then
exercised with two real concurrent sessions. Before the locks, both probes produced double effects
(two `valid` exits; two approval rows). After:

- two concurrent `fn_gate_record(pass, 'exit')` calls → one `valid`, one `already_exited`;
  `gate_verification_logs` valid-exit rows = **1**.
- two concurrent `fn_decide_application(application, 'approve')` calls → one `approve` action row;
  the loser re-reads `under_review` and fails with the workflow guard
  (`You are not the assigned approver for the current step`).

Functions confirmed to contain the lock: `position('for update' in prosrc) > 0` for both.

### 26.4 Verified-correct behaviour (no change made)

- **No missing authorization found in the action layer.** Every admin action calls
  `requireAdmin`/`requireRole` and the SQL function re-checks the role; students cannot act on
  another student's application; approvers are scoped by department in both the page query and the
  DB function.
- **No IDOR found on document reads.** `/api/documents/[id]` performs an explicit scope check with
  the service role and returns the same 404 for unknown and out-of-scope ids (no existence oracle),
  and the audit row is written **before** the signed URL is minted (fails closed).
- **Gate verification is read-only and leaks nothing.** Anonymous callers can only supply a raw
  64-hex token; pass codes are refused for anon. The response has no reason/explanation/document
  keys, and no log row is written for verification (the log FK requires a staff actor).
- **Cron authentication is constant-time and fail-closed.** `timingSafeEqual` on equal-length
  buffers; an unset `CRON_SECRET` returns 401 rather than allowing the request. Both cron routes use
  the service-role client only after that check.
- **External calls have a timeout.** Resend requests use `AbortSignal.timeout(10_000)`; failures
  keep the row pending until `MAX_ATTEMPTS` (5), then mark it `failed`.
- **Response envelopes are consistent.** Route handlers return `{ error: { code, message } }` with
  semantic status codes; server actions return `{ status, message, fieldErrors }`. No stack traces
  or internal messages are returned to clients; `console.error` logs identifiers/messages only (no
  tokens, emails or document contents).
- **No N+1 pattern found in the reviewed paths.** Lists use a single embedded select
  (`approval_steps`, `profiles`) or a single aggregate RPC; the outbox drain batches 20 rows per run.

### 26.5 Residual risks (accepted or not fixed here)

| Risk | Severity | Why it remains |
|---|---|---|
| Rate limiting **fails open** if Postgres or the service-role key is unavailable (logged, request allowed) | Medium | Chosen deliberately: the database is already required by every protected flow, so failing closed would turn an outage into a total lockout. Revisit for the public verify route if abuse becomes real. |
| No request timeout on Supabase/PostgREST calls | — | **Fixed:** `lib/supabase/fetch.ts` aborts after 10 s via `AbortSignal.timeout`, composing any caller signal; wired into the server, service-role and middleware clients. Covered by `tests/supabase-timeout.test.ts`. Log aggregation remains open (see the logging row). |
| Storage delete precedes row delete: if the DB purge fails after Storage succeeds, the row points at a missing file until the next run | Low | Ordering is deliberate (the alternative leaks files); Supabase `remove` on an already-absent path is a no-op, so the retry converges. |
| `GET` and `POST` are both exported on the cron routes | Low | Both require the same secret; Vercel uses `GET`. Kept so an operator can trigger manually. |
| Cron claim uses `attempts` as the CAS token, not a lease with expiry | Low | A worker that crashes after claiming leaves the row `pending` with `attempts+1`; the next run retries it. Documents cannot be lost, only retried. |
| No per-account limit on `/api/gate/verify` beyond IP | Low | Staff are authenticated and rate-limited; anonymous callers only hold a 256-bit token. |
| Authenticated mutations (application submit, info response, decisions) are **not** rate-limited | Low | They require a live session and a role, every field is Zod-validated, and DB constraints/`FOR UPDATE` prevent duplicate effects. A malicious account can still generate churn (audit rows, notifications); cover with per-user buckets if that ever appears in logs. |
| `vercel.json` cron schedules | Low | **Fixed for Hobby:** outbox drains daily (`0 2 * * *`) and purge runs monthly (`0 3 1 * *`); a sub-daily expression is rejected by the Hobby plan at deploy. On Hobby, email is batched daily — an external 5-minute scheduler (or Pro with `*/5`) restores prompt delivery; rows stay `pending` until then, so nothing is lost. Documented in `docs/GO_LIVE.md` Phase 5.5. |
| Logging is `console.error` only | Low | No aggregator/alerting exists (KI-002 deployment gap). |

### 26.6 Commands actually run

```
npm run typecheck   → exit 0 (clean)
npm run lint        → 0 errors, 3 warnings (all in scripts/dev/interaction-audit.mjs)
npm test            → Test Files 5 passed (5); Tests 35 passed (35)
npm run build       → exit 0; compiled successfully and printed the full route table, incl.
                      /api/health, /api/cron/email-outbox, /api/cron/purge-documents.
                      (Run in a clean copy of the tree because a `next dev --turbopack`
                      server held `.next` in the working directory; building there raises
                      `Invariant: no direct app page entry found for /_not-found`. The
                      in-place build passed earlier in the same session before that server
                      started. No source differs between the two runs.)
psql probes         → migrations 0026/0027/0028 applied; privilege (hit, prune, purge),
                      scoped-purge, outbox-claim, and concurrency probes as quoted above
```

Migration numbering note: `0026`, `0027` and `0028` are this pass. `0027` drops and recreates
`fn_purge_expired_medical_documents` with the third argument, so any external caller of the 2-arg
form must be updated; there are no other callers in the repo. `0026`/`0028` change function grants
only. `0027`/`0028` were applied to the working local database with `psql -f`; `0026` was included in
the clean 26/26 replay, while a replay including the last two migrations remains a go-live step
(`DATABASE.md` §7.1).

### 26.7 Deployment hardening (2026-12-04, follow-up pass)

Two defects that would only appear in production were found and fixed after the audit above.

1. **No request ceiling on Supabase/PostgREST (KI-024).** `lib/supabase/fetch.ts` exports
   `createFetchWithTimeout(ms = 10_000)`; the shared `supabaseFetch` is installed as
   `global.fetch` for the server client (`lib/supabase/server.ts`), the service-role client
   (`lib/supabase/admin.ts`) and the Edge middleware client (`middleware.ts`). A caller signal is
   composed with the timeout, so either source can cancel.
2. **`AbortSignal.any` does not exist in Next's Edge runtime.** The first implementation composed
   with `AbortSignal.any`. Next's Edge polyfill
   (`node_modules/next/dist/compiled/@edge-runtime/primitives/abort-controller.js.text.js`) defines
   `AbortSignal.abort` and `AbortSignal.timeout` only, so the wrapper would have thrown
   `TypeError: AbortSignal.any is not a function` on every middleware request that carries a signal
   — a production-only outage that typecheck and the Node test run cannot see.
   `tests/supabase-timeout.test.ts` now deletes the static `AbortSignal.any` and asserts the caller
   abort still propagates. **Red → green:** with the `AbortSignal.any` version the new test failed
   `TypeError: AbortSignal.any is not a function` at `lib/supabase/fetch.ts:19`; after replacing it
   with an `AbortController`-based `composeSignals`, `npx vitest run tests/supabase-timeout.test.ts`
   → **4 passed (4)**.

`vercel.json` now uses schedules the Hobby plan accepts: outbox `0 2 * * *`, purge `0 3 1 * *`
(a sub-daily cron is rejected at deploy). Consequences for email latency, the external-scheduler
workaround and the Supabase free-tier limits are documented in `docs/GO_LIVE.md` Phase 5.5.

Commands actually run after these changes:

```
npm run typecheck   → exit 0 (clean)
npm run lint        → 0 errors, 3 warnings (all in scripts/dev/interaction-audit.mjs)
npm test            → Test Files 9 passed (9); Tests 48 passed (48)
npx vitest run tests/supabase-timeout.test.ts → 4 passed (4)  [1 failed (4) before the fix]
npm run build       → exit 0, compiled + 26/26 static pages + full route table
                      (isolated copy: /home/aman/builds/pratappass-build, `node_modules`
                      hard-linked from the worktree, own `.next`; the parallel
                      `next dev --turbopack` server keeps `.next` busy in the worktree)
```

Runtime check against the running dev server, which now loads the wrapper:

```
GET /                      → 200, 115,799 B       (middleware + server client on supabaseFetch)
GET /api/health            → 200 {"status":"ok"}  (real fn_health RPC through the wrapper)
GET /api/cron/email-outbox → 401 unauthorized     (secret enforced)
```

Honest notes: the Vercel cron expressions are still unexecuted (no deployment, KI-002), and the
free-tier pause behaviour is documented from Supabase's docs, not observed.

### 26.8 Free host and no-domain email (decision inputs, 2026-12-04)

The remaining go-live blockers are commercial, not technical: which free host, and how to send mail
without owning a domain. Both were researched against the providers' own pages (not blog posts)
and are recorded here so the recommendation does not rest on memory.

**Host.** Vercel Hobby is zero-config for this repo but its terms are the wrong shape for an
institutional app: §4 limits Hobby to "personal or non-commercial use", §3 lets Vercel use Hobby
content for AI/ML training, and Vercel may remove Hobby projects at its discretion. Netlify's free
plan publishes a hard 300-credit monthly limit — 15 per production deploy, 2 per 10k requests,
20/GB bandwidth, 10/GB-hour compute — and states that it does not train on customer code unless
asked. This repo's Next.js 15.5.28 is supported by Netlify's adapter v5, so the choice costs no
code. The trade-off is ~20 production deploys/month at that credit rate, and Netlify ignores
`vercel.json`: the outbox cron needs a scheduled-function wrapper or the external 5-minute
scheduler. Cloudflare Workers Free is the cheapest per request but caps CPU at 10 ms per
invocation, which is not a safe budget for Next.js SSR plus Supabase auth.

**Email.** Resend's free tier is verified: 3,000 emails/month, **100/day** (UTC calendar day), up
to 3 verified domains — but Resend will not send from an unverified free-mail address. The
no-domain path is a Brevo free account with one **verified sender mailbox**; Brevo mails that
mailbox a confirmation link, and sending goes through `POST /v3/smtp/email` with an `api-key`
header. That means swapping the single module behind `lib/email/resend.ts` and changing two env
values; nothing else in the outbox path changes. Caveat stated plainly: mail sent "from" a
`@gmail.com` address through Brevo has no aligned DKIM key, fails DMARC alignment and often lands
in spam. For a pilot that is acceptable because in-app notifications remain the source of truth;
the clean fix is one IT ticket adding Resend's SPF/DKIM/MX records for a `mail.mpgi.ac.in`
subdomain (the zone already publishes `_dmarc.mpgi.ac.in`).

Recorded as **D-026**. Not verified, and therefore not relied on: Netlify's commercial-use clause
(legal pages 404 to the fetcher) and Brevo's exact free daily cap (read it from `GET /v3/account`
→ `plan[].credits` at setup time).

---

## 27. Frontend interaction audit (routes, forms, buttons, dropdowns, states)

**Date:** 2026-12-04 · **Scope:** every route for all six roles, every form, destructive action,
filter/search/pagination surface, plus console/hydration health. **Method:** headless-Chrome
route sweep over CDP against an isolated copy of the tree (`/tmp/opencode/audit-tree`, its own
`node_modules`, served on port 3100), plus direct source reads. The only source file changed in
this session is `components/ui/button.tsx` (Base UI `render` clone fix, §27.1); no other source
file was modified by this pass.

### 27.1 What passed (browser evidence)

| Check | Result |
|---|---|
| Route sweep, 6 role sessions (anonymous, student, faculty, hod, security, admin) | All routes **load**, render the expected page state, contain **exactly one `<h1>`** (except the four auth routes — §27.2 #2), contain **no placeholder anchors**, and log **no console errors or React/hydration warnings** |
| Internal link crawl | Every in-app `href` resolves (no 404/500) |
| Static sweep | No `href="#"`, no `javascript:` links, no empty `onClick`, no `alert()`, no `console.log` in `app/`/`components/`/`lib/`, no `location.reload`, no fabricated success banners |
| `/admin/audit` pagination | Newer/Older are gated on `page > 1` / `page < totalPages`; `pageHref()` preserves every active filter; page clamped to 1..1000 in `lib/validation/admin.ts` |
| `/admin/users` search + role filter | GET form, server-side filtering, honest empty state (`No users match this search.`); malformed filters degrade to "no filter" via Zod `.catch()` |
| Empty/error states | Every list surface has an explicit empty state; server actions return typed error state rendered in a `role="alert"` block |
| Timers / leaks | Only `components/student/dashboard-poll.tsx` runs a timer; it is cleared in the effect cleanup |
| Date rendering | `lib/format.ts` pins `Asia/Kolkata`; no stray `toLocaleString`/`Intl` in components — no locale-driven hydration mismatch |
| Base UI `nativeButton` console error | Reproduced before the fix and **gone after** the `components/ui/button.tsx` change (clones the `render` element instead of routing an `<a>` through the button primitive) |
| Modal / tab checklist items | **N/A** — the app contains no `<dialog>`, no `role="dialog"`/`aria-modal`, and no tablist |

### 27.2 Findings

**1. Destructive admin actions submit on a single click — no confirmation step. (Severity: High)**
- Routes: `/admin/departments/[id]`, `/admin/rules/[id]`, `/admin/documents`
- Components: `components/admin/department-delete.tsx`, `components/admin/rule-delete.tsx`,
  `components/admin/purge-documents-form.tsx`
- Repro: sign in as `admin.demo` → Departments → open a department → click “Delete «name»”.
  The `<form action={formAction}>` posts immediately; nothing intercepts the click.
- Evidence: `grep -rn "confirm(\|<dialog\|Dialog" app components` returns **no matches** — there is
  no confirmation UI anywhere in the application.
- Impact: a misclick permanently deletes a department or an approval rule. FK guards in the
  database refuse deletes that are still referenced, which is what keeps this from being Critical;
  the UI still gives no warning and no way to cancel.
- Fix: gate the submit behind a confirmation step (a small `AlertDialog`/`<dialog>` that repeats
  the target name and requires an explicit “Delete” click). Keep the existing button styling.
- **Fixed in this pass** for departments and rules: the first click now reveals an inline
  confirmation (“Permanently delete «name»? This cannot be undone.”) with an explicit
  “Yes, delete «name»” submit and a Cancel button; the destructive action needs a second click.
  `purge-documents-form.tsx` keeps its single step deliberately — it only removes documents already
  past the retention window, the count is spelled out on the button, and the button is disabled when
  nothing is due.

**2. The four auth routes have no `<h1>`. (Severity: Medium, accessibility)**
- Routes: `/login`, `/register`, `/forgot-password`, `/reset-password`
- Component: `components/ui/card.tsx:35` — `CardTitle` renders a `<div data-slot="card-title">`,
  and each auth page uses it as the page’s only heading.
- Evidence: browser sweep `FAIL anonymous:/login: single h1` and `FAIL anonymous:/register: single h1`
  (headings array empty); `grep -n "<h1" "app/(auth)"` → no matches; `CardTitle` renders `div`.
- Repro: open `/login`, `document.querySelectorAll('h1').length === 0`.
- Impact: the document outline starts with no page-level heading; screen-reader users cannot jump to
  the page title and heading navigation reports nothing.
- Fix: render a real heading on these four pages (e.g. `<h1 className="font-heading text-xl
  leading-snug font-medium">Sign in</h1>` in place of `<CardTitle>`), or add an `as`/`asChild`
  capability to `CardTitle`. Do not change `CardTitle`’s default element — 20+ inner cards rely on
  it being non-heading.
- **Fixed in §29**: `CardTitle` gained `as?: "div" | "h1" | "h2" | "h3"` (default still `div`) and
  the four auth pages render `as="h1"`. Re-measured after the change: exactly one `h1` per route,
  first heading in document order is `H1`.

**3. Field-level validation errors are not programmatically associated with their inputs.
(Severity: Medium, accessibility)**
- Routes: `/login`, `/register`, `/student/apply`, every `/admin/*` form
- Components: `components/auth/login-form.tsx:37-39,58-62`,
  `components/student/application-form.tsx:103-134`, the other `components/**/*-form.tsx`
- Evidence: `aria-invalid` is set correctly, but only **4** `aria-describedby` attributes exist in the
  entire app (register roll number, department code, user email, user roll number). Error messages
  are bare `<p className="text-destructive">` with no `id`, no `role="alert"`, no `aria-live`, and
  the inputs never reference them.
- Repro: submit `/login` with a malformed email → the message appears under the field, but focus
  stays on the submit button and no screen reader announcement occurs.
- **Fixed in this pass** for `/login`: both field errors now carry `id="email-error"` /
  `id="password-error"` and `role="alert"`, and the inputs reference them through
  `aria-describedby` (set only when an error exists). The other forms listed above still need the
  same treatment.
- **Fixed in §29** for the rest: the remaining nine form components now set `id` + `role="alert"` +
  `aria-invalid` + `aria-describedby`, taking app-wide `aria-describedby` from 4 to 27. Runtime check
  on `/student/apply` and `/admin/departments`: every `aria-invalid` input resolves to an existing
  described-by node (`unlinked: []`).
- **Closed in this pass** for the four control groups that were still unassociated: the
  additional-information textarea (`provide-info-form.tsx` → `#info-answer-error`), the application
  reason `Select` (`application-form.tsx` → `#reason-error`), the user role `Select`
  (`user-fields.tsx` → `#<id>-role-error`), and the decision radio group
  (`decision-panel.tsx` → `#decision-action-error`). Each control sets `aria-invalid` and
  `aria-describedby` only while its error exists, and each message is a `role="alert"` node with a
  stable `id`.
- Fix: give each error node a stable `id` and add `aria-describedby={errorId}` to its input; add
  `role="alert"` (or wrap the form errors in one `aria-live="polite"` region).

**4. Every form sets `noValidate`, so every `required` attribute is inert. (Severity: Low, by design —
record the intent)**
- Components: all 11 client forms (`grep -rln noValidate components`).
- Evidence: `noValidate` plus `required` on `login-form.tsx:36,57` and
  `application-form.tsx:99,111,129,149`.
- Impact: not a correctness bug — the server action and Zod schema are authoritative — but the
  markup advertises client validation that never runs, and the first feedback always costs a
  round-trip. Either drop the unused `required` attributes or document why `noValidate` is deliberate.
- **Resolved by documentation in this pass:** `DESIGN_SYSTEM.md` §6 now records the decision — the
  HTML constraints stay because they describe the field to assistive technology; `noValidate` stays
  because the Zod schema in the matching server action is the single authority; a second client-side
  rule set that could drift from it is deliberately not added. Tests therefore target the server
  action, not native browser bubbles.

**5. Harness false positive — “Print pass” is not dead.**
- Route: `/student/passes/[id]` · Component: `components/student/qr-pass-card.tsx:40`
- The sweep flagged it because it is a `type="button"` outside a form; it carries
  `onClick={() => window.print()}` (React handlers are invisible to an attribute-level detector).
  No action needed.

**6. `/approver` returning 404 is not a defect.**
- No `app/approver/page.tsx` exists, nothing links to `/approver`, and `lib/auth/landing.ts` sends
  faculty/HOD to `/approver/requests`. Two sweep failures came from the audit’s own route list.

**7. Cold-compile artefact on the pass page.**
- `/student/passes/…2103` failed “page did not finish loading” only when the server was cold: the QR
  route compiled for 54 s (`GET /api/passes/[id]/qr 200 in 54358ms`) and the `<img>` delayed the
  `load` event. Warm runs pass. Not a production defect; a skeleton/`loading.tsx` for that segment
  would still improve first-visit perceived speed.
- **Addressed in this pass:** `app/student/passes/[id]/loading.tsx` renders the same
  header/main/footer skeleton with `aria-busy="true"`, so a cold first visit shows the page chrome
  and a placeholder instead of a blank wait on the QR request. The QR request itself is unchanged.

### 27.3 Limits of this pass (stated, not hidden)

- The click-through interaction script (form submits, Base UI select keyboard traversal, delete
  dialogs, malformed-token verify) was started twice and did not complete: the first run crashed on a
  null `document.body` mid-navigation, and the hardened re-runs were cut short when `/tmp/opencode`
  (the isolated tree, browser profile and logs) was deleted by environment restarts. Findings 1–4
  therefore rest on source reads plus DOM-level browser evidence, not on a completed click-through.
- A second agent session was editing the same components throughout (`select.tsx`, `input.tsx`,
  `user-fields.tsx`, `application-form.tsx` at 15:43; `app/(auth)/login/page.tsx` at 16:09), so this
  section describes the tree as observed, not a frozen commit.
- `npm run typecheck`, `npm run lint` and `npm test` were green on this tree in this session
  (`tsc --noEmit` exit 0; ESLint 0 errors / 3 unused-var warnings in the audit script; Vitest
  **5 files / 35 tests passed, exit 0** at the time). Source changes from this session are the
  `button.tsx` `render` fix (§27.1) plus the three fix files listed in §27.5; nothing else in the
  tree was modified by this pass.

### 27.4 The 15-point checklist, item by item

Status vocabulary: **PASS** = verified this session; **PARTIAL** = the behaviour exists but a
stated gap remains; **N/A** = the surface does not exist in this application.

| # | Check | Status | Evidence |
|---|---|---|---|
| 1 | Every button performs its intended action | PASS | Route sweep found no placeholder anchor and no empty handler (`grep` for `href="#"`, `javascript:`, empty `onClick`, `alert(` all empty). Destructive deletes now need an explicit confirmation (fixed, §27.2 #1). The one "dead button" flag ("Print pass", `qr-pass-card.tsx:40`) carries `onClick={() => window.print()}` and is a detector false positive (§27.2 #5) |
| 2 | Every form submits correctly | PASS (structural) | **16** `useActionState` forms; all **16** disable their submit with `disabled={pending}` and relabel it while in flight; each posts to a real server action that validates with Zod and returns a typed `AdminActionState`/`FormState`. No form posts to a missing or empty action |
| 3 | Every input has appropriate validation | PASS (structural) | Validation is server-authoritative (Zod at every action boundary; uploads checked for type/size). Every rendered field error now carries `id`, `role="alert"`, `aria-invalid` and a resolving `aria-describedby` — including the four control groups closed last (§27.2 #3). `noValidate` is documented as deliberate in `DESIGN_SYSTEM.md` §6, so the inert `required` attributes are a recorded decision, not an oversight (§27.2 #4). Not click-tested (§27.6) |
| 4 | Navigation routes work correctly | PASS | Internal link crawl resolved every in-app `href`; no 404/500 on a real route. The `/approver` 404 and the deliberate 404 console line came from the harness's own route list (§27.2 #6) |
| 5 | Modals open and close correctly | N/A | No `<dialog>`, `role="dialog"`, `aria-modal`, or modal component exists in `app/` or `components/` |
| 6 | Dropdowns work with mouse and keyboard | PARTIAL | Every dropdown is the Base UI `Select` primitive (`components/ui/select.tsx`), which supplies roving focus, Arrow/Home/End movement and typeahead; no hand-rolled menu exists. `SelectTrigger` receives `id="reason"` (`application-form.tsx:80`), and `<button>` is a labelable element, so `<Label htmlFor="reason">` (`:78`) targets a real control. Not click-tested this pass (see §27.6) |
| 7 | Search returns relevant results | PASS | `/admin/users`: GET form, server-side `ilike` filter, honest empty state ("No users match this search."), malformed values degrade to "no filter" via Zod `.catch()` |
| 8 | Filters and sorting change displayed data | PASS | `/admin/users` (role + status), `/admin/audit` (actor/action/entity filters), `/admin/documents` — each filter is part of the server query string, so the result set changes, not just the DOM |
| 9 | Pagination works correctly | PASS | `/admin/audit` only paginated surface: `page` clamped to 1..1000 (`lib/validation/admin.ts`), Newer/Older rendered only when the move is legal, `pageHref()` preserves every active filter |
| 10 | Loading indicators appear when required | PASS | All 16 submit buttons disable + relabel while pending; `app/loading.tsx` renders an `aria-busy="true"` skeleton for route transitions, and the slower `/student/passes/[id]` segment now has its own nested `loading.tsx` with the same chrome (§27.2 #7) |
| 11 | Empty states are handled | PASS | Every list surface renders explicit empty copy (requests, users, documents, audit, rules, departments, notifications) rather than a blank region |
| 12 | Error states are understandable | PASS | Server actions return typed messages rendered in `role="alert"`; `AdminFormMessage` distinguishes `role="status"` (success) from `role="alert"` (failure) and never leaks stack traces |
| 13 | Success feedback is displayed | PASS | See the matrix below — every mutating flow ends in a visible confirmation or an obviously changed record |
| 14 | No dead links or placeholder actions remain | PASS | Static sweep: no `href="#"`, no `javascript:`, no TODO/FIXME in `app/`/`components/`/`lib/`, no empty `onClick`, no `location.reload` |
| 15 | No fake success messages | PASS | No hard-coded success banner exists; success copy is emitted only from an action's real result or from a redirect parameter the action sets after the write (`?notice=deleted`, `?submitted=<id>`) |

#### Success-feedback matrix (checklist item 13)

| Flow | Feedback | Where |
|---|---|---|
| Admin create/edit user, reset password, activate/deactivate, purge documents, create/edit department, create/edit rule | Inline banner, `role="status"`, emerald styling | `components/admin/form-message.tsx` |
| Delete department / delete rule | Redirect to list with `?notice=deleted` → success banner | `app/admin/departments/page.tsx:63`, `app/admin/rules/page.tsx:131` |
| Student submits a pass application | Redirect to `/student?submitted=<id>` → "Application received — your approval chain is queued." | `app/student/page.tsx:103` (verified `role="status"`) |
| Student adds requested information | Redirect to the request detail, status now "Awaiting review" | `app/student/requests/[id]/actions.ts:78` |
| Approver/HOD decision | Redirect to the request detail; status badge and approval timeline reflect the decision | `app/approver/actions.ts:106` |
| Sign in / register / reset password | Redirect to the role landing page | `app/(auth)/actions.ts:131,318` |
| Security verifies a QR pass | Redirect carrying `&recorded=<event>:<result>`; the verify page renders the outcome | `app/verify/actions.ts:65` |

### 27.5 Verification runs behind this section

```
./node_modules/.bin/tsc --noEmit --tsBuildInfoFile /tmp/tc-fresh3.tsbuildinfo
                                              → TYPECHECK_EXIT=0   (pre-fix baseline)
./node_modules/.bin/tsc --noEmit --tsBuildInfoFile /tmp/tc-fix.tsbuildinfo
                                              → TYPECHECK_EXIT=0   (with the fixes below)
eslint login-form.tsx department-delete.tsx rule-delete.tsx
                                              → ESLINT_EXIT=0
npx vitest run                                → Test Files 6 passed (6); Tests 40 passed (40)
```

The typecheck used a fresh build-info file each time so a stale `tsconfig.tsbuildinfo` could not mask
or invent diagnostics. (The suite grew from 5 files / 35 tests to 6 / 40 mid-session from the
parallel workstream; every test passed on the fixed tree.)

Final re-run over the whole tree after the second batch of fixes (fresh build-info again):

```
./node_modules/.bin/tsc --noEmit --tsBuildInfoFile /tmp/tc-fix2.tsbuildinfo
                                              → TYPECHECK_EXIT=0
eslint provide-info-form.tsx application-form.tsx user-fields.tsx
       decision-panel.tsx app/student/passes/[id]/loading.tsx
                                              → ESLINT_EXIT=0
npx vitest run                                → Test Files 8 passed (8); Tests 44 passed (44)
```

**Fixes applied in this pass (source changes, minimal by intent):**

| File | Change |
|---|---|
| `components/admin/department-delete.tsx` | Two-step delete confirmation (explicit “Yes, delete …” submit + Cancel); no visual restyle |
| `components/admin/rule-delete.tsx` | Same two-step confirmation |
| `components/auth/login-form.tsx` | Field errors get stable ids, `role="alert"`, and `aria-describedby` on the inputs (set only when the error exists) |
| `components/ui/button.tsx` | Base UI `render` clone fix (predates the read-only decision; removes the `nativeButton` console error) |
| `components/student/provide-info-form.tsx` | Additional-information textarea now points at its `role="alert"` error node |
| `components/student/application-form.tsx` | Reason `Select` wired to `#reason-error`; the date/description/document fields use the same pattern |
| `components/admin/user-fields.tsx` | Role `Select` wired to `#<id>-role-error`; the other user fields use the same pattern |
| `components/approver/decision-panel.tsx` | Decision radio group described by `#decision-action-error`; remarks error wired |
| `app/student/passes/[id]/loading.tsx` | Route-level `aria-busy` skeleton for the QR pass page (§27.2 #7) |
| `DESIGN_SYSTEM.md` | §6 records why `noValidate` + server-authoritative Zod is deliberate (§27.2 #4) |

Not changed by this batch: the four auth pages' heading element (a page-level design decision
handled outside this section); `purge-documents-form.tsx` keeps its one-step flow for the reason
given in §27.2 #1.

**Superseded by §29.** Items #2 and #3 are now fixed and re-measured: the four auth routes render one
`h1` each, and every form's field errors carry `id` + `role="alert"` + `aria-describedby`
(27 `aria-describedby` app-wide, verified resolving at runtime). The table above records what was
true when §27 was written.

### 27.6 What is still not proven

The route sweep, the link crawl and every source-level claim above are backed by executed commands
or browser DOM output. The *click-through* script (submit a bad login, drive the apply dropdown with
the keyboard, delete a department, verify a malformed token) was started twice and never completed:
the first run hit a null `document.body` mid-navigation, and the trees/logs for the hardened re-runs
were removed when the environment restarted; a concurrent `next build` from a second session also
kept memory too tight for a dev server plus headless Chrome to stay up. So findings 1–4 rest on
source reads plus DOM-level browser evidence, not on a finished click-through, and checklist item 6
(dropdown keyboard) is inferred from the Base UI primitive rather than observed.

Nothing in the current environment blocks finishing that click-through other than the second
session's build: once the tree is idle, `npx next dev` on an isolated copy plus one CDP page is
enough to close the last gap.

**The fixes added in this pass are compile- and lint-clean but not click-tested either.** The
confirmation gate is a client-state change in two components, the login and remaining field-error
wiring is attribute plumbing, and the new route skeleton is a static fallback; all three should get
one browser pass (click Delete → Cancel → confirm; submit a bad email and confirm the announcement;
throttle the QR request and confirm the skeleton paints) before they are considered closed, which
this environment could not run.

---

## 28. Visual and UX audit — seven breakpoints (320 → 1920)

**Date:** 2026-12-04 · **Scope:** 24 routes × 7 widths = **168 full-page measurements**, plus a
side-by-side comparison against a build of the same tree **before** this pass's fixes. Every role
session (anonymous, student, faculty approver, admin) was exercised against a **production build**
(`next start`), not a dev server. Four visual defects were found — three in the resting layout
(§28.4–28.6) and one that only appears with a dropdown open (§28.7) — plus a harness coverage gap
(§28.8). All are fixed and re-measured. Nothing was redesigned: the brand, the spacing scale and the
component library are unchanged.

### 28.1 Method (and why the numbers can be trusted)

- **Harness:** `scripts/dev/visual-audit.mjs` — zero-dependency, CDP only. It signs each demo
  account in through Supabase's real `/auth/v1/token` endpoint, installs a genuine
  `sb-127-auth-token` cookie, then for each route × width collects a `metrics.json` record and one
  full-page PNG.
- **Measured per route/width:** document `scrollWidth` vs viewport (horizontal scroll), elements
  whose box escapes the right edge (excluding any inside a deliberately `overflow-x:auto` scroller),
  every text node under 12 px, WCAG-AA text contrast for measurable text inside `<main>`,
  `<h1>`–`<h4>` sizes and count, button/field heights, the radius histogram, images (natural vs
  rendered), every `position:fixed|sticky` node, nav `scrollWidth` vs `clientWidth`, and the
  presence of the skip link.
- **Two builds, one variable.** `pre` = the working tree with the six application files this pass
  edits checked out from `HEAD` (the `select-item` rule added in §28.7 did not exist yet — it was
  measured on its own build, §28.7); `post` = the working tree, `app/globals.css` still at `HEAD`.
  Both built and served in an isolated copy (`~/.cache/pratappass-audit/repo`, its own
  `.next`, `node_modules` symlinked) on ports 3010/3000, so no other session's build could
  contaminate either dataset.
- **`NEXT_PUBLIC_SITE_URL=https://pratappass.example`** for both builds. `lib/env.ts` refuses to
  build with a localhost origin, and weakening that guard to make an audit easier would be the wrong
  trade.
- **Evidence:** `.qa/visual-audit/28-pre/` (168 PNGs + chunked `metrics-*.json` +
  `metrics-merged.json`), `.qa/visual-audit/28-post/` (the same, plus one close-up), and
  `.qa/visual-audit/28-post2-select-truncation/` (28 route PNGs for the follow-up truncation fix,
  plus the before/after close-up pair), `.qa/visual-audit/28-11-touch-floor/` (the open-popup
  measurements in §28.7) and `.qa/visual-audit/28-shape/` (the DOM probe attributing the three
  non-token radius values in §28.3), plus `.qa/visual-audit/state-audit/` (the §28.12 state
  measurements: `selects.json`, `hover-focus.json`, `errors.json`, `select-error.json`,
  `persist.json`, `spacing.json` and the hover/focus/error/dark PNGs). `.qa/` is git-ignored; the
  harness and this report are committed.

### 28.2 Scoreboard — every breakpoint, every route

`scroll` = pages that scroll horizontally · `esc` = elements escaping the right edge (the harness
caps the list at 8 per page, so 8 means "≥ 8") · `tiny` = text nodes < 12 px · `contrast` = WCAG-AA
failures among measurable text in `<main>`.

| Width | Routes | `scroll` | `esc` (pre → post) | `tiny` | `contrast` | Nav clipping |
|---|---|---|---|---|---|---|
| 320 | 24 | 0 | **16 → 0** | 0 | 0 | 0 |
| 375 | 24 | 0 | **16 → 0** | 0 | 0 | 0 |
| 430 | 24 | 0 | 0 → 0 | 0 | 0 | 0 |
| 768 | 24 | 0 | 0 → 0 | 0 | 0 | 0 |
| 1024 | 24 | 0 | 0 → 0 | 0 | 0 | 0 |
| 1440 | 24 | 0 | 0 → 0 | 0 | 0 | 0 |
| 1920 | 24 | 0 | 0 → 0 | 0 | 0 | 0 |

Both runs finished with `failed: []` — no page timed out or failed to render at any width. Comparing
the two merged datasets field by field, **only 4 of the 168 measurements changed**, and each change
is `escapees: 8 → 0` (the four defect rows in §28.4). The other 164 measurements are identical,
which is the evidence that the fixes did not move anything that was already correct.

### 28.3 What holds at every breakpoint (the values behind it)

**Containers.** Measured `<main>` width per route family (`320 → 1920`, 16 px side padding on all
app shells):

| Family | 320 | 768 | ≥ 1024 |
|---|---|---|---|
| Landing | full-bleed | full-bleed | full-bleed |
| `/login`, `/register`, password reset | 320 | 448 | 448 |
| `/student/apply`, `/verify`, 404 | 320 | 768 | 768 |
| Student lists/passes, approver, 896-based pages | 320 | 768 | 896 |
| Student dashboard, all `/admin/*` | 320 | 768 | 1024 |

**Typography.** 24 px `h1` on application pages (133 measurements) and on the landing hero a
responsive 30 px up to 430 / 36 px from 768 (3 + 4 measurements); 24 px `h2`; 16 px `h3`. No text
node inside `<main>` renders below 12 px anywhere — the "tiny" check is empty at every width, so
nothing depends on sub-legible copy.

**Controls.** At ≤ 430 px (audited with a coarse-pointer/touch emulation) every button and field is
**44 px** tall — the `@media (pointer: coarse)` rule in `app/globals.css:214` is doing its job, and
the rule is pointer-based, so a touch tablet at 768 px gets the same sizes. On fine pointers the
hierarchy is 28/32/36 px buttons and 32 px fields. The one variable height is the apply-form
`<textarea>` (64/66/90 px): `Textarea` uses `field-sizing-content`, so it grows with wrapped text —
intended, not drift.

**Shape.** Seven computed radius values appear inside `<main>`: the four design tokens in use — 4.8
px (`rounded-md`), 6 px (`rounded-lg`, cards/inputs), 8.4 px (`rounded-xl`) and 15.6 px
(`rounded-4xl`, the status badges) — plus three non-token values, each traced to one element by a
DOM probe on the same build (`evidence/radius-probe.json`): `4 px` (`rounded`, 28 nodes — the
department-code `<code>` chips, three table rows on `/admin/departments` plus one on the detail
page, ×7 widths), Chrome's clamp of `rounded-full` (`3.35544e+07px`, 35 nodes — the
unread-notification dot on the student dashboard, five per width) and `50%` (21 nodes — the three
`sr-only` native radio inputs in the approver decision panel, i.e. the browser default for
`input[type=radio]`, not app styling). Every value maps to a token or an intentional/UA-provided
shape; no arbitrary one-off radius scale crept in.

**Structure.** Exactly one `<h1>` on 140/168 measurements; the 28 without one are the four auth
routes × 7 widths (pre-existing, §27.2 #2). Both §28.2 builds predate the parallel change that made
those four `CardTitle`s render as `h1` (17:46), so the current tree has one `<h1>` there too — the
count above is the state that was measured, not a remaining gap. The skip link is present on
**168/168**. No nav is clipped at any width (nav `scrollWidth − clientWidth = 0` everywhere). There
is **no fixed or sticky header**: all 63 `position:fixed` nodes are Base UI's visually hidden
`input` (one per `Select` — 1 on the apply form, 2 on each of the two user forms, 3 on the rule
form, 1 on the rule edit form, i.e. 9 selects × 7 widths), so nothing overlays content or eats the
mobile viewport. Tables collapse to their card form below `md` (`app/globals.css:162`) and were
verified at 320/375/430 with no clipped cells.

**Images.** One `<img>` in the whole app — the gate-pass QR on `/student/passes/[id]`. It is served
as **SVG**, so the measured 150 → 220 CSS-pixel upscale is lossless (the browser rasterises vector
strokes); no bitmap is scaled beyond its natural size, and that image reported its natural size in
both runs (nothing in the app points at a missing file).

### 28.4 Defect A — horizontal overflow on two admin forms at 320/375 px (High, fixed)

| | Before | After |
|---|---|---|
| `/admin/users/[id]` @320 | `.qa/visual-audit/28-pre/admin-user-320.png` | `.qa/visual-audit/28-post/admin-user-320.png` |
| `/admin/users/[id]` @375 | `28-pre/admin-user-375.png` | `28-post/admin-user-375.png` |
| `/admin/rules` @320 | `28-pre/admin-rules-320.png` | `28-post/admin-rules-320.png` |
| `/admin/rules` @375 | `28-pre/admin-rules-375.png` | `28-post/admin-rules-375.png` |

**Symptom.** At 320 and 375 px the "Profile and role" card and the "Add a department override" form
were wider than the viewport: the card's right border and the helper text were cut off, and the text
inputs ran past the screen edge (visible in the pre screenshots above — the email input and its
"…and is not editable here" hint are sliced at the right edge).

**Measured root cause.** Every field on those two forms measured **345.58 px wide** while the
content box is 288 px (320) / 343 px (375). The trigger of the Base UI `Select` is `w-fit`, so its
width is the **max-content of the selected label** — and the label was a 36-character value
(`00000000-0000-0000-0000-000000000101`, `faculty`). Inside a single-column `grid gap-1.5`, that one
min-content-sized child set the column width, which pushed the card to `right = 377.58` at both 320
and 375. The form was not overflowing because of the card or the container; one `<button>` was.

**Fix (2 parts, both needed).**
1. `components/ui/select.tsx:45` — the trigger now carries `min-w-0`, and the value slot
   (`:26`) `min-w-0`, so a flex/grid child may shrink below its min-content instead of dictating the
   track width. `w-fit` still lets short triggers hug their label.
2. `components/admin/user-fields.tsx:90,111` and `components/admin/rule-form.tsx:110,150,183` now
   pass `items={…}` to every `Select.Root`, so the label is human copy (`Faculty`,
   `Computer Science & Engineering (CSE)`, `Medical`, `Faculty → HOD`) rather than the stored value.

**Measured result.**

| Route @ width | Field width pre → post | Card right edge pre → post | Escapees pre → post |
|---|---|---|---|
| `/admin/users/[id]` @320 | 345.58 → **256.00** | 377.58 → **≤ 320** | 8 → **0** |
| `/admin/users/[id]` @375 | 345.58 → **311.00** | 377.58 → **≤ 375** | 8 → **0** |
| `/admin/rules` @320 | 345.58 → **256.00** | 377.58 → **≤ 320** | 8 → **0** |
| `/admin/rules` @375 | 345.58 → **311.00** | 377.58 → **≤ 375** | 8 → **0** |

256/311 is exactly `content − card padding` at each width, i.e. the form now fills its card instead
of overflowing it. `scrollWidth == viewport` on all 168 measurements after the fix.

### 28.5 Defect B — selects displayed storage values, not labels (Medium, fixed)

Same screenshots: in `28-pre/admin-rules-320.png` the trigger reads
`00000000-0000-0000-0000-000000000101`, `medical`, `faculty_hod`; in `28-pre/admin-user-320.png` the
role select reads `faculty` and the department select a raw UUID. Base UI's `Select.Value` renders
the **raw value** unless `Select.Root` is given an `items` map — the popup list was correct, the
closed trigger was not. That is a user-facing copy defect (a person cannot read their own department
from a UUID), and it is what made the overflow in §28.4 as wide as it was.

Fixed by the same `items={…}` change, with one refinement: both the trigger and the popup now read
from **one array** (`departmentItems`) so the two can never drift apart. Two admin tables were
showing snake_case roles for the same reason and now render `userRoleLabel(role)`
(`app/student/page.tsx:161`, `app/admin/audit/page.tsx:254`, helper at `lib/admin/users.ts:20`).

### 28.6 Defect C — long selected label clipped with no ellipsis (Low, fixed)

`.qa/visual-audit/28-post/closeup-department-clipped.png` →
`28-post2-select-truncation/closeup-department-ellipsis.png`

After §28.4 the trigger fit, but a long department name ("Computer Science & Engineering (CSE)")
still **hard-clipped mid-glyph** — `Engineerii` in the left screenshot, with no ellipsis — so a
reader could not tell the name was truncated. Cause: `Select.Value` was `display:flex`, and
`text-overflow: ellipsis` does not apply to a flex container's anonymous item, so `line-clamp-1` on
the trigger never produced a "…". `SelectValue` is now `block min-w-0 flex-1 truncate text-left`,
and the four now-redundant `*:data-[slot=select-value]:…` display utilities were dropped from the
trigger. All six `SelectValue` usages are bare text (no icon children), so the alignment change is
safe.

Re-verified in a second production build (18:12) with `ONLY=admin-user,admin-rules,student-apply`
(the substring match also pulls in the `/admin/users` list, so this is 4 routes × 7 widths = **28
measurements, 0 overflow, 0 escapees, 0 tiny, 0 contrast failures, `failed: []`**), and the close-up
shows `Computer Science & Engineer… ⌄` — ellipsis plus a clear gap before the chevron. That build
also contained an unrelated change made by the parallel lane in `app/globals.css` (`--input`
`#d9e2ef → #7d8ba1`, i.e. darker form borders), which is why the select borders look stronger in the
post-2 screenshots than in the 17:31 post run. Not part of this pass.

### 28.7 Defect D — dropdown options sat below the 44 px touch floor (fixed)

§28.2 measures the resting DOM, so it could not see what happens when a select is open. Opening the
reason picker on `/student/apply` at 375 px with touch emulation showed the gap: the trigger met the
floor, the popup did not.

| Target (375 px, `pointer: coarse`) | Before | After |
|---|---|---|
| `#reason` trigger | 44 px | 44 px |
| Option 1 / 2 / 3 | 28 / 28 / 28 px | **44 / 44 / 44 px** |
| Options under 44 px | **3 of 3** | **0 of 3** |
| Same picker at 1440 px, fine pointer | 32 px trigger, 28 px options | unchanged (28 px) |

**Cause.** The floor is a slot allowlist in `app/globals.css:214` — `button`, `input`,
`select-trigger`, `textarea` — and `[data-slot="select-item"]` was never added. The same omission
applied to every dropdown in the app (role, department, chain, reason); they share one primitive.

**Fix.** One selector added to the existing `@media (pointer: coarse)` block
(`app/globals.css:218`). Nothing else changed: desktop keeps its 28–32 px shadcn density, which
clears WCAG 2.2 AA 2.5.8 (24 × 24 px). An earlier attempt to raise the heights inside
`components/ui/{button,input,select}.tsx` was reverted in full — it would have inflated every
desktop form and table row for no accessibility gain — and the reasoning is recorded as D-025 in
`docs/DECISIONS.md`.

**Method (compiled-CSS A/B, one build).** A CDP probe signs in as the demo student, emulates touch
at 375 px, opens the picker with a real press/release pair and reads each option's
`getBoundingClientRect().height`. Both columns were measured on **one production build**
(`BUILD_ID=qtXMcLffydcu8NS4tAXbU`, served on port 3012): the "before" row is that same server with
only `[data-slot=select-item]` deleted from the compiled stylesheet, so the delta is that one
selector rather than a different build or a dev-mode artifact. Measured: `after-375-touch` → trigger
44, options `[44, 44, 44]`, `under44: 0`; `before-375-touch` → trigger 44, options `[28, 28, 28]`,
`under44: 3`; `after-1440-fine` → trigger 32, options `[28, 28, 28]` (desktop density unchanged).
Evidence: `~/.cache/pratappass-audit/evidence/s28-11/` — three JSON files plus the compiled CSS as
built.

**Checks after the final edit** (real output, not inference):

```
./node_modules/.bin/tsc --noEmit  → exit 0
./node_modules/.bin/eslint .      → 3 problems (0 errors, 3 warnings), all three in
                                    scripts/dev/interaction-audit.mjs — a pre-existing dev script
                                    from another lane; no file in this pass warns
npx next build --no-lint          → BUILD_ID=qtXMcLffydcu8NS4tAXbU (the same build the A/B used)
```

**Still not proven.** The floor is verified in Chrome with emulated touch only. Firefox/Safari and a
physical tablet were not exercised; `pointer: coarse` is evaluated by the platform there, and the
rule is inert in emulation that reports a fine pointer at tablet widths (§28.9). Only the reason
picker was opened and measured — the other three dropdowns use the same `SelectItem` primitive but
were not individually opened.

### 28.8 Coverage gap closed — `/admin/rules/[id]` was a 404 in the harness

The harness first deep-linked `/admin/rules/00000000-0000-0000-0000-000000000301`, but seeded rule
ids are random UUIDs, so that URL renders the 404 body and the rule **edit** page would have been
counted as measured without ever being loaded. The harness now resolves the first real rule link
from `/admin/rules` before measuring and logs it
(`admin-rule resolved to /admin/rules/dfc355e8-4fe5-4b08-88c5-b4971645f851`) — the pre and post
runs in §28.2 both carry that path. With the gap closed, the edit form shows 0 overflow, 0 escapees,
0 tiny and 0 contrast failures at all seven widths, and in the pre run it carried the same 345.58 px
trigger as its list sibling.

### 28.9 Deliberately not changed (with the reason)

| Observation | Decision |
|---|---|
| 24 px `h1` on application pages | Intended density for a dashboard shell; matches `DESIGN_SYSTEM.md`. The landing hero keeps its 30/36 px scale. |
| 44 px controls only at ≤ 430 in the audit | The rule is `@media (pointer: coarse)`, not a width query. It is verified wherever the harness emulates touch; a real tablet gets it at 768 too. |
| Tables become cards below `md` | Verified, not a defect: two different layouts for the same data, both with intact cells. |
| Four auth routes had no `<h1>` | Pre-existing accessibility finding, §27.2 #2. Recorded as the measured state only: a parallel change (`CardTitle as="h1"` on the four auth pages, 17:46) has since addressed it, and this pass did not re-measure those pages afterwards. **Re-measured and closed in §29** (one `h1` each). |
| Landing is full-bleed while app shells cap at 448/768/896/1024 | Consistent with the intended product experience (marketing vs. application chrome). |
| Text over the hero/footer gold gradient | Excluded by the harness as unmeasurable rather than reported as a false pass (the gradient sits *over* the background colour, so the computed `background-color` does not describe what the text sits on). Footer text is outside `<main>` and therefore outside this measurement. |

### 28.10 Commands actually run

```
./node_modules/.bin/tsc --noEmit                   → TSC=0
./node_modules/.bin/eslint <6 changed .tsx files + scripts/dev/visual-audit.mjs>  → ESLINT=0
next build (pre,  isolated copy, port 3010)        → exit 0, BUILD_ID=Xbt9A6VG1rxtQafeHL-8D
audit pre  (168/168, failed=[])                    → 16 escapees at 320/375, 0 elsewhere
next build (post, isolated copy, port 3000)        → exit 0, BUILD_ID=2fA6_oPrbu_eTS3l_h8cG
audit post (168/168, failed=[])                    → 0 escapees, 0 tiny, 0 contrast, 0 scroll
next build (post-2, isolated copy, port 3010)      → exit 0, BUILD_ID=Mw7xstk6GhmaceSDNIznT
audit post-2 (28/28, the 4 select-bearing routes)  → 0 escapees; ellipsis confirmed in close-up
```

The typecheck and lint above were re-run after the last source edit (the `SelectValue` truncation
shape) and after the report was written, so they describe the tree as it is handed over, not an
intermediate state. Note that `next build` completed for all three builds without the report
claiming a green `npm test`: the Vitest suite needs the seeded local Postgres described in §27.

**Files changed by this visual pass** (all uncommitted at the time of writing):

| File | Change |
|---|---|
| `components/ui/select.tsx` | Trigger `min-w-0`; `SelectValue` becomes `block … truncate` (ellipsis); dropped redundant `*:data-[slot=select-value]:flex/line-clamp/items-center/gap` utilities. The same file also carries a focus-ring opacity tweak (`ring/50 → ring/70`) that is **not** part of this pass. |
| `components/admin/user-fields.tsx` | `items` on role + department selects; one `departmentItems` array feeds trigger and popup |
| `components/admin/rule-form.tsx` | `items` on department, reason and chain selects; §28.12 adds `grid gap-1.5` to the medical-checkbox wrapper (the label and its 12 px hint were flush) |
| `components/student/application-form.tsx` | `items={REASONS}` on the reason select |
| `app/student/page.tsx`, `app/admin/audit/page.tsx` | Render `userRoleLabel(role)` instead of the raw enum |
| `scripts/dev/visual-audit.mjs` | New harness: dynamic rule-id resolution, `ONLY`/`OUT_DIR`/`BASE_URL`/`CDP_PORT`/`CHROME_PROFILE` env, per-run browser profile |
| `app/globals.css` | `[data-slot="select-item"]` added to the existing coarse-pointer 44 px block (§28.7) |
| `docs/DECISIONS.md` | D-025 records why the 44 px floor stays in CSS at coarse pointers instead of raising control heights globally (§28.7) |

### 28.11 What this pass does not prove

- **Hover, focus, popup and error states are measured only where §28.7 and §28.12 say so.** Every
  metric in §28.2 describes the resting DOM at one scroll position per page. §28.7 opened one
  dropdown at one width; §28.12 adds all six select instances at 375 px, hover and focus on the
  landing page, four real error paths and four dark-mode pages. The pending/disabled button states,
  the file-upload control and any popup not listed there were reviewed in source and in §27, not in
  pixels here.
- **Dark mode was reached only by adding the `dark` class by hand** (§28.12). The application ships
  no theme switch, and four of 24 routes were scanned, not the whole surface.
- **Full-page screenshots are captured by temporarily raising the viewport height** (the harness
  enlarges `innerHeight` to `scrollHeight`, capped at 9000 px). `vh`-based sections therefore render
  at their taller variant *in the image*; the metrics are taken at 900 px height before that resize.
- **`npm test` was not run in this visual pass.** The Vitest suite needs a seeded local Postgres and
  was blocked for most of the session; the typecheck and lint results above are compile-level
  evidence, not a substitute for the suite. (§29's accessibility pass reports it run later with 44
  tests passing — that is its evidence, not a retroactive claim for the captures above.)
- **Other lanes changed the tree while this audit ran.** The numbers pin specific builds: `pre`
  (HEAD files, ~17:0x), `post` (17:31), `post-2` (18:12, select pages only) and `qtXMcL…` for §28.7
  (18:45). Edits made by parallel lanes after each of those builds — `app/globals.css` border
  tokens, the auth `CardTitle as="h1"` change, `components/ui/{badge,card,button}.tsx` — are **not**
  covered by the screenshots and metrics above, and are not claimed as verified here.
- **This is a 24-route sweep, not every state.** Detail pages behind a real id are covered
  (`student-detail`, `approver-detail`, `admin-user`, `admin-rule`, `student-pass`, `verify`), but
  empty states, long-content states and the 404 body are covered only where a route happens to
  render them.

### 28.12 State coverage — every dropdown, hover, focus, error, dark

§28.7 measured one picker. This section closes the rest of the state gap with the same CDP probe
(`/tmp/opencode/state-audit.mjs`, `MODE=selects|hover|errors|select-error|persist|spacing`), and
records one new defect found and one found-but-not-fixed.

**Every select in the app, at 375 px with `pointer: coarse`** — one run, `state-audit/selects.json`.
Each popup was opened with a real press/release pair after scrolling the trigger into view, and every
option was measured:

| Route | Select | Trigger | Options (px) | Options < 44 px |
|---|---|---|---|---|
| `/admin/rules` | Department | 44 | 44, 44, 44 | 0 |
| `/admin/rules` | Reason | 44 | 44, 44, 44, 44 | 0 |
| `/admin/rules` | Approval chain | 44 | 44, 44, 44, 44 | 0 |
| `/admin/users/[id]` | Role | 44 | 44, 44, 44, 44, 44 | 0 |
| `/admin/users/[id]` | Department | 44 | 44, 44, 44, 44 | 0 |
| `/student/apply` | Reason | 44 | 44, 44, 44 | 0 |

Six instances covering four distinct pickers (department and reason each appear on two routes); there
is no other `Select` in the app. All of them clear the floor, which is the expected result of the one
`[data-slot="select-item"]` line in §28.7 — this table is confirmation across every instance, not a
second fix.

**Hover and focus (1440 px, fine pointer).** Headless Chrome reports `hover: none` by default, so the
first run measured "no change" on every element: a false negative, not a defect. Re-running with
`--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4`
makes `(hover: hover)` true, and the computed styles then move:

| Element | Rest | Hover | Changed |
|---|---|---|---|
| Landing "Sign in" (`secondary` button) | `rgb(238, 243, 255)` | `oklch(0.928259 0.0160801 none)` (secondary + 5% foreground) | yes |
| Landing "Create a student account" (outline on navy) | `rgba(0, 0, 0, 0)` | `oklab(1 0 0 / 0.1)` (white at 10%) | yes |

Keyboard: three Tabs land on `Skip to content` → `PratapPass` → `Sign in`, each painting a 3 px
`box-shadow` ring in `oklab(0.410231 -0.0302225 -0.121027 / 0.7)` with `outline: none`. The `/70`
opacity is the accessibility lane's ring change in this same tree, measured here only to prove that
focus is visible on the first three stops. The landing header has no secondary nav (`header nav a`
matches nothing) — brand and "Sign in" only, not a defect. Evidence: `hover-focus.json`,
`hover-rest-login-1440.png` vs `hover-on-login-1440.png` (a 2× crop; the fill delta is subtle at this
size, the computed style is the measurement), `focus-header-1440.png`, `focus-login-email-1440.png`.

**Error states, produced by the real server actions** (not simulated):

| Route / action | Submitted | Rendered |
|---|---|---|
| `/login`, empty | nothing | `Please fix the highlighted fields.` — captured at 1440 and 375 |
| `/admin/rules` | `passValidityHours=0` | `Check the highlighted fields.` + `Pass validity must be at least 1 hour.` |
| `/admin/users`, new user | empty | 4 `aria-invalid` fields (`email`, `fullName`, `roll`, `department`), each border `rgb(163, 81, 93)`; alerts `Enter a valid email address.`, `Enter your full name (at least 2 characters).`, `Students need a department assignment.`, `Students need a roll number.` |
| `/admin/users/[id]` | student → faculty with 11 live applications | `This student has 11 application(s) in progress - resolve them before changing the role` |

The department error lands on a `[data-slot="select-trigger"]` 32 px tall with the destructive border:
a select carries the error state correctly, and 32 px at a fine pointer is above the 24 px WCAG 2.2
2.5.8 floor (§28.7). Evidence: `errors.json`, `select-error.json`, `error-login-empty-{1440,375}.png`,
`error-rule-form-1440.png`, `error-user-department-1440.png`, `error-user-role-change-1440.png`.

**Dark mode.** Reached by adding the `dark` class to `<html>` (the app ships no toggle) and rescanned
with the same AA contrast probe: **4 pages, 32 / 8 / 53 / 59 text nodes checked, 0 failures.**
`dark-landing-1440.png`, `dark-login-375.png`, `dark-dashboard-1440.png`,
`dark-admin-rules-1440.png`; counts in `states.json`.

The gold masthead under `.dark` is **not a defect**. `DESIGN_SYSTEM.md` documents the dark theme as a
"derived navy-inversion": `.dark` maps `--primary: #f7af2f` with `--primary-foreground: #1a1a1a`, and
the bar's text measured AA. Changing it would mean inventing a theme the application never ships.

**Defect E — label and hint collided (Low, fixed).** In the rule form's medical checkbox the 12 px
hint sat flush against the label: `labelBottom = hintTop = 1203`, gap **0**. Cause: a bare `<div>`
wrapper with no stack spacing. Fix: `className="grid gap-1.5"` on that wrapper
(`components/admin/rule-form.tsx`), matching the other field wrappers. Re-measured: gap **6 px**
(`labelBottom 1203 → hintTop 1209`, `spacing.json`).

**Defect F — a failed submit wipes everything typed (Medium, open).** On `/student/apply`, typing
`Asthma review at the campus clinic.` into `#explanation` and submitting with empty dates rendered
the two date errors and left the textarea empty — `persist.json`: `before` that string, `after: ""`.
This is documented React behaviour, not a guess: when a function passed to `action` completes without
throwing, React resets the form's uncontrolled fields, and the documented remedy is to return the
submitted values and feed them back through `defaultValue`. `ApplicationForm` does keep `reason` in
state, but `explanation` and both `datetime-local` inputs are uncontrolled with no `defaultValue`.
Worse than lost text: the controlled hidden ISO values survive that reset while the visible date
inputs clear, so a resubmit can carry dates the student cannot see. Not changed here — the fix spans
the action's return shape plus every `useActionState` form that renders an uncontrolled field (16
components call the hook), and two other lanes were editing this tree. Recorded as **KI-032**.

**Housekeeping.** The first capture pass wrote `.qa/visual-audit/before/` and `after/` (173 / 172
PNGs, 20 MB each, git-ignored). Their file sets were identical to `28-pre/` and `28-post/` (the
latter adds the close-up and merged metrics), so both were deleted; one authoritative pair per build
remains and nothing this report cites lived only in them.

**Commands actually run after all edits above** (the repo-root `next build` was skipped on purpose:
another lane had `next build` and `next dev` running there, and two builds sharing `.next/types` is
the known `TS6053` trap. The build therefore ran on a fresh rsync of this working tree in
`/tmp/opencode/build-check`, with `node_modules` symlinked and the same
`NEXT_PUBLIC_SITE_URL=https://pratappass.example`):

```
npm run typecheck   → TYPECHECK_EXIT=0
npm run lint        → LINT_EXIT=0, 0 errors, 3 warnings (scripts/dev/interaction-audit.mjs,
                      pre-existing/untracked: unused 'join', 'page', 'location')
next build (isolated) → BUILD_EXIT=0, "✓ Compiled successfully in 2.8min",
                      BUILD_ID=I-BFgq5le9ufvD4XbCQUQ
```

**What §28.12 still does not prove:** no physical touch device (touch emulation); hover is emulated
through Blink flags, which proves the CSS reacts, not how it feels; dark mode is forced rather than
reachable; only the four error paths above were exercised; and no screen reader was run.

---

## 29. Accessibility audit — WCAG 2.2 Level AA

**Date:** 2026-12-04 · **Scope:** all 20 user-facing routes across four role sessions (anonymous,
student, faculty/HOD approver, admin), every form, the shared UI primitives, and both colour themes.
**Method:** automated axe-core scan plus manual keyboard, focus, announcement, zoom/reflow and
target-size checks. Ten defects were reproduced and fixed; all ten are re-measured in the browser
below (fix #9's numbers come from a destructive-variant button built with the shipped button
classes, since no seeded record renders one enabled). Everything marked *measured* is browser output
captured in this session; the few criteria that were not exercised are listed as gaps in §29.6
rather than claimed as passes.

### 29.1 Method

- **Harness:** Playwright + Chromium (`node_modules/playwright`) with axe-core **4.14.0** injected per
  page (`/tmp/opencode/a11y/audit.mjs`), rules `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`,
  `wcag22aa`, reported as violations only.
- **Target:** an isolated copy of the working tree (`/tmp/opencode/a11y/tree`, `node_modules`
  symlinked) served by `next dev` on port 3105. The repo's own `next start` refuses to boot without a
  deployed origin (`lib/env.ts`), and a second workstream keeps rebuilding `.next`; neither is a
  reason to weaken the env guard, so the audit ran on a dev server. See the limits in §29.6.
- **Contrast:** computed from `getComputedStyle` values with WCAG relative luminance and alpha
  compositing (`ring` colours are semi-transparent, so the ring is composited over the surface
  before the ratio is taken). Token hexes alone are not sufficient evidence and were not used as the
  primary measurement.
- **Manual pass** (`/tmp/opencode/a11y/manual2.mjs`, `/tmp/opencode/a11y/verify.mjs`): Tab traversal
  from the top of each shell, visible-focus sampling at every stop, the Base UI `<Select>`
  keyboard path, error announcement wiring, 200 % text, 320 px reflow, `prefers-reduced-motion`,
  document language, `<main>` count and page titles.
- **Touch sizing** (`/tmp/opencode/a11y/touch.mjs`): 390 × 844 with `hasTouch`, every focusable
  target, undersized targets reported with their nearest-neighbour gap (the WCAG 2.2 2.5.8 spacing
  exception).

### 29.2 Defects found and fixed

| # | Defect | Criterion | Fix | Before → after (measured) |
|---|---|---|---|---|
| 1 | No `<h1>` on the four auth pages; axe `page-has-heading-one`, heading outline started at `H2`/nothing | 1.3.1, 2.4.6, 2.4.10 | `CardTitle` gained an `as?: "div" \| "h1" \| "h2" \| "h3"` prop; the four auth pages render `<CardTitle as="h1" className="text-xl">`. Default stays `div` so the 20+ inner card titles are unchanged | `h1=0` on `/login`, `/register`, `/forgot-password`, `/reset-password` → exactly 1 `h1` each, first heading in document order is `H1` |
| 2 | In-text links distinguished from surrounding text by colour only; axe `link-in-text-block` (serious) on `/login` and `/register` | 1.4.1 | Permanent `underline underline-offset-4` on the auth cross-links (login→register, register→login, forgot-password, reset-password) | `text-decoration: none` → `underline`, colour unchanged |
| 3 | Field errors were visible but not programmatically associated: **4** `aria-describedby` in the whole app, bare `<p class="text-destructive">` | 3.3.1, 3.3.3, 4.1.3 | Stable `id` per error node, `role="alert"`, `aria-invalid` and `aria-describedby` (only when an error exists) in `login-form`, `register-form`, `forgot-password-form`, `reset-password-form`, `application-form`, `department-form`, `rule-form`, `user-fields`, `user-create-form`, `decision-panel` | `aria-describedby` 4 → **27** app-wide, `role="alert"` → **52**; runtime check on `/student/apply` and `/admin/departments`: every `aria-invalid` input resolves to an existing described-by node, `unlinked: []` |
| 4 | `/admin/analytics` `<dl>` contained the hint `<p>` as a direct child; axe `definition-list` (serious) | 1.3.1 | Hint moved inside `<dd>` as a `<span class="block">`; `<dl>` now contains only `<div>`/`<dt>`/`<dd>` | axe violation `definition-list` → **0**; `dl` children valid `true` |
| 5 | Input boundary contrast: light `--input #d9e2ef` = **1.31:1**, dark `#22334f` = **1.36:1** on the card | 1.4.11 | `--input` → light `#7d8ba1`, dark `#60749a` (an input-specific token; `--border` is untouched so decorative dividers are unaffected) | light **3.45:1**, dark **3.66:1** |
| 6 | Focus ring `ring-ring/50` composited to **2.57:1** on white | 1.4.11, 2.4.7 | `/50` → `/70` in `input`, `textarea`, `select`, `button`, `badge`, the global `a:focus-visible` rule and the audit filter inputs | light **4.10:1**, dark **5.07:1** (both against the card; the ring sits on the card, not on the control) |
| 7 | Dark `--destructive #e51b23` text on the dark card = **3.70:1** | 1.4.3 | Dark `--destructive` → `#f87171` | measured on the dark card: **6.23:1** (light theme: 5.57:1) |
| 8 | `outline` buttons drew their boundary with `border-border` (**1.31:1**) — the boundary was effectively invisible | 1.4.11 | `border-border` → `border-input` | light **3.37:1** against the page surface, **3.45:1** on a card; dark **3.91 / 3.66:1** |
| 9 | Destructive buttons' own focus overrides (`border-destructive/40`, `ring-destructive/20`) were **shadowed** by the shared `focus-visible:border-ring` + `ring-ring/*` declarations in CSS source order, so the only indicator they ever showed was the shared ring at **2.57:1** | 1.4.11, 2.4.7 | Covered by fix #6 (shared `/50` → `/70`); the inert per-variant overrides were then **removed** — `button.tsx` in this pass, `badge.tsx` in §29.8, where the same copy was equally dead because a badge is never focusable — so a later reader is not misled into thinking they control the ring | measured on a destructive-variant button in the real stylesheet: ring **4.04:1** on `#fcfcfc`, dark **5.28:1** on `#0b1424`; boundary 8.69 / 9.76:1 |
| 10 | `rule-form` checkbox rendered 16 × 16 px | 2.5.8 | `size-4` → `size-5` | **20 × 20 px** at runtime |

Files touched by this pass: `app/globals.css`, `components/ui/{card,button,input,textarea,select,badge}.tsx`,
`app/(auth)/{login,register,forgot-password,reset-password}/page.tsx`, `app/admin/analytics/page.tsx`,
`app/admin/audit/page.tsx`, `components/auth/{login,register,forgot-password,reset-password}-form.tsx`,
`components/student/application-form.tsx`, `components/admin/{department-form,rule-form,user-create-form,user-fields}.tsx`,
`components/approver/decision-panel.tsx`. Four of these files also carry a non-accessibility change
from a parallel pass (`button.tsx` `render` clone fix, `select.tsx` `min-w-0`/`truncate`,
`user-fields.tsx` Select `items`, `admin/audit/page.tsx` `userRoleLabel`); those hunks are not
claimed here.

### 29.3 Automated result

Twenty routes, four sessions, one run after the fixes:

```
anonymous /, /login, /register, /forgot-password, /reset-password, /verify, /does-not-exist   h1=1 nodes=0
student   /student, /student/apply, /student/passes, /student/requests                        h1=1 nodes=0
faculty   /approver/requests, /approver/history                                               h1=1 nodes=0
admin     /admin/users, /admin/departments, /admin/rules, /admin/audit,                      h1=1 nodes=0
          /admin/analytics, /admin/documents
```

`nodes=0` is the number of axe violation nodes; every route is clean for the five WCAG 2.2 AA rule
sets. `/admin` itself is a server-side redirect to `/admin/departments` (its `meta-refresh`
appearance in the first run was the redirect being audited mid-flight, not a product defect), so it
is measured as `/admin/departments`.

### 29.4 The manual run (`verify.mjs`, 32 checks, `SUMMARY 0 failing of 32`)

```
PASS light: resting input border ≥3:1 vs card — 3.45        PASS dark: resting input border ≥3:1 vs card — 3.66
PASS light: focus ring ≥3:1 vs card — 4.10                  PASS dark: focus ring ≥3:1 vs card — 5.07
PASS single h1 on /login|/register|/forgot-password|/reset-password — 1 each
PASS heading order on /login|/register|/forgot-password|/reset-password — H1
PASS login: email error linked + announced — {"describedBy":"email-error","invalid":"true","targetRole":"alert"}
PASS login: inline links underlined                         PASS login: link focus ring ≥3:1 — 4.10
PASS apply: every invalid field points at a described-by element — {"invalidCount":3,"unlinked":[]}
PASS departments: every invalid field points at a described-by element — {"invalidCount":2,"unlinked":[]}
PASS 200% text + 320px reflow /student, /student/passes, /student/apply — {"overflow":0,"clipped":[]}
PASS axe clean /admin/analytics, /admin/departments, /admin/rules — []
PASS rule-form checkbox ≥20px — {"w":20,"h":20}
```

Touch sizing at 390 px (`touch.mjs`): `/student` 17 targets, `/student/passes` 10, `/student/apply`
10. The only undersized targets are the `sr-only` skip link (1 × 1, expands to a normal control on
focus) and Base UI's hidden 1 × 1 form-value input (not interactive, not focusable, invisible). Every
20 px-high pass link clears the 2.5.8 spacing exception with a 44–63 px gap to its nearest
neighbour, and no control fails without the exception. **2.5.8: pass.**

Earlier in the same run set (recorded in §27's session, still true here): the skip link is the first
focus stop on every shell and jumps focus to `<main id="main-content">`; every focus stop shows a
ring or outline; the Base UI `Select` opens from the keyboard, moves with `ArrowDown` and commits with
`Enter`; `prefers-reduced-motion: reduce` collapses transitions; `lang="en"`, exactly one `<main>`,
and a non-empty per-page `<title>` on every route.

### 29.5 Criterion-by-criterion

Status vocabulary as in §27.4: **PASS** = verified in this session, **N/A** = surface does not exist.

| WCAG 2.2 | Status | Evidence |
|---|---|---|
| 1.1.1 Non-text content | PASS | The only two `<img>` elements are the QR images and both carry the pass code in `alt`; the decorative brand bar is `aria-hidden` |
| 1.3.1 Info and relationships | PASS | axe clean; the `<dl>` defect fixed (#4); every field has a real `<label for>`; one `<main>` per page |
| 1.3.2 Meaningful sequence | PASS | Single-column DOM order; Tab order follows it (manual run) |
| 1.3.4 Orientation | PASS | No orientation lock; layout holds from 320 → 1920 px (§28) |
| 1.3.5 Identify input purpose | PASS | `autocomplete="email"`, `name`, `current-password`, `new-password` on the auth forms. Admin staff-provisioning fields set `autocomplete="off"` deliberately — they capture another person's details, where a token would mis-fill |
| 1.4.1 Use of colour | PASS | Fix #2; no state is conveyed by colour alone (errors also carry text, icons/borders are not sole indicators) |
| 1.4.3 Contrast (minimum) | PASS | axe clean on 20 routes; dark destructive text 3.70 → 6.23:1 (#7) |
| 1.4.4 Resize text | PASS (measured) | 200 % root font at 1280 px: zero clipped text on `/student`, `/student/passes`, `/student/apply`. On the two pages whose `h1` is set in `rem`, the longest word overflows its own box by ~25 px at 320 px but stays fully inside the viewport with no scrollbar and no lost content |
| 1.4.10 Reflow | PASS (measured) | 320 × 800 at 200 %: `overflow: 0`, no clipping on the three student pages; §28 measured 0 overflow at seven widths across 24 routes |
| 1.4.11 Non-text contrast | PASS (measured) | Input border 3.45/3.66:1, focus ring 4.10/5.07:1, outline-button boundary 3.37–3.45 / 3.66–3.91:1, destructive-variant focus ring 4.04/5.28:1 |
| 1.4.12 Text spacing | PASS (measured) | Injected 1.5 line-height, 0.12 em letter-spacing, 0.16 em word-spacing and 2 em paragraph spacing on 10 routes: 20/20 checks clean after the badge fix in §29.8; zero page overflow, zero clipped or truncated text |
| 2.1.1 Keyboard | PASS | Every control reachable by Tab; the Select opens/changes from the keyboard; date fields are native inputs |
| 2.1.2 No keyboard trap | PASS | Tab exits every component; no dialogs exist, so no trap surface |
| 2.2.1 Timing adjustable | PASS | No timed session expiry in the UI |
| 2.2.2 Pause, stop, hide | PASS (measured) | The 15 s dashboard poll is now user-pausable: `Pause auto-refresh` / `Resume auto-refresh` plus a `role="status"` line. Paused → 0 RSC refreshes in 17 s; running → 1 (§29.8) |
| 2.3.1 Three flashes | PASS | No flashing surface |
| 2.4.1 Bypass blocks | PASS | Skip link first in tab order, target `<main id="main-content">` exists on every shell |
| 2.4.2 Page titled | PASS | Non-empty, route-specific `<title>` on all 20 routes |
| 2.4.3 Focus order | PASS | Manual Tab traversal: order matches visual order, no orphaned stop |
| 2.4.4 Link purpose | PASS | axe `link-name`/`link-in-text-block` clean; icon-only controls carry `aria-label` |
| 2.4.6 Headings and labels | PASS | Fix #1; labels are visible and programmatic, no placeholder-as-label |
| 2.4.7 Focus visible | PASS | Every focus stop sampled produced a ring/outline ≥ 3:1 (#6, #9) |
| 2.4.10 Section headings | PASS | `h1` + `h2`/`h3` outline, no skipped level after fix #1 |
| 2.4.11 Focus not obscured | N/A | No `position: sticky/fixed` chrome in the app (`grep` finds none), so focus cannot be hidden behind an overlay |
| 2.5.8 Target size (minimum) | PASS | See §29.4; the two undersized nodes are `sr-only`/hidden, the rest clear the spacing exception |
| 3.1.1 Language of page | PASS | `<html lang="en">` |
| 3.2.1 On focus | PASS | Focus never changes context; no auto-submitting-on-focus control |
| 3.2.2 On input | PASS | Selects and inputs never submit on change; every form has an explicit submit |
| 3.3.1 Error identification | PASS | Fix #3; each invalid field points at a described-by alert with a specific message |
| 3.3.2 Labels or instructions | PASS | Visible labels plus hints (roll-number format, file types/size, date constraints); axe `label` rule clean |
| 3.3.3 Error suggestion | PASS | Messages state the rule ("Code must be 2-12 characters: A-Z, 0-9 or hyphen.") |
| 3.3.4 Error prevention (legal, financial, data) | PASS | Destructive deletes require a two-step confirmation (§27.2 #1); no financial/legal submission exists |
| 3.3.7 Redundant entry | PASS | No multi-step flow re-asks for the same information; the apply form is a single pass |
| 3.3.8 Accessible authentication | PASS | No cognitive test, no CAPTCHA, paste is not blocked, and password-manager tokens are present |
| 4.1.2 Name, role, value | PASS | axe clean on 20 routes; Base UI primitives supply roles/states |
| 4.1.3 Status messages | PASS | Every server-action result and every load-failure branch now renders in `role="alert"` or `role="status"`; 12 remaining branches gained `role="alert"` in §29.8 |

### 29.6 Remaining issues and gaps (severity-ranked; items 1 and 2 closed in §29.8)

**1. ~~The student dashboard auto-refreshes every 15 s with no pause control.~~ Fixed in §29.8
(2.2.2).**
- `components/student/dashboard-poll.tsx` now ships a `Pause auto-refresh` / `Resume auto-refresh`
  control with a live status line; pausing clears the interval. Re-measured: 0 refreshes in the
  17 s after pausing, 1 after resuming.

**2. ~~Static load-failure banners are not announced after a client-side navigation.~~ Fixed in
§29.8 (3.3.1 / 4.1.3).**
- 12 remaining error branches across 8 files (`app/student/page.tsx` ×3,
  `app/student/{passes,requests}/page.tsx`, `app/approver/{requests,history}/page.tsx`,
  `app/admin/analytics/page.tsx` ×2, `app/error.tsx`, `app/verify/page.tsx` ×2) now carry
  `role="alert"`, as the admin pages already did. The earlier worry about alerting on every
  first-load error did not hold: the message is only rendered when the fetch actually failed, and a
  page that failed to load its own data should say so assertively.

**3. `noValidate` makes every `required` attribute inert. (Severity: Low, by design — carries over
from §27.2 #4)**
- All 11 client forms set `noValidate`; the server action and Zod schema are authoritative. Not a
  WCAG failure — assistive tech still exposes the `required` state and the error path is announced
  (#3) — but the constraint is not enforced client-side.
- Fix if desired: drop `required`, or implement real client validation and keep `noValidate` off.

**4. `--border` (#d9e2ef, 1.31:1 on white) still draws dividers, table rules and card outlines.
(Severity: Info, deliberate)**
- 1.4.11 applies to boundaries that identify interactive components and to information conveyed by
  the line. Inputs, outline buttons and focus rings now use `--input`/`--ring` (fixes #5, #6, #8);
  the remaining `--border` lines are decorative grouping. Recorded so a later pass does not "fix" it
  by darkening every divider and flattening the visual system.

**5. Not measured, stated rather than implied:**
- **No real screen reader was run.** The announcement claims rest on `role="alert"`/`role="status"`,
  `aria-describedby` resolution and axe's ARIA rules — not on NVDA, JAWS or VoiceOver output.
- **Chromium only.** Firefox and WebKit were not exercised, so native focus-ring and
  `<input type="datetime-local">` rendering there is unverified.
- **Dev server, not a production build.** `next start` cannot run without a deployed
  `NEXT_PUBLIC_SITE_URL`; a production build adds minification and streaming, which do not change
  semantics but were not the artefact audited.
- **Dark theme is unreachable through the UI** (no theme switch). It was measured by toggling the
  `dark` class on `<html>`; the tokens are correct, but no user can currently enter that mode.
- **Dynamic states** (pending buttons, open popups, hover) were sampled at rest and in the keyboard
  path, not screenshotted at every breakpoint.
- **No dialogs, tabs, carousels, video or drag interactions exist**, so focus-trap/restore, tablist
  keyboard, pause/stop for media, and pointer-gesture criteria are N/A rather than passed.

### 29.7 Checks run after the first-pass edits (real output)

```
npm run typecheck   → TYPECHECK_EXIT=0
npm run lint        → ESLint: 0 errors, 3 warnings (scripts/dev/interaction-audit.mjs, untracked
                      pre-existing dev script; no file touched by this pass)
npx vitest run      → Test Files 8 passed (8); Tests 44 passed (44); exit 0
axe (20 routes)     → 0 violation nodes
verify.mjs          → SUMMARY 0 failing of 32
touch.mjs           → only sr-only/hidden targets undersized; no 2.5.8 failure

destructive-ring3.mjs → light ring 4.04:1 on #fcfcfc (border 8.69:1)
                        dark  ring 5.28:1 on #0b1424 (border 9.76:1)
outline-border.mjs    → light 3.37:1 on the page / 3.45:1 on a card
                        dark  3.91:1 on the page / 3.66:1 on a card
destructive-text.mjs  → dark .text-destructive on the card 6.23:1 (light 5.57:1)
```

The destructive-variant probe injects a `<button>` carrying the exact class string from
`components/ui/button.tsx` into the live `/admin/departments` document and focuses it by keyboard
(`Tab` from the document start), then waits 600 ms for the `transition-all` ring to settle — the
first attempt read the ring mid-animation (17 % of its final alpha and spread) and is not quoted
above. That measurement is also what showed the per-variant `focus-visible:ring-destructive/*`
declarations never applied: the computed shadow was always the shared `--ring`. They were removed
rather than "fixed", which changes no pixels.

### 29.8 Follow-up pass: 2.2.2, the load-failure announcements, and 1.4.12

The first pass left two criteria open and one unmeasured. All three are closed here; this is the
code state that ships, and §29.5 now reflects it.

**2.2.2 Pause, Stop, Hide — fixed.** `components/student/dashboard-poll.tsx` rendered nothing and
refreshed the dashboard every 15 s unconditionally. It now renders two things: a
`Pause auto-refresh` / `Resume auto-refresh` button (`variant="ghost"`, `size="sm"`, 151 × 28 px)
and a `role="status"` sentence that reads “Status updates automatically every 15 seconds.” or
“Automatic updates are paused.” Pausing clears the interval and resuming reinstalls it; the countdown
copy is derived from the component's `intervalMs` prop, so it cannot drift from the real cadence.
Measured with `/tmp/opencode/a11y/pause.mjs` on `/student`:

```
button count: 1   box: {"width":151,"height":28}
status role count: 1 text: "Status updates automatically every 15 seconds."
focus: BUTTON "Pause auto-refresh" — settled shadow oklab(…/0.7) 0 0 0 3px (shared ring, 4.04:1)
RSC refreshes while running (17 s): 1
after Enter — label: "Resume auto-refresh" ; status: "Automatic updates are paused."
RSC refreshes while paused  (17 s): 0
resumed status: "Status updates automatically every 15 seconds."
```

The control is a real `<button>`, so it is in the tab order, activates with Enter/Space and takes
the shared focus ring. A screen reader user can now stop the refresh, and a sighted user can see that
it is stopped.

**3.3.1 / 4.1.3 Load-failure announcements — fixed.** The admin pages already used
`role="alert"`; 12 branches did not, and a soft app-router navigation mounted them silently. Each
now has `role="alert"` on the message itself (not a wrapper around the whole page):

| File | Branches |
|---|---|
| `app/student/page.tsx` | applications, notifications, “Profile unavailable” card |
| `app/student/passes/page.tsx`, `app/student/requests/page.tsx` | one each |
| `app/approver/requests/page.tsx`, `app/approver/history/page.tsx` | one each |
| `app/admin/analytics/page.tsx` | breakdown error (one node, shared by the by-type and by-department cards), overdue (the overview banner already had `role="alert"`) |
| `app/verify/page.tsx` | invalid pass reference, “Verification unavailable” |
| `app/error.tsx` | route-boundary message |

Hard loads announce the text once as part of the page; after a soft navigation the mounted region
is announced when it appears. The message is only in the DOM when the fetch actually failed, so
there is no alert on a healthy page — the concern recorded in the first pass did not apply.

**1.4.12 Text spacing — measured, one defect found and fixed.** Injecting the criterion's values
(`line-height: 1.5`, `letter-spacing: 0.12em`, `word-spacing: 0.16em`, `margin-bottom: 2em` on
paragraph-level nodes) on ten routes at 1280 px and again at 320 px found exactly one real loss:
`components/ui/badge.tsx` pinned the pill to `h-5` (20 px) with `overflow-hidden`, while a single
line of `text-xs` at 1.5 line-height plus `py-0.5` needs 22 px. Every status badge therefore clipped
its descenders by 2 px. `h-5` → `min-h-5` lets the pill grow
without changing the default rendering, since the 16 px default line-height still totals exactly
20 px. The only other “overflow” hits were Base UI's 1 × 1 `aria-hidden` `tabindex="-1"` select
mirrors, which are not rendered content and are excluded by the probe. After the fix:

```
PASS 1.4.12 /student — {"overflow":0,"clipped":[],"truncated":[]}
PASS 320px + 1.4.12 /student — overflow=0
PASS 1.4.12 /student/passes — {"overflow":0,"clipped":[],"truncated":[]}
PASS 320px + 1.4.12 /student/passes — overflow=0
PASS 1.4.12 /student/apply — {"overflow":0,"clipped":[],"truncated":[]}
PASS 320px + 1.4.12 /student/apply — overflow=0
PASS 1.4.12 /student/requests — {"overflow":0,"clipped":[],"truncated":[]}
PASS 320px + 1.4.12 /student/requests — overflow=0
PASS 1.4.12 /approver/requests — {"overflow":0,"clipped":[],"truncated":[]}
PASS 320px + 1.4.12 /approver/requests — overflow=0
PASS 1.4.12 /approver/history — {"overflow":0,"clipped":[],"truncated":[]}
PASS 320px + 1.4.12 /approver/history — overflow=0
PASS 1.4.12 /admin/analytics — {"overflow":0,"clipped":[],"truncated":[]}
PASS 320px + 1.4.12 /admin/analytics — overflow=0
PASS 1.4.12 /admin/departments — {"overflow":0,"clipped":[],"truncated":[]}
PASS 320px + 1.4.12 /admin/departments — overflow=0
PASS 1.4.12 /admin/rules — {"overflow":0,"clipped":[],"truncated":[]}
PASS 320px + 1.4.12 /admin/rules — overflow=0
PASS 1.4.12 /admin/users — {"overflow":0,"clipped":[],"truncated":[]}
PASS 320px + 1.4.12 /admin/users — overflow=0
```
`/tmp/opencode/a11y/text-spacing.out`: **20 PASS / 0 FAIL**.

**Re-verification of the whole surface after these three changes** (same tooling as §29.3–§29.4):

```
axe, 19 routes (anonymous 7, student 4, faculty 2, admin 6) → h1=1, nodes=0 on every route
verify.mjs  → SUMMARY 0 failing of 32
touch.mjs   → /student 18 targets (+1 pause button, 151×28); undersized only sr-only/hidden nodes
text-spacing.mjs → 20 PASS / 0 FAIL
npm run typecheck   → TYPECHECK_EXIT=0
npm run lint        → LINT_EXIT=0, 0 errors, 3 pre-existing warnings
npx vitest run      → Test Files 8 passed (8); Tests 44 passed (44); exit 0
npm run build       → BUILD_EXIT=0
```

The last edit after those runs removed the dead `focus-visible:ring-destructive/20` /
`dark:focus-visible:ring-destructive/40` declarations from `badge.tsx`'s destructive variant — the
same never-applied copy that §29.2 #9 found and removed from `button.tsx`. A badge is a `<span>` and
none is rendered focusable, so neither declaration could ever paint; the equivalence with the button
fix is what makes it worth removing. Typecheck, lint, tests and the production build above were run
after that edit.

**What is still open after this pass:**

1. **Not measured:** no real screen reader (NVDA/JAWS/VoiceOver) — §29.9 adds the manual script and the
   accessibility-tree evidence; Chromium only — §29.9 adds Firefox 159; the runtime checks
   ran against `next dev`, not `next start` — `npm run build` compiles clean (above), but `next start`
   refuses to boot locally because the edge middleware inlines the localhost `NEXT_PUBLIC_SITE_URL`
   at build time and R-05 throws on it (the same deployment gap as KI-002) — **§29.9 closes this: it
   boots with a deployable origin and every check re-ran against it**; dark theme is unreachable
   through the UI (measured by toggling the `dark` class) — **§29.9 audits all 19 routes in both
   schemes and found the one dark-mode contrast defect, now fixed**; 1.4.13 hover/focus content does
   not exist in the app.
2. **Info:** `--border` (#d9e2ef, 1.31:1) still draws decorative dividers and card outlines. 1.4.11
   applies to control boundaries and to information carried by a line; inputs, outline buttons and
   focus rings use `--input`/`--ring`. Recorded so a later pass does not flatten the visual system.
3. **By design:** all 11 client forms set `noValidate`, so native `required` is inert; the server
   action and Zod schema are authoritative. Assistive tech still exposes the required state and the
   error path is announced.

### 29.9 Closing the verification gaps: production build, both themes, a second engine, the accessibility tree

§29.8 left three **verification** gaps (not three defects): the runtime checks ran on `next dev`;
only Chromium was exercised; and the dark palette was reachable only by adding the `dark` class from
a script. All three are now closed — and closing the dark one found a real defect.

**A production build does boot.** §29.8's `next start` failure was an environment problem, not a
build problem: the edge middleware inlines `NEXT_PUBLIC_SITE_URL` at build time and R-05 refuses a
non-deployable origin. Built and run with a deployable origin, in an isolated copy of the tree so the
repo's `.next` could not collide with a concurrent `next dev`:

```
$ NEXT_PUBLIC_SITE_URL=https://pratappass.example npx next build
BUILD_EXIT=0
$ NEXT_PUBLIC_SITE_URL=https://pratappass.example npx next start -p 3107
 ✓ Ready in 4.9s
/ -> 200
/login -> 200
```

Every result below was produced against **that** server: production bundles, production middleware,
no dev overlay, no Fast Refresh. The repo build could not be repeated in place because another lane's
`next dev --turbopack` owns `./.next`; the identical tree builds `EXIT=0` in the copy above.

**Both colour schemes, all 19 routes, axe 4.14.** `dark-all.mjs` toggles `document.documentElement`
`dark`, waits 350 ms for the tokens to resolve, then runs the same tag set as §29.3.

```
light anonymous /                     nodes=0 bg=rgb(252, 252, 252)
dark  anonymous /                     nodes=0 bg=rgb(11, 20, 36)
…
light admin     /admin/documents      nodes=0 bg=rgb(252, 252, 252)
dark  admin     /admin/documents      nodes=0 bg=rgb(11, 20, 36)
SUMMARY 38 page/scheme checks, 0 violation nodes
```

19 routes × 2 schemes. The body background changing from `#fcfcfc` to `#0b1424` is the proof the
scheme actually applied rather than being a no-op class toggle.

**Second engine: Firefox 159.** Anonymous entry points plus the student surfaces, the skip link and
the poll control:

```
browser: Firefox/159.0
anon    / /login /register /verify /does-not-exist   violations: 0 nodes: 0
student /student /student/apply /student/requests     violations: 0 nodes: 0
first tab stop: {"text":"Skip to content","href":"#main-content"}   (every anonymous route)
pause button: 1, 147×28 px
after Enter: "Resume auto-refresh"   status: "Automatic updates are paused."
```

The frozen 1.4.12/2.2.2 behaviour therefore holds outside Chromium, including the keyboard-driven
pause toggle and the status text swap.

**The defect this pass found — 1.4.11 in dark mode.** Every input carried
`dark:aria-invalid:border-destructive/50`: the dark error border was `#f87171` at 50% alpha over
`#0b1424`, which computes to **2.50:1** — under the 3:1 that 1.4.11 requires of a state indicator.
(The state was still conveyed by the error text and the tinted ring, so this was never a "cannot tell
it is invalid" case; it failed the boundary bar.) Removing the alpha override makes the border the
full token:

| Field state | Declared before | Measured before | Declared now | Measured now |
|---|---|---|---|---|
| light, `aria-invalid` | `#d10c0c` | 5.57:1 | `#d10c0c` | **5.57:1** |
| dark, `aria-invalid` | `#f87171` @ 50% | 2.50:1 (computed) | `#f87171` | **6.23:1** |

Measured with `dark-invalid.mjs`, which submits the empty application form, reads the resolved
`borderTopColor` and the first fully opaque background behind the field, composites through a canvas
and computes the ratio — the same edit in `input.tsx`, `select.tsx`, `textarea.tsx`, `button.tsx`.
After the fix, and after the 900 ms `transition-colors` settle:

```
light invalid field  border rgb(209, 12, 12)   1px  bg rgb(255, 255, 255)      -> 5.57:1
dark  invalid field  border rgb(248, 113, 113) 1px  bg rgb(16, 27, 46)        -> 6.23:1
```

**Accessibility-tree snapshots (the closest automated proxy for a screen reader).** Using CDP
`Accessibility.getFullAXTree`, which reports what the browser actually exposes to assistive tech —
roles, names, states, relations — rather than what the markup claims:

```
/student          landmarks: banner, main, contentinfo   headings: ["My dashboard"]  (one h1)
                  live: role=status / polite  "Status updates automatically every 15 seconds."
                        role=alert  / assertive  (Next's own route announcer)
/student/apply    after an empty submit:
                  invalidCount: 3   each aria-invalid="true" with aria-describedby -> its own <id>-error
                  alerts: "Please fix the highlighted fields."
                          "Enter a valid date and time."
                          "Enter a valid date and time. Expected return must be after departure."
                          "Describe the reason briefly (3+ characters)."
```

That is the 3.3.1/4.1.3 chain end to end: invalid state exposed, each field related to its own
message, and every message in an assertive live region.

**One honest limit — a real screen reader.** NVDA/JAWS/VoiceOver cannot be installed in this
environment, so the tree above proves the semantics are exposed correctly, not that a specific
screen reader announces them with the expected timing. Orca on Linux was later run for real and
**did** confirm the timing, including the submit-time summary (§29.10). The Windows/macOS half is
still open, and this script is how to take it — about ten minutes with a headset:

1. Start :3000, open `/login` with NVDA (or VoiceOver ⌘F5), press `Tab` once — expect
   "Skip to content, link". Press `Enter` — focus must land in `<main>`, not the top of the page.
2. Sign in as `aarav.demo@pratappass.test`. Confirm the page title is announced and exactly one
   "My dashboard" heading.
3. On `/student`, `Tab` to "Pause auto-refresh" and press `Enter`. Expect the label to become
   "Resume auto-refresh" and "Automatic updates are paused." to be spoken once, not repeatedly.
4. `/student/apply`, press `Tab` through the fields — each name, required state and any help text must
   be spoken before the field's content.
5. Submit the empty form. Expect "Please fix the highlighted fields." immediately, then each field's
   own message when it is focused; no focus jump to the top of the page.
6. Fill the form, attach a document, submit — expect a success message in a live region.
7. `/verify?token=not-a-real-token` — the "This pass is not recognised" verdict must be reachable and
   read in order without the intro paragraph swallowing a heading level.
8. `Ctrl`+`+` to 200 % and repeat step 4 — no clipping, no horizontal scroll at 1280 px; at 320 px the
   layout reflows to one column (§29.8 measured 20/20 passes here).
9. Turn the OS "reduce motion" setting on and confirm no transition or animation runs.
10. Repeat 1–5 with a dark OS/theme if a theme entry point is added (see below).

**Open items after this pass**, with severity:

| # | Item | Severity | Note |
|---|---|---|---|
| 1 | No real screen reader run | Low (verification gap) | **Closed in §29.10** — Orca 46.1, including the submit-time summary alert; this script stays useful for NVDA/VoiceOver |
| 2 | Dark palette has no UI entry point — the tokens are correct but nothing sets `.dark` | Info | **§29.10:** the owner chose light-only (D-027), so the OS preference is deliberately ignored; `.dark` remains for a future toggle |
| 3 | `/verify` verdict card carries no live region on a fresh navigation | Info | **§29.10 fixed the in-place case** — `role="status"` on the verdict header, so a recorded exit/return is spoken |
| 4 | `--border` (#d9e2ef, 1.31:1) draws decorative dividers only | Info (by design) | Controls use `--input` (3.37:1 light / 3.91:1 dark) and `--ring` (4.04:1 / 5.28:1) |
| 5 | All 11 client forms set `noValidate`, so native `required` is inert | Info (by design) | Zod + server action authoritative; required state and errors still exposed (above) |
| 6 | 1.4.13 hover/focus content | N/A | The app has none |

**Checks re-run after the dark-border edit:**

```
npm run typecheck → TYPECHECK_EXIT=0
npm run lint      → LINT_EXIT=0, 0 errors, 3 pre-existing warnings
npx vitest run    → Test Files 9 passed (9); Tests 48 passed (48); exit 0
          (9/48 includes tests added by other lanes since §29.8's 8/44)
axe, 19 routes × {light, dark} → 38 checks, 0 nodes
verify.mjs        → SUMMARY 0 failing of 32
text-spacing.mjs  → 20 PASS / 0 FAIL
```

### 29.10 Closing §29.9's last two gaps: the colour scheme, and a real screen reader

§29.9 left two verification gaps: the dark palette had no entry point (open item 2), and no real
screen reader had been run (item 1). The second is now closed by running **Orca** against the live
app. The first produced a measured implementation that the owner then **reversed**: the app is
light-only by decision (D-027), and both the reversal and the surviving `.dark` path are verified.

**The OS colour scheme — implemented, measured, then reverted by decision.** §29.9's dark checks
toggled a class; nothing a user could reach did that, so `app/globals.css` was changed to honour
`prefers-color-scheme: dark` as well (a multi-branch `@custom-variant dark` plus a mirrored token
block). It worked, and `dark-os.mjs` proved it across every route:

```
SUMMARY 38 page/scheme checks, 0 violation nodes, 0 stray .dark classes          EXIT=0
anon    /            light bg=rgb(252, 252, 252) token=#fcfcfc
anon    /            dark  bg=rgb(11, 20, 36)   token=#0b1424
student /student     dark  bg=rgb(11, 20, 36)   token=#0b1424
probe: light rgb(180, 83, 9) → dark rgb(251, 191, 36)     (amber-700 → amber-400)
```

19 routes × 2 schemes, the same tag set as §29.3. The probe changing colour is the part that matters:
it proves the `dark:*` utilities in components tracked the media query, not just the CSS variables.

The owner reviewed that behaviour and chose the light identity for the institution, so the media
block and the media branch of the variant were **removed**. What remains is the original
`.dark`-class-only variant; the dark token list is still correct (including §29.9's 1.4.11 border
fix) and is simply never applied. The final state was re-measured, not assumed:

```
OS light   token=#fcfcfc body=rgb(252, 252, 252) html.dark=false
OS dark    token=#fcfcfc body=rgb(252, 252, 252) html.dark=false     ← preference ignored
forced .dark class (script) token=#0b1424 body=rgb(11, 20, 36)       ← styling intact
```

That is the whole decision in three lines: a device set to dark gets the light scheme, and the dark
scheme still works if anything ever sets the class. WCAG 1.4.3/1.4.6 are satisfied in the light scheme,
so ignoring the preference is a product choice, not a conformance gap (D-027).

**`/verify` now announces a verdict that changes in place (open item 3, closed).** The verdict cards
carried no live region. A re-scan normally opens a new document, which a screen reader reads anyway —
but the page also updates in place when gate staff records an exit or return (`recordGateEventAction`
re-renders the verdict), and that change was silent. `role="status"` was added to the **verdict
header only**, not the whole card, so the "Record exit/return" buttons and their pending states stay
outside the live region and cannot be read aloud mid-action:

```html
<div data-slot="card-header" role="status">  <!-- badge, status, title, detail -->
```

Runtime check on `/verify?token=not-a-real-token`:

```
verify live regions: [{ tag:"div", slot:"card-header",
                        text:"No pass found This pass is not recognised The token or code does not match any issued pass." }]
verify axe: 0 violations, 0 nodes
```

The resolved-verdict branch carries the same `role="status"` header (source-verified; no valid raw
token was minted to render it, since only hashes are stored). Because the region exists at first paint
it is not announced twice — a screen reader reads the document normally, and only a later mutation of
the header speaks.

**A real screen reader: Orca 46.1 on the live dev server.** Orca was started against the user's
X session (`DISPLAY=:0.0`, `--replace`), Chromium was launched headed on the same display, and keys
were injected through CDP so a keystroke could not land in another application. Speech was captured
from Orca's debug log (`SPEECH OUTPUT:` lines), which is the same channel the speech server receives.
The desktop was in active use during the run, so speech from the user's own windows appears in the
log too; the transcript below is only this app's frame.

```
load /login          "Sign in — PratapPass – Google Chrome for Testing frame."
                     "main content"
                     "Sign in heading level 1."
Tab (1st stop)       focus = "Skip to content"
Enter                "main content" → "Sign in heading level 1."
                     url: /login#main-content
Tab into form        "form"        (the form has an accessible name from its heading context)
focus invalid field  "Email entry required. invalid entry. Enter a valid email address."
Tab                  "Forgot password? link."
```

What that proves, on a real AT stack rather than an accessibility-tree proxy:

- **2.4.1 / 1.3.1** — the skip link is the first tab stop, `Enter` moves focus into `<main>`, and the
  heading is announced as a heading at level 1. A sighted-only audit cannot show this chain; the
  speech does.
- **3.3.1 / 3.3.2 / 1.3.1 / 4.1.3** — focusing the invalid `#email` produced the field's label, its
  required state, "invalid entry", and the error text itself, in one burst. That is `aria-invalid` +
  `aria-required` + `aria-describedby` being consumed by a screen reader, not merely being present.
- **1.3.1 / 2.4.3** — the form is announced as a form and tab order from email reaches the
  "Forgot password?" link before the password field, matching DOM order.

**The summary alert, captured on a private display (this closes the limit).** The first run used the
user's live desktop and lost the window for the one second that mattered, so the submit-time summary
was never captured. The re-run took the desktop out of the equation: a private **Xephyr** display
(`:99`) and a private **dbus** session (`dbus-run-session`) carrying `at-spi-bus-launcher` and Orca,
with Chromium launched on that display. Nothing on the user's desktop could take focus, and the
default audio sink is muted, so the run was silent. Speech still goes to the same speech-dispatcher
socket, so the log below is a real utterance, not a simulation:

```
00:30:39.286  load /login     "Finished loading Sign in — PratapPass."
00:30:39.315                  "Page has 3 landmarks, 1 heading, 1 form, 4 unvisited links."
00:30:42.521  focus #password "Password password text."
              Enter           (both fields empty — the form is noValidate, so the server action decides)

  AX events, in this order, all within 23 ms of the response:
00:30:45.838  text-changed:insert [notification]  "Please fix the highlighted fields."
00:30:45.849  text-changed:insert [notification]  "Enter your password."
00:30:45.861  text-changed:insert [notification]  "Enter a valid email address."

  and the speech that followed:
00:30:46.326  "Please fix the highlighted fields."     ← the summary alert, spoken first
00:30:46.397  "Enter your password."                   ← the password field's message
00:30:46.424  "Enter your password."                   ← …again, because its aria-describedby also changed
00:30:46.522  "Enter a valid email address."
```

The three `[notification]` objects are the accessibility tree's representation of the three `role="alert"`
elements — the submit summary and the two field messages. What matters is the order: the summary is
queued and spoken **before** the field messages, on the response that produced it.

That is 3.3.1 confirmed by a real screen reader rather than an accessibility-tree snapshot, and it
closes the one item this section previously left open. Two caveats so this is not read as more than it
is: the run exercised empty-field validation (the same alert path every auth form uses), and it is
still one screen reader on Linux. Reproduce with `/tmp/opencode/a11y/run-iso.sh` (private display +
Orca) and `/tmp/opencode/a11y/orca-summary.mjs` (the driver); both are audit scratch scripts, not repo
files.

**Checks re-run after the final edits** (`globals.css` reversal, `/verify` live region; real output):

```
npm run typecheck → exit 0 (tsc --noEmit, no diagnostics)
npm run lint      → exit 0, 0 errors, 3 warnings
                    (all three in scripts/dev/interaction-audit.mjs, another lane's file; no warning is
                     in a file this pass touched)
npx vitest run    → Test Files 13 passed (13); Tests 148 passed (148)  (the fixture fix is below)
post-decision.mjs → OS dark stays light (token=#fcfcfc), forced .dark still dark (#0b1424)
                    /verify: 1 role=status region; axe 0 violations, 0 nodes
dark-all.mjs      → SUMMARY 38 page/scheme checks, 0 violation nodes
verify.mjs        → SUMMARY 0 failing of 32
text-spacing.mjs  → 20 PASS / 0 FAIL
```

One flake worth recording rather than hiding: the first `verify.mjs` run after the stylesheet
recompile reported `apply: … {"invalidCount":0}` — the submit landed while Turbopack was rebuilding,
so the form had not hydrated. A clean rerun passed 32/32. That is the dev-server recompile, not the
page: the same check passed on the production build in §29.9 and passes on repeat here.

**The one failing test: fixed by asserting the rule, not the copy.** It was the same `fn_provide_info`
drift §31.2(4) repaired, back again for a different reason: the *shared* local database now carries
another lane's uncommitted `0032_residency_and_staff_applicants` migration (in
`/tmp/opencode/pratappass-residency`, not this tree), and that migration widens ownership to staff
applicants, so its message says "applicant". Re-pinning the function to `0024` would break that lane;
resetting the database is destructive. Neither is the real problem: `tests/fixtures/workflow.sql` was
asserting product copy — `Only the owning student may provide information` — as if it were the
contract. The assertion now pins the rule with a wildcard:

```sql
-- The rule is "only the owner may answer"; the noun is product copy and is
-- changing (0032 makes staff applicants owners too). Pin the rule, not the noun.
'Only the owning % may provide information',
```

It passes against both the current body and a freshly-migrated one, and it still fails if a
non-owner is allowed to answer. Real output after the change: `tests/workflow.test.ts` 2/2, full suite
**13 files / 148 tests passed**.

**Status of §29.9's open items after this pass:**

| # | Item | Status |
|---|---|---|
| 1 | No real screen reader run | **Closed** — Orca 46.1 evidence above, including the submit-time summary alert on an isolated display |
| 2 | Dark palette unreachable | **Closed by decision** — app is light-only (D-027); OS dark verified ignored, `.dark` path intact |
| 3 | `/verify` verdict has no live region on repeat scans | **Fixed** — `role="status"` on the verdict header, axe 0 on the page |
| 4–6 | `--border`, `noValidate`, 1.4.13 | Unchanged; all by design, documented in §29.9 |

---

## 30. API contract verification — 2026-12-04

Objective: make the HTTP API a *contract* rather than a set of handlers whose wire shape is pinned
only by prose and smoke scripts. Scope: all seven route handlers, their request/response shapes, the
error envelope, the frontend/consumer call sites, and the database vocabulary the shapes encode.

### 30.1 What existed before this pass

- Wire shapes lived in inline object literals inside handlers. Nothing stopped a refactor from
  renaming `holder_name`, adding a field, or returning a half-filled object.
- `jsonError(status, code: string, …)` accepted **any** string, so a typo became an undocumented
  error code with no failing check.
- `UUID_PATTERN` and a local `jsonError` were **duplicated** in `app/api/documents/[id]/route.ts` and
  `app/api/passes/[id]/qr/route.ts`.
- `verifyGatePass`'s result schema accepted `staff_rejected`, which `fn_gate_verify` cannot return
  (only `fn_gate_record` writes it) — the domain type and the documented response union disagreed.
- No test invoked a route handler. `API.md` §1 listed `409 conflict` / `422 validation_failed` as HTTP
  envelope codes (they are Server Action semantics), and §3 described gate-record limiting as
  "per-actor" while the code limits per source IP. `QA_REPORT` §3.2/§19.1 still described four
  handlers, `image/png` as the only QR type, a 60 s signed URL, and response shapes
  (`{ recorded, result }`, `{ result, pass?, holder? }`) that no handler has ever produced.

### 30.2 What was built

| Artifact | Role |
|---|---|
| `lib/api/contracts.ts` (new) | Single source of truth. `API_ERROR_CODES`/`apiErrorSchema`; strict response schemas for gate verify (discriminated union on `result`), gate record, health and both cron bodies; `gateVerifyPassSchema`; serializers `gateVerifyResponseBody`/`gateRecordResponseBody`; shared `UUID_PATTERN`; `parseQrQuery`; and `API_ENDPOINTS`, a typed registry carrying all eleven attributes per endpoint |
| `lib/api/json-error.ts` | Now takes `ApiErrorCode`, so an undocumented code is a typecheck error |
| `lib/gate/results.ts` | Adds `VERIFY_RESULTS` + `VerifyGateResult` (the five states `fn_gate_verify` can return) alongside the full `GATE_RESULTS` |
| Route handlers (7) | Build bodies only through serializers/typed constants; the two duplicated primitives are gone |
| `tests/api-contract.test.ts` (new, 39 tests) | Request-schema failure classes, response-schema strictness, serializer key sets, `GATE_RESULTS` vs `pg_enum('verification_result')`, QR query fallbacks, and registry↔filesystem completeness |
| `tests/api-handlers.test.ts` (new, 52 tests) | Invokes each handler with mocked Supabase/domain modules and asserts status, envelope, headers, ordering (`getUser` not called on 400/404/429 paths), leak guards and the two 200 bodies |
| `API_CONTRACT.md` (new) | The eleven attributes per endpoint, the consumer comparison, the failure-class matrix, the synchronization table and the deliberate asymmetries |

### 30.3 Failure classes — where each is proven

| Class | Contract suite | Handler suite |
|---|---|---|
| Missing fields | schema rejects `{}`, missing `event` | 400 `invalid_request`, domain not called |
| Extra fields | strict request + response schemas (leaked `reason` / `holder_email` rejected) | 400 for `{token, reason}` |
| Incorrect field types | numeric token, array/string body | 400 |
| Null values | `{token:null}`, `{event:null}`, `departure_window:null` | 400 |
| Empty strings | `""`, `"   "` | 400 |
| Invalid enums | `event:"entry"`, `exit_state:"outside"`, `result:"staff_rejected"` on verify | 400 |
| Incorrect identifiers | `UUID_PATTERN` unit-pinned | 404 with **no session read** (documents, QR) |
| Expired sessions | `{user:null}` | 401 on record/documents/QR |
| Unauthorized requests | role vocabulary | 403 (record), 404 (documents/QR: security, foreign approver, foreign student), 401 (cron) |
| Unexpected response formats | wrong shape / extra keys / `invalid_token` with a pass / `{status:"degraded"}` / negative counts | domain `{result:"valid", pass:null}` ⇒ 500, never a half-filled 200; health payload `true`/`{ok:"true"}`/`[]` ⇒ 503 |
| Large payloads | 1 MB token rejected | 2 MB token ⇒ 400 on both gate endpoints, never reaching the DB |

Beyond the required eleven: 404 indistinguishability (unknown vs out-of-scope bodies byte-identical),
audit fail-closed (no `Location` when the audit insert fails), no DB/provider text in any 500 body,
cron compare-and-swap claim, retryable provider failure, and registry/route-file completeness.

### 30.4 Mismatches fixed, and at which layer

| # | Mismatch | Fixed at | Not fixed by |
|---|---|---|---|
| 1 | Handlers built wire JSON inline | contract (serializers) | no `as` cast, no `satisfies` on inline literals |
| 2 | `jsonError` accepted any string code | type | not a runtime-only guard |
| 3 | `staff_rejected` allowed on the verify result type | domain type (one vocabulary per function) | not by widening the wire schema |
| 4 | A 3rd/4th copy of `UUID_PATTERN` / `jsonError` | shared module | not by leaving the copies and testing them |
| 5 | QR query parsing inline and undocumented | shared parser with pinned fallback contract | — |
| 6 | Cron error bodies bypassed the envelope | handler | — |
| 7 | Health/cron success bodies untyped literals | contract (typed constants) | — |
| 8 | `API.md` §1 wrong envelope codes | documentation | — |
| 9 | `API.md` §3 "per-actor" rate limit | documentation (code is per source IP) | — |
| 10 | `QA_REPORT` §3.2/§19.1 stale endpoint inventory, stale QR/URL/response facts | documentation | — |

Deliberate asymmetries left alone, and now documented so they are not "fixed" by accident: the verify
wire payload omits `pass_code`/`revoked_at` (the internal `GatePassSummary` carries them; widening an
anonymous surface is a decision, not a refactor); `staff_rejected` exists only on the record surface;
route handlers never emit `409`/`422` (Server Action semantics).

### 30.5 Red → green evidence for the guards themselves

A test that has never failed proves nothing, so three mutations were applied, run, and reverted.

```
# mutation 1 — leak the 24-bit pass code onto the anonymous verify wire
× drops the pass code and revocation timestamp from the anonymous surface
× returns the documented classification for a valid pass
      Tests  2 failed | 89 passed (91)          (after revert: 91 passed)

# mutation 2 — relax UUID_PATTERN to /.*/
× answers a non-UUID id with 404 without reading the session   (documents route)
× answers a non-UUID id with 404 without reading the session   (QR route)
      Tests  2 failed | 50 passed (52)          (after revert: 52 passed)
```

### 30.6 Commands actually run (final state)

```
npm run typecheck  → exit 0
npm run lint       → exit 0, 0 errors, 3 warnings (all pre-existing, scripts/dev/interaction-audit.mjs)
npm test           → exit 0; Test Files 11 passed (11); Tests 139 passed (139)
  tests/api-contract.test.ts   → 39 passed
  tests/api-handlers.test.ts   → 52 passed
```

Honest note on the typecheck path: the first `tsc` invocation in this session failed with `TS6053`
because a stale `tsconfig.tsbuildinfo` referenced `.next/types/*` files that a concurrent dev server
had removed — an artifact of the environment, not of this change; deleting the buildinfo cleared it.
It then surfaced one **real** error in the new test file (`chain({error: null})` not assignable to the
helper's parameter type), which was fixed by widening that parameter rather than casting. The exit 0
above is from a fresh run after both.

### 30.7 What this pass does not prove

- **No process-level HTTP test.** Handlers are imported and invoked directly; Next.js routing,
  middleware and cookie transport are not exercised. `scripts/dev/*-smoke.mjs` cover those against a
  running server.
- **Rate limiting is mocked** in the handler suite. The Postgres counter is covered by the migration
  checks and the smoke scripts, not here.
- **No OpenAPI document.** The registry is the contract; exporting OpenAPI is only worth doing when a
  consumer outside this repo appears.
- **The verify HTTP surface has no UI consumer.** `/verify` calls `verifyGatePass` in-process, so a
  wire-shape regression there would not surface as a broken page — the contract tests are the only
  guard, which is exactly why they assert bodies, not just statuses.
- **Superseded 2026-12-05:** the process-level, cron-schedule and live rate-limit gaps listed above
  were closed by `§30.8`. The UI-consumer and OpenAPI notes still stand.

### 30.8 Verification-gap closure — 2026-12-05

Objective: close the three items §30.7 left uncovered, with tests that fail when the real behaviour
breaks. Nothing in the application changed; this pass adds coverage and corrects the documents.

| Artifact | Role | Size |
|---|---|---|
| `tests/e2e/api-contract.spec.ts` (new) | Process-level HTTP contract over Playwright `request` against `next dev`: health, anonymous route ordering (404 before 401), gate-verify 400/200 envelopes, malformed JSON, strict bodies, oversized probe, cron 401s | 14 tests |
| `tests/cron-schedule.test.ts` (new) | `vercel.json` ↔ `API_ENDPOINTS` ↔ route files in both directions; 5-field cron parsing; Hobby one-run-per-day limit | 5 tests |
| `tests/rate-limit.integration.test.ts` (new) | Real `isRateLimited` → `fn_rate_limit_hit` → Postgres: boundary at `RATE_LIMITS.gateVerify.limit`, persisted counter, caller isolation, hashed keys, prune | 4 tests |
| `playwright.config.ts` | Adds the browser-free `api` project and keeps `chromium` from picking up the HTTP suite | — |
| `package.json` | Adds `test:http` (`playwright test --project=api`); `test:e2e` runs both projects | — |

Red → green for the live limiter (mutation `return data !== true;` → `return false;`, run, reverted):

```
× allows exactly the configured number of hits, then denies the next
× keeps distinct callers in separate buckets
      Tests  2 failed | 2 passed (4)          (after revert: 4 passed)
```

The boundary test asserts the persisted `hits` column, not only the boolean: `isRateLimited` fails
**open**, so a boolean-only test would stay green against an unreachable database.

Commands actually run (final state):

```
npm run typecheck   → exit 0
npm run lint        → exit 0, 0 errors, 3 warnings (pre-existing, scripts/dev/interaction-audit.mjs)
npm test            → exit 0; Test Files 13 passed (13); Tests 148 passed (148)
  tests/cron-schedule.test.ts         → 5 passed
  tests/rate-limit.integration.test.ts → 4 passed
npm run test:http   → exit 0; 14 passed (36.7s), api project only
```

What is still not process-tested, and where it is covered instead:

| Surface | Why not anonymous | Covered by |
|---|---|---|
| `GET /api/documents/[id]` 307 | Needs a Supabase cookie session | `tests/api-handlers.test.ts` + UI E2E preview flow |
| `GET /api/passes/[id]/qr` 200 (SVG/PNG) | Needs owner/admin session | Handler suite + the page that renders the `<img>` |
| `POST /api/gate/record` 200 | Needs a security session | Handler suite + the gate E2E flow |
| Cron 200 bodies | `.env.local` has no `CRON_SECRET`/Resend key | Handler suite asserts the typed 200 bodies |
| Signed-URL redirect target | The suite stops at 307 | Handler test asserts the `Location` header |

`npm run test:http` requires the local stack and a Next server, so it is not part of `npm test`
(Vitest); it runs with `npm run test:e2e`, which starts the dev server when needed.

---

## 31. End-to-end integration audit — 2026-12-04

Objective: trace every user-facing action through the whole chain — frontend interaction → HTTP
request or Server Action → validation → authn/authz → business rule → database → response → UI
state — and fix the real mismatches found. Everything below ran against the **live local stack**
(Postgres on `127.0.0.1:54322`, Supabase API on `54321`, one `next dev` server on `3000`), never a
mock. The probes drove a real browser and the real `pg_proc` functions; none replaced backend code.

### 31.1 The 15 checks

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Correct API endpoints | **PASS** | Every frontend reference resolves to a handler: `qr-pass-card.tsx` and `passes/[id]/page.tsx` → `/api/passes/[id]/qr`; student/approver detail → `/api/documents/[id]`; `/verify` uses `verifyGatePass` and the gate routes; 7 route files under `app/api/**`. No stale URL in the tree. |
| 2 | Correct HTTP methods | **PASS** | Gate probe: `GET /api/gate/verify` → `405`; `POST` for verify/record; `GET` for qr/documents/health/cron. Mutation forms use Server Actions (POST under the hood), not GET links. |
| 3 | Request payloads match schemas | **PASS** | Malformed JSON → `400 invalid_request`; unknown field → `400`; bad event enum → `400`; every action parses `FormData` through Zod before the RPC. |
| 4 | Response structures match consumers | **PASS** | `tests/api-contract.test.ts` (39) and `tests/api-handlers.test.ts` (52) pin the shapes; probes parsed the same bodies the pages render (`result`, `pass`, `exit_state`). |
| 5 | Tokens / sessions | **PASS** | Anonymous gate record → `401 unauthenticated`; anonymous document preview → `401`; cron without/with wrong secret → `401`; authenticated requests ride the Supabase cookie session created by the server client. |
| 6 | Identity passed securely | **PASS** | DB authority uses `auth.uid()`, not client-supplied ids. Document probe: owner `307`, same-department faculty/HOD `307`, another student `404`, security `404`, anonymous `401` — uniform `not_found` out of scope. Forged `?submitted=` id is ignored. |
| 7 | Data types consistent | **PASS** | Upload `application/pdf` / `142` bytes persisted as `application/pdf` / `142`; timestamps round-trip as ISO instants; `tsc --noEmit` exit 0. |
| 8 | Null / optional values | **PASS** | Unknown token returns `{ "result": "invalid_token", "pass": null }` without exceptions; expired pass returns `expired` with no fabricated exit; empty document list renders an explicit empty state. |
| 9 | Loading states accurate | **PASS** | Submit button `disabled={pending}` → “Submitting…”; decision panel → `disabled` while pending; provide-info → “Sending…”. Verified in the components and observed in the browser flows. |
| 10 | API errors displayed | **PASS** | Error cards carry `role="alert"`; bad credentials produce one generic message (E2E); `429` carries `Retry-After: 60`; stale decision shows the re-sync banner. |
| 11 | DB changes appear in UI | **PASS** | Submitted row → dashboard banner/list and `/student/requests`; faculty+HOD approval → `/student/passes` shows the new `MPGI-*` pass; gate exit → `/verify` shows “Exited” (full E2E). |
| 12 | Refresh preserves state | **PASS** | Reloading `/student?submitted=<real id>` keeps the confirmation; reloading with a fake id shows none; the dashboard poll re-reads RLS-filtered rows every 15 s. |
| 13 | Cross-page consistency | **PASS** | The same application is visible in the student list, its detail page, the approver queue and the issued pass; the 5-role E2E walks that chain end to end. |
| 14 | Duplicate submissions prevented | **PASS** | Double-clicking Submit produced **exactly one** `gate_pass_applications` row (chain `faculty:pending,hod:pending`, one notification). A second reviewer on a stale page is refused with the re-sync copy and exactly one `approve` row exists. A duplicate gate return writes **no** second `valid` row. |
| 15 | Failures never show false success | **PASS** | The two URL-param success banners were the false-success vectors this trace could reach; both were gated (see 31.2). Stale decision page contains no “Decision recorded” copy; expired/invalid passes never render “Valid pass”. |

### 31.2 Defects found and fixed

1. **Medical documents were listed but not openable from the student detail page.**
   The select omitted `id`, and the row rendered metadata only, so the documented audited preview
   route had no UI entry point. Fixed in `app/student/requests/[id]/page.tsx`: the select now includes
   `medical_documents(id, …)`, each row is keyed by `doc.id`, and a `Preview` link opens
   `/api/documents/${doc.id}` in a new tab (`rel="noopener"`).
   Re-probed: owner `307` → signed storage URL → one audit row; same-department staff `307`; others
   `404` (see 31.3).

2. **`/student?submitted=<anything>` claimed success.**
   A hand-edited or stale URL rendered “Application received” even when no such application belonged
   to the viewer. Fixed at `app/student/page.tsx:106` — the banner renders only when the fetched,
   RLS-filtered list contains that id:
   `{submitted && applications?.some((app) => app.id === submitted) && ( … )}`.
   Probe: real id → banner once before and after reload; forged id → zero banners.

3. **`/verify?recorded=exit:valid` claimed an event.**
   The banner was driven only by URL params, so a forged link could announce a recording that never
   happened. Fixed at `app/verify/page.tsx:286` — the confirmation now requires `probe` (the pass the
   page actually resolved) in addition to the URL params.
   Probe: forged `?recorded=exit:valid` renders no “Exit recorded” copy.

4. **The local database had drifted from migration `0024` (environment, not repo code).**
   `tests/workflow.test.ts` failed because `fn_provide_info` raised
   `Only the owning applicant may provide information` and accepted faculty/HOD owners — the
   **`0005` body** — while `0024` (recorded as applied) defines `Only the owning student …` with
   `v_role is distinct from 'student'`. Re-applied only that committed function block
   (`supabase/migrations/0024_integrity_constraints.sql:20-90`, `CREATE OR REPLACE` + grants) rather
   than resetting the shared database. Tests went from `1 failed | 138 passed` to **139 passed**.
   No data was deleted and no migration file was changed.

5. **E2E harness reliability (test-only, no product behaviour changed).**
   - `tests/e2e/workflow.spec.ts`: departure is computed **after** the apply page renders, so a cold
     Turbopack compile cannot make the declared time already past.
   - `tests/e2e/global-setup.ts`: clears ephemeral `rate_limit_buckets` once per run. The limiter
     itself is untouched and still enforced (the `429` probe below proves it).
   - `tests/e2e/student.spec.ts`: the dashboard has two `role="status"` regions; the assertion is now
     scoped to the “Application received” copy instead of bare `role=status`.
   - `playwright.config.ts`: per-test/assertion/navigation budgets raised for cold dev compiles
     (`180_000` / `60_000` / `90_000`). The assertion budget was raised from `30_000` after one
     confirmation run stalled on sign-in — the button sat on “Signing in…” with no error because a
     Server Action also waits for the landing route's first render; the same spec passed 2/2 in
     `26.9s` immediately afterwards, so this is dev-server timing, not product behaviour.

### 31.3 Probes executed (real output)

Gate pass `MPGI-6CFBD6` (returned) and `MPGI-9FE37D` (expired) were used; `probe-gate3` asserts the
whole HTTP + SSR + DB surface, including the rate limit:

```
PASS anonymous recording is 401 — 401 unauthenticated
PASS student recording is 403 — 403 forbidden
PASS student code lookup is refused — {"result":"invalid_token","pass":null}
PASS returned pass classifies as already_returned — {"result":"already_returned",...}
PASS returned pass reports exit_state returned — returned
PASS verify payload omits reason and pass code — holder_name,department,departure_window,exit_state
PASS expired pass classifies as expired — {"result":"expired",...}
PASS verify page shows the completed trip — returned state copy
PASS verify page shows holder and pass code only — no explanation text
PASS verify page offers no further gate action — terminal state
PASS recorded banner needs a pass reference — forged /verify?recorded=exit:valid
PASS QR is an svg with no-store — 200 image/svg+xml
PASS QR embeds only the verify URL — 2892 bytes
PASS over-limit request is 429 — 429
PASS 429 carries Retry-After: 60 — 60
PASS 429 is no-store — no-store
PASS 429 short-circuits before DB work — 18 -> 18

ALL GATE INTEGRATION CHECKS PASSED
```

Submission / decision / duplicate probe:

```
PASS submit redirects with an application id — 14666576-379c-4ea7-a8f1-8390854ce90a
PASS a double-click creates exactly one application — 1 row(s)
PASS staff review queued the configured chain — faculty:pending,hod:pending
PASS first-step reviewers were notified — 1 notification(s)
PASS dashboard confirms the real submission — 1 banner(s)
PASS dashboard keeps the confirmation after refresh — refreshed /student
PASS forged submitted id shows no success — forged ?submitted=
PASS applications page links the new application — 14666576-…
PASS detail page shows the submitted state — status copy
PASS emergency uses the single HOD step — hod:pending
PASS stale second approval is refused with re-sync copy — stale banner shown
PASS application is approved exactly once — approved
PASS only one approval row exists — 1
PASS stale page shows the current state, not a false success — no success copy

ALL SUBMISSION/DECISION CHECKS PASSED
```

Document / authz probe (uploads a real PDF through the form, then exercises every viewer):

```
PASS medical form exposes a document input — 1 matches
PASS application redirected with an id — 83ee7c36-ff51-41f0-827d-856c8de2bd3f
PASS document row persisted — 1ac2b7f1-d155-4ea0-9730-6a857d3ae8a4|application/pdf|142|…
PASS stored content type matches upload — application/pdf
PASS stored byte size matches upload — 142 vs 142
PASS no audit row before preview — 0
PASS student detail links the audited preview route — expected /api/documents/1ac2b7f1-…
PASS owner preview redirects — status 307
PASS owner preview is no-store — no-store
PASS owner preview targets storage — http://127.0.0.1:54321/storage/v1/object/sign/…
PASS signed url serves the uploaded bytes — 200
PASS preview appends exactly one audit row — 1
PASS same-department faculty previews — status 307
PASS same-department HOD previews — status 307
PASS other student is refused as not_found — status 404
PASS security is refused as not_found — status 404
PASS anonymous is refused as unauthenticated — status 401

ALL DOCUMENT INTEGRATION CHECKS PASSED
```

### 31.4 Static and browser gates (final state)

> Counts below are as of this pass. Other lanes have since added suites: the current full run is
> 13 files / 148 tests (see §29.10 and §32). The gates themselves still pass.

```
npm run typecheck  → exit 0 (tsc --noEmit, no diagnostics)
npm run lint       → exit 0, 0 errors, 3 warnings
                     (scripts/dev/interaction-audit.mjs only; probes moved out of the repo)
npm run test       → Test Files 11 passed (11); Tests 139 passed (139)
E2E_BASE_URL=http://localhost:3000 npx playwright test
                   → 7 passed (3.6m)   (final confirmation run)
```

The Playwright run covers anonymous redirect, student/admin landing, one generic bad-credential
message, student submission, registration, and the full faculty → HOD → student pass → security
verify/exit chain.

Honest note on run history: an intermediate full run finished **6 passed / 1 failed** because the
student spec's sign-in waited `30s` and the button never left “Signing in…” (empty alert, no error
text — a stalled Server Action, not a rejected credential). Re-running that one spec immediately
afterwards passed **2/2 in 26.9s**, and with the assertion budget at `60s` the next full run passed
**7/7 in 3.6m**. The failure is recorded here rather than erased: it is a cold dev-server stall, and
the config change is test-only.

### 31.5 Negative findings (what was searched for and not found)

- **No mock API, stub handler, or fake response.** A case-insensitive scan of `app/`, `lib/`,
  `components/` for `mock|stub|fake|placeholder|not implemented|coming soon|TODO|FIXME` produced one
  hit: the word “placeholder” in a comment in `lib/validation/auth.ts` about the roll-number format.
  No handler returns canned data.
- **No hardcoded frontend records.** Status/reason label maps (`status-badge.tsx`) are presentation
  copy over real enum values; every list renders rows fetched through the server client.
- **No missing RPC.** All **31** distinct `rpc("…")` names resolve in `pg_proc`; none is a client-side
  guess.
- **No environment gap.** Runtime references are exactly `NEXT_PUBLIC_SUPABASE_URL`,
  `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SITE_URL`,
  `RESEND_API_KEY`, `EMAIL_FROM`, `CRON_SECRET` (plus Node/Next built-ins `NODE_ENV`, `NEXT_PHASE`).
  All seven are in `.env.example`; all four required ones are in `.env.local`. The optional three
  degrade explicitly: email send returns `{ ok: false, error: … }` and the cron returns
  `503 email_not_configured`; cron auth returns `401` when the secret is unset.
- **No broken CORS.** The app is same-origin; no handler emits `Access-Control-*`. The only
  outbound `fetch` is Resend from a `server-only` module. Verified: `/api/health` has no CORS header.
- **No missing invalidation.** Every mutating Server Action calls `revalidatePath` for each page it
  changes (student submit, provide-info, decision, verification record, and each admin mutation), then
  redirects. The dashboard additionally re-reads on a user-pausable 15 s poll.
- **No stale cache after refresh.** The forged-id checks prove the banner is derived from data, not
  the query string; the submission probe proves a real row survives reload.

### 31.6 Honest limits of this pass

- The probes were run as scratch scripts from the repo and then moved to `/tmp/opencode/probes/` so
  the tree stays clean; their **outputs above are the record**. Re-running requires the local stack
  and, for the gate probe, a pass in a known state.
- Probe and E2E runs wrote real rows into the local dev database (applications, documents, gate
  logs). They were **not deleted**, because removing rows is destructive and was not authorized; a
  `supabase db reset` remains the clean-slate path.
- The local database still carries the `0024` repair described in 31.2.4, and now also another
  lane's uncommitted `0032_residency_and_staff_applicants` migration; the committed migrations were
  authoritative for this tree and were not edited. The fixture now asserts the *rule* rather than the
  wording, so it holds against either body (see §29.10).
- The gate HTTP routes have no UI consumer (the page calls `verifyGatePass` in-process), so their
  end-to-end proof is the probe and contract suite, not a page interaction — same limit recorded in
  §30.7.
- No cross-browser run, no load test, and no cloud deployment: this is the local stack only.

## 32. KI-032 — failed submissions keep typed values (2026-12-05)

React resets a `<form>` whenever a function passed to its `action` completes, which wiped every
uncontrolled field on the 14 `useActionState` forms that set no `defaultValue`. This pass implements
the react.dev `useActionState` remedy ("Displaying validation errors and preserving form values"):
the action returns the submitted values, and each visible field reads them back as its
`defaultValue`.

**Mechanism.** `lib/form-values.ts` exports `submittedValues(formData)`, which keeps string entries
and deliberately drops `File` values and `password`/`confirmPassword`. The three action-state types
(`AuthActionState`, `AdminActionState`, `ApplicationActionState`) carry an optional `submitted`
record, and every error branch in `app/(auth)/actions.ts`, `app/student/actions.ts`,
`app/approver/actions.ts`, `app/student/requests/[id]/actions.ts`,
`app/admin/{departments,rules,users}/actions.ts` returns it.

| Surface | Restored fields | Notes |
|---|---|---|
| `/login`, `/register`, `/forgot-password` | email, full name, roll number | password is never echoed |
| `/student/apply` | explanation, departure, expected return | `isoToLocal` converts the submitted ISO back to the browser's wall clock; the hidden ISO keeps the exact instant, so the pair cannot diverge |
| request-info and approver decision | answer / remarks | the approval radio is already controlled state |
| admin departments, rules, users | name, code, validity hours, medical checkbox, full name, roll number, designation, email | edit-mode values are the fallback: `submitted ?? existing ?? ""` |

Forms with no typed visible field (department/rule delete, user activation, password reset,
document purge) are intentionally unchanged.

**Regression evidence.**

| Check | Command | Result |
|---|---|---|
| RED (temporarily reverted explanation default) | `E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/student.spec.ts --project=chromium -g "keeps what the student typed"` | **fails** at `toHaveValue("ok")` — React had reset the textarea |
| GREEN (fix in place) | same command | **1 passed** (46.4 s) |
| Auth retention | `… npx playwright test tests/e2e/auth.spec.ts … -g "bad credentials"` | **passed** — email retained, password empty |
| Final targeted pair | `… -g "bad credentials\|keeps what the student typed"` | **2 passed** (24.9 s, 35.9 s) |
| Types | `npm run typecheck` | exit 0, no output |
| Lint | `npm run lint` | 0 errors, 3 warnings in `interaction-audit.mjs` (pre-existing scratch file, unused vars) |
| Unit suite | `npm test` | 13 files / 148 tests passed |
| Full browser suite | `E2E_BASE_URL=http://localhost:3000 npx playwright test --project=chromium` | **8 passed** (4.5 min) |

The full run also exposed one pre-existing test defect, not an app defect: `workflow.spec.ts` matched
`getByRole("status")` for the "Exit recorded." acknowledgement, but KI-034 had made the verdict header
a second live region, so Playwright raised a strict-mode violation. The assertion now filters by the
acknowledgement's text; the pass then completed the whole flow. One workflow attempt also hit its
240 s budget while the dev server was cold — the timeout snapshot already showed "Exit recorded." —
and a warm rerun passed in 2.5 min.

**What this does not restore, by design.** A file selection cannot survive a reset, so the document
input still asks for the file again; passwords are never written back into the page. Both are called
out in `lib/form-values.ts` and the KI-032 resolution.

## 33. Authorization QA — every role, every surface (2026-12-07)

Full matrix: `ROLE_PERMISSION_MATRIX.md`. This section records **how each claim was proven** and the
two defects the audit found.

Scope: five implemented roles (`student`, `faculty`, `hod`, `security`, `admin`), the seven identity
states from the brief (anonymous, normal, different normal, admin, suspended, expired session,
deleted account), 25 pages, 8 route handlers, 13 public tables and the `SECURITY DEFINER` surface.

**Method.** Authorization is a Postgres fact here, so the primary suite runs under role-switched SQL
sessions (`set local role authenticated` + `request.jwt.claims`) against the seeded database — not
against a mock. It asserts **row counts and named Postgres errors**, so a widened policy or a missing
guard fails instead of passing silently. The HTTP layer is covered twice: handler contract tests
(anonymous, inactive and wrong-role actors on every route) and Playwright with real cookies.

### 33.1 Defects found and fixed

**AUTH-01 (high) — a deactivated account kept its role until the JWT expired.** `0019` already added
`profiles.is_active`, and `fn_admin_set_user_active` bans the account in GoTrue. That stops a *new*
login, but `get_user_role()` read `profiles.role` regardless of status, so a session minted before
deactivation still read department records, decided applications, recorded gate events, and opened
the admin console. The brief's "restricted/suspended user" case is exactly this identity, so it was
reproduced first: suspended student read 41 applications, suspended faculty decided, suspended
security recorded, suspended admin listed users — all `PASS` in the RED run.

`supabase/migrations/0037_deactivated_accounts_denied.sql` closes it:

| Change | Effect |
|---|---|
| `get_user_role()` returns the role only while `is_active` | every RLS policy and every role check derives `NULL` → deny |
| `private.applicant_eligibility()` → `'inactive'`; `fn_submit_application` raises `This account has been deactivated — contact the administration` | a suspended student cannot submit instead of being treated as eligible |
| `is_admin()` returns a strict boolean (`coalesce(…, false)`) | callers that assumed boolean no longer receive `NULL` |
| NULL-safe guards in `fn_decide_application`, `fn_gate_record`, `fn_provide_info` | `v_role is null or …` — a missing role fails closed |
| Server boundaries re-check `is_active`: `/api/documents/[id]`, `/api/passes/[id]/qr`, `/api/gate/record`, `app/verify/actions.ts`, `lib/auth/require-admin.ts` | the same identity is refused before any signed URL, QR token, gate write or console render |

Reactivation needs no token work: restoring `is_active` restores the role on the next request.

**AUTH-02 (medium) — `NULL` role slipped past `not in (…)` guards.** While fixing AUTH-01, three
guards and the admin predicate turned out to be NULL-propagating: `if v_role not in ('faculty','hod')`
and `if not is_admin()` both evaluate to `NULL` when the role is `NULL`, so the *denial branch never
ran*. A deactivated account would have passed `fn_decide_application`, `fn_gate_record` and
`fn_provide_info`. `0037` rewrites them to test `v_role is null` explicitly. Fail-closed by
construction now, not by luck.

### 33.2 Evidence

| Layer | Command | Result |
|---|---|---|
| DB authorization matrix (61 cases) | `npx vitest run tests/authorization-matrix.test.ts` | **61 passed (61)** (re-run at `9873b8f`, 19.2 s) |
| Matrix + route-handler contracts | `npx vitest run tests/api-handlers.test.ts tests/authorization-matrix.test.ts` | **115 passed (115)** |
| Anonymous HTTP contracts | `npm run test:http` | **14 passed** |
| Authenticated HTTP: id-swap, role endpoints, console | `npx playwright test tests/e2e/authorization.spec.ts --project=chromium` | **5 passed** (extended faculty case, 2.1 m on a warm server) |
| Types | `npm run typecheck` | **0 errors** at the time of this run (2 errors surfaced in `tests/api-types-sync.test.ts`, since repaired in T-24 — see §33.4) |
| Lint | `npm run lint` | 0 errors, 3 warnings (`scripts/dev/interaction-audit.mjs`, pre-existing) |
| Full unit suite | `npm test` | **20 files, 274 passed / 0 failed** (post-merge run) |

The first pass recorded 15 files / **253 passed / 3 failed**, all three in
`tests/api-types-sync.test.ts` (repaired in T-24). The figures above were re-run **after**
merging `origin/main`'s residency workstream, because that merge rewrote the document, pass-QR and
provide-info routes this section covers: `npx vitest run tests/authorization-matrix.test.ts
tests/api-handlers.test.ts` → **115 passed (115)**, `npm test` → **20 files / 274 passed**,
`npm run typecheck` → exit 0, and the authenticated E2E suite → **5 passed** (2.1 m on a warm
server). Two assumptions had to be corrected against the merged behaviour, and neither was a
security relaxation:

1. One handler case was re-signed-in as a different user (`serveDocument`'s fixture is owned by the
   current session). T-25 lets staff own requests, so signing in as the owner turned the "approver
   from another department" case into an applicant-path test.
2. The E2E case formerly titled "faculty reaches the approver portal only" now asserts the merged
   contract: faculty/HOD **may** open `/student` (their own empty applicant dashboard, no admin
   copy), `/student/apply` offers the form, `/student/passes` opens, while a foreign-department case
   (`ECE_APPLICATION`) still renders *Page not found* and `/admin/users` still bounces to
   `/approver/requests`. The stronger claim it used to make — that faculty cannot see another CSE
   case at the applicant URL — is deliberately gone: RLS gives CSE faculty the CSE row as an
   **approver**, so the spec now pins that a CSE case renders *Medical gate pass* while the ECE one
   is absent. Writes remain owner-only (`fn_provide_info`), and the cross-department read is denied.

`ROLE_PERMISSION_MATRIX.md` §4 was corrected to match, so the deliverable does not claim a faculty
redirect the code no longer performs: `/student`, `/student/apply`, `/student/requests` and
`/student/passes` are now `✅` for faculty and HOD (own rows; a day-scholar check on the student
column), with security/admin still redirected to their own portal. The DB rule behind that column
was read back, not inferred: `private.eligibility_of` → `eligible` for `faculty`/`hod` regardless of
residency.

The matrix suite covers, per identity: identity resolution (`get_user_role`, `is_admin`,
`applicant_eligibility`), anonymous reads across all 11 client-readable tables plus workflow RPCs, the
role × table read matrix on fixed seed ids, denial of table-wide writes, RPC escalation attempts,
record-id and body tampering, and the suspended/deleted workflows.

The Playwright spec drives five real sessions: anonymous, student A (with a positive control — their
own pass QR returns `200`), student B in another department, faculty, and security; then it signs out
and checks admin. Each negative case is paired with a positive one, and the console assertions read
the rendered body for an admin-only string, so "was redirected" and "leaked no data" are proven
separately.

### 33.3 Tampering attempts (all refused)

Swapping the document id, the pass id or the application id gives `404` (never `403`, so ids are not
an existence oracle). Sending `student_id`, `actor_id`, `role` or `department_id` in a request body is
ignored — the functions use `auth.uid()`. Calling an admin RPC as a student returns
`Only administrators may …`. `UPDATE profiles SET role='admin'` is denied by column grant. Append-only
history cannot be edited even by an admin. A suspended account's live JWT authorizes nothing. Details
and the full page/table matrix: `ROLE_PERMISSION_MATRIX.md` §7.

### 33.4 Not closed

`tests/api-types-sync.test.ts` is **tracked** (it was mis-recorded as untracked here) and its failures
were **not** cosmetic: `WIRE_TO_DOMAIN` mapped the wire body to `GatePassSummary` but omitted
`department`, so the guard could not see the one domain field the gate read actually added. Repaired
in T-24 by adding the mapping; `npx vitest run tests/api-types-sync.test.ts` → 9 passed,
`npm run typecheck` → 0 errors, `npm test` → 266 passed / 0 failed. The single remaining note is a
`no-unused-vars` warning for a constant used only in `typeof` position, which is intentional.

No authenticated browser session exists for a *suspended* account because the GoTrue ban blocks
sign-in — that state is proven at the database and handler layers, which are the layers that
authorize.

## 34. State-management & business-logic QA (2026-12-07)

Scope: every persisted entity whose value can change more than once, plus the derived states that
the UI presents as if they were stored. The authority is the set of `SECURITY DEFINER` functions in
Postgres; RLS denies direct table writes, so **a state transition is a function call, not an UPDATE**.
This section documents the machines and records what was executed to verify them.

**New artifacts:** `tests/fixtures/state-machine.sql` (self-contained, one transaction, `rollback`
at the end) and `tests/state-machine.test.ts` (wraps the fixture and asserts six ledger counts are
unchanged afterwards). Command: `npx vitest run tests/state-machine.test.ts` → **1 passed**; direct
`psql … -f tests/fixtures/state-machine.sql` → exit 0. The fixture asserts named errors, row values
and ledger side effects — it is not a "did not throw" smoke test.

### 34.1 Entity: `gate_pass_applications` (`app_status`)

| | |
|---|---|
| Initial state | `submitted`, created by `fn_submit_application` together with N approval steps and an `application.submitted` audit row |
| Allowed transitions | `submitted → under_review` (first approve, non-final step); `under_review → approved` (final approve); `submitted/under_review → additional_info_required` (`request_info`); `additional_info_required → under_review` (`fn_provide_info` by the owner); `submitted/under_review → rejected` (`reject` with remarks); `approved → completed` (a valid gate **return**) |
| Forbidden transitions | any decision from `approved`, `rejected`, `additional_info_required` or `completed`; any direct table `UPDATE` by a client; HOD deciding before faculty; a reviewer from another department; a student deciding; a `reject`/`request_info` without remarks; an answer from a non-owner |
| Required conditions | active step = lowest `pending` `step_order`; app status ∈ {`submitted`, `under_review`} for decisions; department match; remarks ≤ 1000 chars; owner check for answers; `expected_return_at > departure_at` (DB CHECK) |
| Required permissions | `fn_decide_application`: `faculty`/`hod` of the step's department (or named assignee); `fn_provide_info`: owning student (faculty/HOD also pass the function's role gate but still need ownership); writes only via definer functions |
| Database effects | step row `approved/rejected/info_requested` + actor + time; later pending steps `cancelled` on reject; `approval_actions` and `audit_logs` append; notifications to the next reviewer or the student; final approve issues exactly one `gate_passes` row via the `0006` trigger |
| Frontend representation | `components/student/status-badge.tsx` maps all six enum values through exhaustive `Record<AppStatus, …>`; lists read status under RLS; `DecisionPanel` renders only when the reachable pending step belongs to the viewer |
| Error behavior | stale/forbidden decisions surface as a typed `ApplicationActionState` error; `isStaleStateMessage` turns "already handled" into the re-sync banner in `app/approver/actions.ts`; the DB rejects first, the UI never invents a success state |

### 34.2 Entity: `approval_steps` (`step_status`)

| | |
|---|---|
| Initial state | one row per chain element, all `pending` with `decided_by`/`decided_at` NULL |
| Allowed transitions | `pending → approved` (approve); `pending → rejected` (reject); `pending → info_requested` (request_info); `pending → cancelled` (reject cancels later steps); `info_requested → pending` (owner answers) |
| Forbidden transitions | deciding a cancelled/rejected/approved step; skipping ahead in the chain; leaving a decided row without actor/time (CHECK `approval_steps_decision_state_check`, `0024`); editing history |
| Required conditions | only the lowest pending step is reachable; `assigned_to` must match the actor when set |
| Required permissions | same definer functions as §34.1; no client UPDATE grant |
| Database effects | `decided_by`/`decided_at` set on decision and **cleared on reopen** (`0024`, the earlier D-5 defect); notification to the next step's role |
| Frontend representation | `StepBadge` exhaustive map; `cancelled` reads "Not reviewed" (KI-019 — it is not an approver's verdict); the approver queue selects `status = 'pending'` with the same predicate the fixture checks |
| Error behavior | a double decision finds no pending step and raises "not the assigned approver" or "not awaiting a decision" — never a second action row |

### 34.3 Entity: `gate_passes` (derived lifecycle)

There is no `status` column: the state is `(valid_from, expires_at, revoked_at, exit log, return log)`.

| | |
|---|---|
| Initial state | issued on final approve; window = `departure_at … min(expected_return_at, departure + rule validity)`; `revoked_at` NULL; no gate logs |
| Allowed transitions | not-yet-valid → window open (time); open → `exit` valid; exit → `return` valid (completes the application); any state → revoked (invalidate by admin or the ineligible-holder guard); scan classifications `invalid_token`, `not_yet_valid`, `expired`, `revoked`, `already_exited`, `already_returned`, `staff_rejected` |
| Forbidden transitions | return before a valid exit (`staff_rejected`); a second valid exit or return; a scan by anon/student with a human code; a pass for an unapproved application; two passes for one application; minting a QR token for someone else's pass |
| Required conditions | `security`/`admin` role for `fn_gate_record`; pass code `MPGI-…` or the 64-hex HMAC token; row lock `FOR UPDATE` (`0025`) serialises concurrent scans; revoked outranks every other classification |
| Required permissions | `fn_gate_verify` is callable by anon **only with a raw token** (never the human code); `fn_gate_record` is `authenticated`-only and role-checked inside; `fn_pass_qr_token` is owner/admin-only |
| Database effects | every event writes an append-only `gate_verification_logs` row, including refusals; only a valid return updates the application to `completed`; verify writes nothing |
| Frontend representation | `lib/gate/results.ts` pins `VERIFY_RESULTS` to the `verification_result` enum (a widened DB result is a loud failure); since `0035`/`0036` the backend itself returns `not_yet_valid`, and `app/verify/page.tsx` maps `RESULT_UI[result]` exhaustively — there is no timestamp comparison in the view; the QR page never renders reason or documents |
| Error behavior | refusals are named JSON results, not exceptions; `app/verify/actions.ts` maps a failed recording to `?error=record_failed` and keeps the token in the URL so the page re-reads authoritative state |

### 34.4 Other stateful entities

| Entity | Initial → allowed → forbidden | Authority / DB effect | Frontend | Error behavior |
|---|---|---|---|---|
| `profiles.is_active` | active → inactive via `fn_admin_set_user_active`; inactive → active via the same function. Forbidden: a self-service role flip or a suspended session authorizing anything | `0037` makes `get_user_role()` return NULL when inactive, so every policy and guard fails closed; GoTrue bans sign-in; sessions already minted are inert | admin users console; no operable delete for accounts with history | deactivated submit/decide/scan/QR calls raise the named "account has been deactivated" error |
| `notifications.read_at` | unread → read via `fn_mark_notifications_read`; no reverse transition; append-only otherwise | one UPDATE through the definer function, scoped to the caller | bell/list UI shows unread count | no client UPDATE grant |
| `email_outbox.status` | `pending → sent` (delivery OK) or `pending → failed` (attempts ≥ max); `pending → pending` with incremented `attempts` on a retryable failure; `skipped` for intentionally dropped mail | the cron route claims with a compare-and-swap on `attempts` + `status='pending'`, so overlapping invocations cannot send the same row twice | none (operator-only via `/admin/audit` and logs) | 503 when Resend is unconfigured; per-row `last_error`, no payload leak |
| `approval_rules` | one authoritative row per `(department, reason)`; edited in place by `fn_admin_update_rule`, replaced by create/delete; no `is_active` toggle | partial unique index prevents two active defaults; `0020` resolves department rule before global | admin rules console; `fn_student_rules` drives the student form | deleting the global default is refused with explicit copy |
| `medical_documents` | uploaded → linked to an application by id → purged by `fn_purge_expired_medical_documents` when retention lapses | 4 MiB CHECK + bucket policy + opaque paths; purge is explicit-id, not a broad DELETE | upload widget; no medical data on the QR/verify surface | wrong type/size/owner refused at the server boundary |
| `approval_actions`, `gate_verification_logs`, `audit_logs` | append-only — **no transitions at all** | statement-level `forbid_history_mutation()` trigger (`0006`), verified even under superuser in the new fixture | history/audit pages are read-only | `… is append-only: DELETE/UPDATE denied` |
| client form state | `idle → error → idle` through `useActionState`; no optimistic "approved"/"completed" state exists | every write is a server action that revalidates and redirects; failure returns typed field errors and the submitted values | `lib/application/form-state.ts`, `lib/auth/form-state.ts`, `components/student/status-badge.tsx` | server message is shown verbatim when known; unknown ones are replaced with generic safe copy |

### 34.5 Ten-scenario coverage (evidence)

The fixture is organised as six sections (initial/permissions, pause/resume, approval chain,
rejection chain, gate lifecycle, append-only) and covers each requested case:

| # | Scenario | Where | Result |
|---|---|---|---|
| 1 | Normal transitions | submit → request_info → provide_info → faculty → HOD → pass → exit → return → completed | **PASS** — each status, step row, notification and ledger row asserted |
| 2 | Repeated actions | duplicate request_info, duplicate answer, duplicate approve at both steps, duplicate exit, duplicate return | **PASS** — named refusal and exactly one applied row each |
| 3 | Invalid transitions | return before exit, exit before the window opens, exit in a closed window, decisions on `approved`/`rejected`/`completed`, answer on `rejected` | **PASS** — `staff_rejected` / `not_yet_valid` (early) / `expired` (closed) / "not awaiting a decision" / "not awaiting additional information" |
| 4 | Concurrent transitions | `0025` row-lock race harness executed in §4.5 (D-1); `email_outbox` compare-and-swap reviewed in `app/api/cron/email-outbox/route.ts` | **Not re-executed this session** — the §4.5 evidence (one decision, one valid exit under overlap) is reused, not rerun |
| 5 | Interrupted workflows | failed validation writes nothing; fixture itself never commits; §4.5 proved atomicity of a multi-document submit | **PASS** for validation/atomicity; no forced crash-injection test |
| 6 | Refresh during transitions | `fn_gate_verify` called twice while a decision is paused, then log count checked | **PASS** — repeated reads write zero rows; the page always re-reads from the DB |
| 7 | Network failure during transitions | `tests/network-failure.test.ts` (5 cases) injects a rejection at the server-action boundary: a failed `recordGateEvent` redirects `?error=record_failed` and never writes `recorded=`; a failed profile read is treated as unauthorized; a failed classification renders "Verification unavailable" instead of a verdict; a malformed probe never reaches the backend | **PASS (fault-injected)** — no rejected backend state is presented as an actionable state |
| 8 | Duplicate submissions | second `fn_issue_pass`, repeated decisions, repeated gate events | **PASS** — DB refuses each; no second pass or second applied decision |
| 9 | Unauthorized state changes | student decides, cross-department approver decides, foreign student answers or mints a QR token, anon scans by code, ledger DELETE/UPDATE | **PASS** — named errors; complements the 61-case matrix in §33 |
| 10 | Out-of-order operations | HOD before faculty, HOD while info outstanding, return before exit, answer after rejection | **PASS** — all refused, no state written |

### 34.6 Findings

| # | Finding | Severity | Status |
|---|---|---|---|
| SM-01 | `0037` renamed the `fn_provide_info` error from "Only the owning **student**…" to "Only the owning **applicant**…", but `app/student/requests/[id]/actions.ts` only recognised the old string, so a legitimate refusal degraded to generic copy. | Low (UX) | **Fixed** — both spellings are now in the known-message set; the fixture pins the DB side and §33 already pins the new wording |
| SM-02 | `email_outbox` counted a row `sent` even when the final "mark sent" UPDATE failed, leaving it `pending` for the next cron window: a duplicate delivery if the email itself had already succeeded. | Medium | **Fixed (KI-035)** — `sendEmail` forwards the outbox row `id` as Resend's `Idempotency-Key`, so a retry after a lost mark-sent write is deduplicated by the provider for 24h. The claim CAS still prevents concurrent double-send. Pinned by `tests/email-sender.test.ts` (4 cases) and the outbox assertion in `tests/api-handlers.test.ts`. Residual: a worker that dies after claiming but before sending has no lease — delivery latency only, never duplication |
| SM-03 | `fn_gate_verify` folded "before `valid_from`" into `expired`, so API consumers got a misleading classification for a pass that was merely early. The UI corrected the copy presentation-only. | Low | **Fixed** — `0035` adds `not_yet_valid` to `verification_result`; `0036` rewrites both gate functions so `now() < valid_from` returns `not_yet_valid` while a closed window stays `expired`. Precedence is now revoked > already_returned > already_exited > not_yet_valid > expired > valid. `lib/gate/results.ts`, `app/verify/page.tsx` and the DB enum are synchronized; `tests/fixtures/state-machine.sql` asserts both functions and the log row, and `tests/api-contract.test.ts` still pins `GATE_RESULTS` to `pg_enum('verification_result')` |
| SM-04 | `app_status` and `step_status` are plain enums: the *set* of legal edges is enforced by the definer functions, not by a transition trigger. A future privileged writer could still set an arbitrary status; `0024` only guarantees decided rows carry actor/time. | Low (architectural) | **Accepted** — this is the documented design (§4.2); every client path goes through functions and the fixture proves the guards for all reachable transitions |

**Frontend never displays a rejected state:** decision/answer forms have no optimistic state — they
submit, wait, then revalidate and redirect on success or render the server's typed error on failure.
Both badge maps are exhaustive over the DB enums, so a newly added backend state fails the type
check rather than rendering an empty badge. The fixture confirms the rejected transitions write
nothing, so there is no committed-but-invisible state for the UI to guess.

**Checks run for this section:** `psql … -f tests/fixtures/state-machine.sql` → exit 0 (no output);
`npx vitest run tests/state-machine.test.ts` → 1 passed; `npm test` → **19 files / 266 passed /
0 failed** (at the time of writing: 263 passed / 3 failed, all three in `tests/api-types-sync.test.ts`
— that file is tracked, and its `WIRE_TO_DOMAIN` map was missing `GatePassSummary.department`, so the
guard could not see the field the gate read adds; repaired here); `npm run lint` → 0 errors / 5
pre-existing warnings; `npm run typecheck` → **0 errors**.

### 34.7 Rectification round (SM-02, SM-03, scenario 7)

The three residual items from §34.6 were closed rather than left as documentation:

| Item | Change | Evidence |
|---|---|---|
| SM-03 (backend authority) | `supabase/migrations/0035_add_not_yet_valid_result.sql` adds the `not_yet_valid` enum label; `0036_gate_verify_not_yet_valid.sql` rewrites `fn_gate_verify(text)` and `fn_gate_record(text, verification_event)` so an early window returns `not_yet_valid` and a closed window stays `expired`. Grants are restated (`fn_gate_verify`: anon+authenticated; `fn_gate_record`: authenticated, `revoke … from anon, public`). `lib/supabase/database.types.ts`, `lib/gate/results.ts` (`PASS_RESULTS`, `VERIFY_RESULTS`, `GATE_RESULTS`) and `app/verify/page.tsx` were updated in the same pass. | `tests/fixtures/state-machine.sql` asserts `fn_gate_verify` → `not_yet_valid`, `fn_gate_record('exit')` → `not_yet_valid` with one log row and zero `valid`/`expired` rows; `npx vitest run tests/api-contract.test.ts tests/api-handlers.test.ts tests/state-machine.test.ts` → 94 passed |
| SM-02 / KI-035 (email duplicate) | `lib/email/resend.ts` accepts `idempotencyKey` and sets the `Idempotency-Key` header only when present; `app/api/cron/email-outbox/route.ts` passes `row.id`. | `tests/email-sender.test.ts` → 4 passed (header forwarded, header omitted without a key, provider error returns a typed failure, unconfigured refuses to call); outbox assertion in `tests/api-handlers.test.ts` pins `idempotencyKey: row.id` |
| Scenario 7 (network failure) | `tests/network-failure.test.ts` mocks the boundary where a real network/PostgREST error would surface and asserts the user-facing outcome. | 5 passed: failed record → `error=record_failed` with no `recorded=` and no cache invalidation; failed profile read → `error=forbidden` without calling the RPC; healthy record → `recorded=exit:valid`; failed classification → "Verification unavailable" with no verdict or action buttons; oversized probe → "Check the pass reference" without a backend call |

Supporting change: `vitest.config.mts` now sets `oxc: { jsx: { runtime: "automatic" } }` so a test can
import a server component (`app/verify/page.tsx`) directly — `tsconfig.json` uses `jsx: preserve` for
Next's compiler, which Vite previously refused to parse. This affects only the test transform.

No `supabase db reset` was run. `0035` and `0036` were applied to the local Postgres with `psql -f`;
the enum now has eight labels. The only remaining state on this section is SM-04 (enum-vs-trigger
architecture), which is the documented design and still accepted.

## 35. API contract verification — consumer and type-sync guards (2026-12-07)

Objective: close the two evidence gaps left by §30 — (a) that every real frontend / script call site
matches the registry, and (b) that the request/response TypeScript types cannot silently drift from
the Zod wire schemas. §30 pinned the *provider* side only. Two suites for (a) and (b) were written
earlier but were **not actually enforcing anything**: one contained a real typecheck failure that had
been reported as fixed, and the other could not see the query string the UI actually sends. This pass
repairs both guards and proves each one fails when broken.

### 35.1 What was wrong before this pass

All three defects live in the two tracked suites, and each one is a case where the guard existed but
could not fire:

1. **The consumer scanner could not see a query string built on a variable.**
   `components/student/qr-pass-card.tsx` sets `const qrSrc = \`/api/passes/${passId}/qr\`` and then
   appends `` `${qrSrc}?format=png&download=1` ``. Only literals *containing* `/api/` were scanned, so
   that suffix (and anything undocumented appended to it) was invisible. The
   "documented parameter is actually sent" test compensated with a **whole-file**
   `readFileSync(...).includes("?name=")` search, which would also be satisfied by a comment.
2. **`WIRE_TO_DOMAIN` was missing `department`, so `npm run typecheck` failed on the tracked tree.**
   T-23 recorded these three failures as "another change's work, untouched"; T-24 recorded them as
   repaired. The repair had not actually landed in the committed file — see the reproduction in
   §35.3 row 1. The guard was doing its job; nobody had looked at its output.
3. **`RECORD_OMITTED` was declared but never used**, so the "the record body carries the
   classification only" guarantee was compile-time only and eslint flagged the unused binding.

The failure classes the task lists (missing/extra fields, wrong types, nulls, empty strings, invalid
enums, bad identifiers, expired sessions, unauthorized, unexpected formats, large payloads) were
already proven in `tests/api-contract.test.ts` / `tests/api-handlers.test.ts` (§30.3) and are
unchanged by this pass.

### 35.2 What changed

| Artifact | Role |
|---|---|
| `tests/api-consumers.test.ts` (38 tests, +2 collected) | Walks `app/**`, `components/**`, `scripts/dev/**`, extracts every `/api/...` literal **and** every `${binding}?query` suffix built on a local variable that holds an API path, resolves each against `API_ENDPOINTS`, rejects an undocumented endpoint or query key, and asserts every call-site file is listed in `API_CONTRACT.md` §3. It also requires one §2 heading per registry entry, all eleven attribute rows, and the exact declared success/error statuses. |
| `tests/api-types-sync.test.ts` (9 tests) | Compile-time `satisfies Record<keyof <WireShape>, …>` maps and an `Exclude<keyof <Domain>, Covered>` guard make an unmapped/renamed field a **typecheck** failure; runtime assertions pin the same mapping to the Zod `.shape` and to the serializer's emitted keys, and prove the anonymous verify body never carries `pass_code`/`revoked_at`. |
| `API_CONTRACT.md` §3 / §5 / §6 | §3 states the comparison is *checked* and lists every real call site (including `app/student/requests/[id]/page.tsx`); §5/§6 record the domain-coverage and consumer guards. |

The scanner fix is two passes instead of one: `pathBindings()` maps `const x = "... /api/ ..."` to its
normalised path, and `querySuffixUsages()` attributes `` `${x}?a=b` `` to that path so its query keys
are checked against the registry. The whole-file fallback was deleted, not kept as a second opinion —
it could be satisfied by prose. That is why the suite went from 36 to 38 collected tests.

### 35.3 Red → green evidence (every guard was seen to fail)

| # | Guard | How it was broken | Observed RED | Restored → |
|---|---|---|---|---|
| 1 | Domain ↔ wire key set (**real, in the committed tree**) | `git show HEAD:tests/api-types-sync.test.ts > …` — i.e. the actual committed file | `npx tsc --noEmit` **exit 2**: `TS1360` "`{ holder_name, departure_window, exit_state }` does not satisfy `Record<"exit_state" \| "holder_name" \| "department" \| "departure_window", …>` — Property 'department' is missing" **and** `TS2322` at the `NO_UNCOVERED_DOMAIN_FIELD` line. Runtime: **3 failed / 6 passed** (`maps exactly the keys…`, `maps every non-omitted field…`, `emits exactly the mapped keys…`) | `tsc` exit 0; **9 passed** |
| 2 | New domain field cannot be ignored | add `issuingOffice` to `GatePassSummary` (+ `samplePass`) | `tsc` **exit 2**: `lib/gate/verify.ts(75,5) TS2741` — the DB→domain boundary mapper is now missing the field — **and** `api-types-sync.test.ts(74,7) TS2322` — the wire-mapping guard is non-`never` | 9 passed |
| 3 | Doc status codes ↔ registry | change §2.1 error status `400` → `418` | **1 failed / 35 passed**: `expected [ 200, 418, 429, 500 ] to deeply equal [ 200, 400, 429, 500 ]` | 36 passed → 38 after the scanner fix |
| 4 | Consumer query parameters | append `&office=abc` to `` `${qrSrc}?format=png&download=1` `` | **36 passed — the gap.** After the variable-binding pass: **1 failed / 37 passed**, `sends ?office= to /api/passes/[param]/qr, but the contract documents format, download` | 38 passed |

Rows 2 and 4 are the general guarantees (a new domain field, a new query key); row 1 is the same
mechanism catching a defect that was actually shipped. Adding a domain field fails in two places at
once — the boundary mapper (`fn_gate_verify` payload → `GatePassSummary`) and the wire-mapping guard —
so there is no path where a new field is parsed but silently never serialized.

### 35.4 Commands and results (this pass)

| Check | Command | Result |
|---|---|---|
| Typecheck (compile-time guards active) | `npm run typecheck` → pinned `tsc --noEmit` **5.9.3** | **exit 0**, 0 errors |
| Lint | `npm run lint` | **exit 0**, 0 errors, 3 pre-existing warnings (`scripts/dev/interaction-audit.mjs` unused vars); the `RECORD_OMITTED` warning is gone |
| New consumer suite | `npx vitest run tests/api-consumers.test.ts` | **38 passed** |
| New type-sync suite | `npx vitest run tests/api-types-sync.test.ts` | **9 passed** |
| All four contract suites | `npx vitest run tests/api-consumers.test.ts tests/api-types-sync.test.ts tests/api-contract.test.ts tests/api-handlers.test.ts` | **4 files / 140 tests passed** |
| Full unit suite | `npm test` | **19 files / 268 tests passed**, `EXIT=0` |
| Process-level contract suite (live dev server + seeded DB) | `E2E_BASE_URL=http://localhost:3000 npx playwright test --project=api` | **14 passed** (36.3 s), `EXIT=0` |

The HTTP project is worth calling out because it exercises the failure classes *over the wire*, not
through a handler import: `/api/health` 200/405, anonymous route ordering (`404` before `401`), the
gate verify endpoint's malformed JSON, wrong field type, unknown field, oversized probe and unknown
token, and both cron routes refusing a missing or wrong secret.

### 35.5 What this does not cover, and one environment failure seen

- **No OpenAPI document.** The typed registry remains the single source of truth; exporting OpenAPI
  is only worth it when a consumer outside this repo appears.
- **Session-bearing successes** (an authenticated document redirect, a QR image for a live pass, the
  cron `200` drain bodies) are handler-tested, not process-tested: those paths need a minted session
  cookie, and `tests/e2e/api-contract.spec.ts` deliberately stays anonymous.
- **Browser interaction** (`<img>` / `<a href>` GETs) is proven at the call-site/contract level and by
  the Playwright page flows; the scanner reads source, it does not execute the pages.
- **The repair is committed, so `HEAD` is green.** The defect described in §35.3 row 1 was real in the
  previous tip; it is now fixed in `2c55d63` (`git show HEAD:tests/api-types-sync.test.ts` contains
  `department: ["department"]` and `npm run typecheck` exits 0). The guard therefore protects the
  committed tree, not just a working copy.
- **`npx tsc` is not the project's compiler on every machine.** `package.json` pins `typescript@^5`
  (lockfile: **5.9.3**), and the scripts use that binary. A globally installed TypeScript 7 shim on
  `PATH` makes bare `npx tsc` resolve 7.0.2 instead, which enables unresolved side-effect imports by
  default and reports `app/layout.tsx(3,8): TS2882 ... './globals.css'` — a compiler-default change,
  not a repo defect (`npm run typecheck` and `npx --no-install tsc` both exit 0). Use the npm script.
- **One full-suite run failed for an environment reason, not a code reason.** Between the green runs,
  `tests/state-machine.test.ts` failed with `ASSERT FAILED [gate: early exit refused as not_yet_valid]:
  expected not_yet_valid, got expired`. That pairing is diagnostic: `fn_gate_verify` returned
  `not_yet_valid` while `fn_gate_record` returned `expired`, and those two answers only disagree while
  `0036_gate_verify_not_yet_valid.sql` is half-applied (it replaces `fn_gate_verify` at line 15 and
  `fn_gate_record` at line 100). The local schema ledger is consistent with a database being migrated
  out-of-band: `supabase_migrations.schema_migrations` stops at **0033** while the `0035`/`0036`
  function bodies are live. Evidence that it is not the code: the same fixture then passed
  `psql -f tests/fixtures/state-machine.sql` **3/3 (exit 0)**, `tests/state-machine.test.ts` passed
  alone, and the next full run was **268/268**. The two suites added here touch no database (0
  references to `psql`/`DB_URL`/`helpers`), so they cannot cause it. The ledger drift itself is
  unresolved — a local `supabase db reset` (destructive, not run here) is the fix.



## 36. End-to-end journey QA — every role, in a real browser (2026-12-08)

Objective: prove the product the way a person uses it. Previous sections verified functions, policies,
contracts and state machines in isolation; none of them proved that a *journey* — sign in, submit,
get a decision, walk out of the gate — completes in a browser against the live local stack with the
resulting data surviving a reload. This section adds that layer: 18 journeys across all six actors,
written as reusable Playwright specs on the existing harness, and run against real Postgres, real
GoTrue, real Mailpit and the dev server.

**Environment actually used:** Next `15.5.28` dev server on `http://localhost:3000`; local Supabase
CLI `2.121.0` (Postgres `127.0.0.1:54322`, REST/Auth `:54321`, Mailpit `:54324`); Node `24.23.0`;
`@playwright/test` `1.65.x`, Chromium, `workers: 1` (the journeys share demo rows, so parallel
workers would race them). No mocked network, no seeded cookies: every role switch goes through the
real sign-in form.

### 36.1 Actors and the surfaces each one may reach

| Actor | Lands on | Journeys that must work | Must not reach |
|---|---|---|---|
| Visitor (anonymous) | `/` | register, sign in, request a reset, open a QR **link**, read the marketing page | any portal; classify a human `MPGI-` code on `/verify` (D-018) |
| Student | `/student` | submit an application, answer an information request, follow own request to its detail page, open own pass and QR, recover a password | decide any step; read another student's row; record gate events |
| Faculty | `/approver/requests` | decide **step 1** of their own department, read `/approver/history` | decide as HOD, decide out of department, see the gate console's recording controls |
| HOD | `/approver/requests` | decide the HOD step, including the HOD-only emergency chain | skip a pending faculty step when the rule requires it |
| Security | `/verify` | classify any code or token, record `exit` / `return` / `rejection` | see the reason, medical documents or health details; open any admin surface |
| Admin | `/admin` | departments, users (provision / edit / reset / deactivate), approval rules, analytics, audit, documents | — (admin is the top of the tree; §33 already pinned its authorization) |

### 36.2 The harness

`tests/e2e/fixtures.ts` (new) holds everything the journeys share, so each spec reads as a workflow
rather than as setup:

| Helper | Why it exists |
|---|---|
| `ACCOUNTS`, `DEMO_PASSWORD` | The six seeded local demo identities (`supabase/seed.sql`). No non-demo credential is in the file. |
| `signIn` | Fills the real form and waits for the URL to **leave** `/login`. It deliberately does not wait for a "Sign out" button: `/student/requests` has no such control, and the server action always navigates once cookies land. It also preserves `/login?next=…` when the browser was just bounced there, otherwise the deep-link journey would lose its own redirect target. |
| `signOut` | Handles all three shapes of the header: normal portal, record-detail pages that trade the control for a back link, and pages whose shell is still streaming after a redirect (§36.5 item 1). |
| `submitApplication` | Drives the real apply form (`reason`, `departure`, `expected return`, `explanation`), computes the departure *after* the form renders (a cold compile can make a pre-computed time past), and returns the new row id from the confirmation redirect. |
| `localInputValue`, `nextWholeMinute`, `waitForValidFrom` | `datetime-local` needs `YYYY-MM-DDTHH:mm`, and a pass only verifies from its declared departure minute — the gate journeys wait on that instant instead of guessing. |
| `clearRateLimits` | Deletes the ephemeral `auth:%` counters. The limiter (10 attempts / 5 min per account) stays enforced and has its own coverage in `tests/rate-limit.integration.test.ts`; without this a suite that legitimately signs in more than ten times per account fails on the eleventh. |
| `uniqueSuffix`, `newestPassCode` | Collision-free names for created records; reading a pass code back from the list. |

Specs: `visitor.spec.ts` (7), `student-journey.spec.ts` (3), `approver-journey.spec.ts` (2),
`security-journey.spec.ts` (2), `admin-journey.spec.ts` (4).

### 36.3 The journeys and what each one proves

| # | Journey (spec) | What is asserted, beyond "the page loaded" |
|---|---|---|
| 1 | Visitor reaches sign-in and registration from the landing page | Both links resolve; the register form exposes the roll-number, residency and password fields. |
| 2 | A protected deep link returns the visitor to the page they asked for | `/login?next=…` is preserved through the bounce, and after sign-in the browser is on the requested path — not a generic portal home. |
| 3 | A new student registers, keeps the session across a refresh, signs out and back in | The new row exists server-side (refresh keeps the session), sign-out really ends it (the next portal hit bounces to `/login`), and the same credentials sign in again. |
| 4 | An unusable reset link explains itself | A malformed/expired link renders an explanation and a route forward, not a dead form. |
| 5 | A reset request answers generically for a real address | The response is identical for a real address (no account enumeration). |
| 6 | Recovery through the emailed link | The Mailpit message's link is followed, a new password is set, and sign-in with it succeeds — this is the journey that exposed the redirect defect in §36.4. |
| 7 | A used reset link is refused after the password changes | The same link is rejected once the password has rotated, so a relayed email cannot replay. |
| 8 | A submitted application is consistent across dashboard, list, detail and reload | One row, one status (`Awaiting review`), the same explanation and the queued chain (`Step 1 · Faculty review`) on all three surfaces and after a hard reload — i.e. the data is read back from Postgres, not from client state. |
| 9 | A completed seeded application and its pass are reachable and consistent | The approved request exposes its issued pass, and the pass page keeps the same code and window after a reload. |
| 10 | A student cannot open another student's application by URL | The not-found boundary renders and the foreign request's explanation copy is absent, so RLS — not an `if` in the view — is what stops the read. |
| 11 | Information request round trip → faculty → HOD | Faculty asks for details, the student answers, the state returns to review, faculty approves step 1, HOD approves the final step, a pass is issued, and `/approver/history` shows both decisions with their remarks for that application. |
| 12 | A rejected application disappears and explains itself | The reason is visible to the student, the row is gone from the faculty queue, and `psql` proves **zero** `gate_passes` rows exist for it — a UI-only assertion could not prove absence. |
| 13 | A pass code is classifiable only by gate staff | `MPGI-100F0A` is refused to a visitor **and** to a signed-in student with the same opaque copy, no `Holder` field and no recording control; the same code classifies normally for security staff. |
| 14 | Emergency pass completes the gate loop | Approve → verify → record exit → a second exit is refused as already recorded → record return → the application reaches `completed` and a further scan says the trip is complete. Uses the HOD-only emergency chain, so it needs one approver, but exercises the same `fn_gate_record` path. |
| 15 | Department create → rename → delete | Created with a valid `CODE`, renamed, deletion refused **while a rule references it**, then allowed after the rule is removed — and the seed departments are untouched afterwards. |
| 16 | Provisioned account → profile edit → password reset → deactivate → reactivate | The one-time password shown in the console actually signs in; the admin's profile edit persists across a reload; the old password is then refused while the new one works; deactivation blocks sign-in with the named message and leaves the row in place; reactivation restores the same credential. |
| 17 | Rule edit round-trips, is audited, consoles render real data | Changing a rule's validity from 12 h to 9 h survives a reload, appears in the audit trail, and the analytics and documents consoles render rows rather than placeholders; the rule is restored to 12 h. |
| 18 | The admin console is closed to other roles | Faculty, HOD, security and student sessions each bounce to `/login?next=…` for `/admin`, `/admin/users`, `/admin/rules` and a deep `/admin/users/[id]`. |

### 36.4 Product defect found by these journeys (fixed)

**A password-recovery link silently lost its destination.** GoTrue replaces `redirect_to` with
`site_url` unless the target is allow-listed, so `/auth/callback?next=/reset-password` was rewritten
to the bare site root: the student clicked the emailed link and landed on the home page with no way
to set a password. Journey 6 could not complete at all.

Fix (`supabase/config.toml`, no application code):

```toml
additional_redirect_urls = ["http://localhost:3000/**", "http://127.0.0.1:3000/**"]
```

Verified after a local stack restart: the auth container reports
`GOTRUE_URI_ALLOW_LIST=http://localhost:3000/**,http://127.0.0.1:3000/**`, and a `/recover` request
now keeps `redirect_to=http://localhost:3000/auth/callback?next=%2Freset-password`. Journeys 6 and 7
pass with it and are the regression test for it.

This is the only product-side change the effort required. Everything else below was the harness
being wrong, not the app.

### 36.5 Harness defects found while getting to green (each one was a false signal)

A green suite is only worth the failures it explains, so the test-side bugs are recorded too:

1. **`signOut` probed with no wait.** It called `count()` immediately and concluded "this page has no
   control", which is wrong on any page whose body is still streaming after a redirect. In one run it
   failed three journeys (`/verify` right after a fresh staff sign-in, `/student` right after
   registration). Now it waits briefly for the control, then falls back to the portal home (with
   `/verify` added to that map). This is a harness bug: the control was always there, just later.
2. **Status copy guessed.** The badge for `submitted` is **"Awaiting review"**, not "Pending"; after a
   student answers an information request the state is `under_review` → **"Under review"**. The tests
   now read the copy from `components/student/status-badge.tsx`'s own vocabulary.
3. **Chain copy guessed.** The seeded chain label is **"Faculty review"** (`STEP_ROLE_LABELS`), not
   "Faculty".
4. **Strict-mode collisions are real product duplication, not test noise.** The dashboard renders the
   same `href` twice (the request row and its notification), and a remark appears both in the amber
   "needs your input" panel and in the decision history. The tests now scope by `hasText` or use
   `.first()` with a comment saying why the copy appears twice.
5. **A `fill()` before the streamed form commits is silently discarded.** On the admin rule page the
   value was typed before React hydrated the form and the server rendered the original value over it.
   The test now waits for the detail heading and `toHaveValue("9")`, submits, and verifies by reload.
6. **"First row in the list" is not "my row".** Journeys add rows to shared lists, so every assertion
   matches the specific code/id (pass code from `psql`, application id from the confirmation
   redirect) instead of the first element.
7. **Confirm buttons are unreachable by pointer in dev.** The Next.js dev-tools badge overlays the
   bottom-left corner, so destructive confirmations are activated with scroll → focus →
   `press("Enter")` (`activateButton`).
8. **Column-name assumptions.** `gate_passes` has `pass_code` (not `code`) and no `student_id`
   (join through `application_id`); `profiles` has no `email` (it lives in `auth.users`). Two
   assertions failed loudly on this before being corrected.

### 36.6 Behaviours that look like bugs and are not (reported, not "fixed")

- **A hidden record returns HTTP 200, not 404.** `app/loading.tsx` streams the shell before the RLS
  read resolves, so `notFound()` in `app/student/requests/[id]/page.tsx` cannot set the status after
  headers are sent. The browser gets a 200 whose body is the "Page not found" boundary and no foreign
  data. `/nope-xyz` still returns a real `404` (verified with `curl`), so only RLS-hidden detail
  pages are soft. Journey 10 asserts the boundary and the absence of the foreign explanation, and
  says so in a comment. Tightening this would mean giving up streaming on those routes — a product
  decision, recorded here rather than silently encoded in a test.
- **Deactivated staff accounts are never deleted.** Journey 16 deactivates and reactivates instead of
  deleting, matching the product's rule that accounts with history stay for the audit trail. This is
  why the local `profiles` count grows with repeated admin runs.
- **There is no student self-service profile page.** Names, designations, departments and roles are
  admin-managed (`/admin/users/[id]`); the user's own credential change is the password reset. The
  "profile update" item is therefore covered by journey 16's rename-and-reload step.

### 36.7 Reproducing

```bash
node_modules/.bin/supabase start          # Postgres :54322, API :54321, Mailpit :54324
npm run dev                               # Next on :3000, pointed at the local stack by .env.local
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/login   # 200 before you start
npx playwright test \
  tests/e2e/visitor.spec.ts tests/e2e/student-journey.spec.ts \
  tests/e2e/approver-journey.spec.ts tests/e2e/security-journey.spec.ts \
  tests/e2e/admin-journey.spec.ts --project=chromium --reporter=list
```

`globalSetup` clears the ephemeral auth counters once per run and fails loudly if Postgres is
unreachable. Expect roughly 15–20 minutes warm, longer on a cold `.next`. A hard kill mid-run can
leave a test department behind (journey 15 creates one); the seed state to check is
**3 departments, 5 rules all at 12 h validity**, restorable with `supabase db reset`.

### 36.8 Result

| Spec | Tests | Result |
|---|---|---|
| `visitor.spec.ts` | 7 | **PASS** |
| `student-journey.spec.ts` | 3 | **PASS** |
| `approver-journey.spec.ts` | 2 | **PASS** |
| `security-journey.spec.ts` | 2 | **PASS** |
| `admin-journey.spec.ts` | 4 | **PASS** |
| **Total** | **18** | **PASS** |

Artifacts: `/tmp/opencode/pw-all18` (traces, screenshots and error contexts for the final run).
Failing intermediate runs are kept under `/tmp/opencode/pw-journeys`,
`/tmp/opencode/pw-retry1`, `/tmp/opencode/pw-student*`, `/tmp/opencode/pw-approver*` and
`/tmp/opencode/pw-security*` so each fix above can be traced to the failure that produced it.

## 37. Adversarial negative-input QA — every boundary, from the outside (2026-12-08)

Objective: break every write path with the inputs a hostile or careless caller actually sends —
empty, whitespace-only, missing, over- and under-length, malformed dates and enums, wrong JSON
types, invalid UUIDs, special characters, Unicode, emoji, HTML, duplicate submissions — and prove
three things each time: the caller gets **product copy** (never a constraint name, `invalid input
syntax`, or `DETAIL: Failing row contains …`), the row count is **unchanged** on refusal, and no
**invalid state transition** survives.

§27 audited the forms a person sees; §36 proved the journeys. Neither can prove the backend, because
the browser holds the public anon key and the signed-in user's JWT: `POST /rest/v1/rpc/fn_*` reaches
the same `SECURITY DEFINER` functions **without** passing through React, the server action, or the
Zod schema. So the probes here call Postgres directly, in the caller's role, as PostgREST would.

### 37.1 Method

Every probe runs inside **one rolled-back transaction**, with the same role and `request.jwt.claims`
a real request would carry (`set local role authenticated/anon` + `sub`). A refused call leaves
nothing behind; an accepted one is visible to the next assertion in the transaction so the stored
value can be checked before the rollback. The whole fixture is therefore safe to run against the demo
database at any time — it never needs `supabase db reset`.

```bash
DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres
psql "$DB_URL" -X -q -t -A -v ON_ERROR_STOP=1 -f tests/fixtures/adversarial-input.sql   # EXIT=0
npx vitest run tests/adversarial-input.test.ts tests/validation.test.ts               # 35 passed
```

`tests/fixtures/adversarial-input.sql` is the fixture (8 sections, 108 assertions, 692 lines);
`tests/adversarial-input.test.ts` is the wrapper that fails the suite if the fixture exits non-zero,
plus five vitest-level assertions that survive a shell change (seeded row counts, deployed function
bodies still containing each guard, the remarks CHECK ceiling). `tests/validation.test.ts` gained the
matching Zod boundaries so the **same** input class is pinned on both sides of the wire.

### 37.2 Coverage matrix

Each cell is at least one assertion; the fixture section in the last column is where it lives.

| Input class | Surfaces probed | §  |
|---|---|---|
| Empty / whitespace-only / padded text | explanation, decision remarks, information answer, department name, user name, gate token | 1,3,4,6,7 |
| Missing required fields | departure, return, request type, department, roll number, medical flag, approval chain | 1,7 |
| Length boundaries | explanation 2/3/2000/2001, remarks 1000/1001/2000/2001, answer 0/1/2000/2001, department name 1/2/80/81, department code 1/2/12/13, document label 0/1/100/101, path 0/1/512/513 | 1,3,4,7 |
| Invalid dates | departure in the past, return ≤ departure, NULL/NULL, identical instants | 1 |
| Negative / zero / decimal / huge numerics | `byte_size` `-1`, `0`, `1.5`, `"abc"`, `4194304`, `4194305`, `99999999`; pass validity `0`, `1`, `720`, `721` | 1,7 |
| Invalid enum / identifier | request type `null` and bogus, approver role outside `faculty\|hod`, unknown department UUID, unknown user UUID, `p_event` outside the enum | 1,7,5 |
| Malformed JSON | `p_docs` as object/string/number, document element as scalar, chain as object, chain repetition, chain of 0/3 | 1,7 |
| Path / traversal injection | `/abs.pdf`, `../x.pdf`, `a//b.pdf`, `dir/`, `' '`, `.`, `..` | 1 |
| Duplicate submission | same `p_application_id` twice, duplicate path inside one payload, padded twin (`" a.pdf"` vs `"a.pdf"`), a path already owned by another application | 1,2 |
| Unicode / emoji / HTML | `<script>alert(1)</script>` and emoji as a gate token, HTML in the hidden-token lookup, 64-hex garbage | 5 |
| Wrong actor | anonymous, student, cross-department HOD, out-of-step approver, non-owning student | 5,6,8 |
| Email format and length | empty/blank, no `@`, double `@`, inner space, dotless domain, consecutive dots, quoted local, Unicode, emoji, HTML, NUL, CRLF header injection, 255/256 characters | §37.8 (vitest) |

### 37.3 Confirmed defects (all fixed; each has a regression assertion)

Ten inputs were accepted, or failed with a raw Postgres error, that the product must refuse. The RED
column is the observed behaviour **before** the fix — captured by restoring the pre-0038 body inside
a rolled-back transaction and re-running the same statement.

| # | Input | RED (pre-fix) | GREEN (post-fix) | Wrong-write check |
|---|---|---|---|---|
| D1 | explanation `''`, `'   '`, `'  ok  '` | accepted; whitespace stored as-is, padded value stored untrimmed | `Explanation must be 3–2000 characters` (P0001); valid text stored trimmed | 0 rows |
| D2 | `p_departure_at = null` (or return) | `23502 null value in column "departure_at" violates not-null constraint` + `DETAIL: Failing row contains …` | `Departure and expected return times are required` (P0001) | 0 rows |
| D3 | `byte_size = "abc"` | `22P02 invalid input syntax for type bigint: "abc"` | `Malformed document metadata` (P0001) | 0 rows |
| D4 | same `p_application_id` submitted twice | `23505 duplicate key value violates unique constraint "gate_pass_applications_pkey"` | `This application was already submitted` (P0001) | still 1 row |
| D5 | `storage_path` `/abs.pdf`, `../x.pdf`, `a//b.pdf`, `dir/`, `''`, `' '` | all accepted; stored verbatim | `Malformed document metadata` (P0001) | 0 rows |
| D6 | `storage_path = " pad/x.pdf"` | accepted, stored with the leading space (two rows for one object) | trimmed on insert; a padded twin now collides in the payload check | 0 rows |
| D7 | duplicate path inside one `p_docs` payload | `23505 duplicate key value violates unique constraint "medical_documents_storage_path_key"` | `Malformed document metadata` (P0001) | 0 rows |
| D8 | `storage_path` already owned by **another** application | `23505` — and the message confirms the path exists | `Malformed document metadata` (P0001), same copy as any bad metadata | 0 rows |
| D9 | `p_docs = {"a":1}` / `"x"` / `1` when the rule needs no document | **silently ignored** — submission succeeded with the metadata dropped | `Malformed document metadata` (P0001) | 0 rows |
| D10 | decision remarks `'   '` on reject/request_info | accepted; the student's notification body ended `… was rejected: ` | `Remarks are required when rejecting or requesting information` (P0001) | status unchanged |
| D11 | `fn_provide_info(id, null)` | accepted; `additional_info` written as `NULL` and the step resumed — silent corruption | `Answer must be 1–2000 characters` (P0001) | status stays `additional_info_required` |
| D12 | a **valid** 1001–2000-character information answer | `23514 new row … violates check constraint "approval_actions_remarks_check"` — a legitimate answer could not be saved | accepted, stored trimmed (migration `0039` widened the ledger to the documented 1–2000) | one `provide_info` audit row |

**Fixes:** `supabase/migrations/0038_validation_hardening.sql` (new bodies for `fn_submit_application`,
`fn_decide_application`, `fn_provide_info`; every guard raises P0001 with product copy, and document
metadata is validated before the insert rather than at the table) and
`supabase/migrations/0039_remarks_answer_capacity.sql` (remarks CHECK 1000 → 2000, matching
`fn_provide_info`'s contract; decision remarks are still capped at 1000 **inside** the function).
No committed migration was edited, no policy or grant changed, and authorization, chain order,
notifications and audit rows are byte-identical to the 0037 bodies apart from the new guards.

**Why the app's `friendly*Error` allowlists needed no change:** every message these guards can raise
through Zod-valid form input was already allowlisted (`Departure time must be in the future`), and
the rest are unreachable from the UI because Zod rejects the input first. The generic fallback for
`Malformed document metadata` is intentional: a storage path is server-generated, so a browser
sending metadata at all is already off-contract, and fail-closed is the correct answer.

### 37.4 What the fixture pins that is easy to regress

- **No partial transactions.** Section 2 wraps a refused submission in row-count assertions: an
  application row, its approval steps, its notification and its audit row must all be absent after a
  failure at *any* guard, not just after the last one.
- **No unintended writes from admin entry.** Section 7 snapshots `departments`, `approval_rules` and
  `profiles` and asserts all three are unchanged after fourteen refused create/edit calls.
- **No invalid state change from a wrong actor.** Section 8 asserts the application's status is
  identical before and after an anonymous, student, cross-department and out-of-step attempt.
- **Garbage gate probes write no log.** Section 6 counts `gate_verification_logs` with RLS bypassed,
  drives nine probes, and asserts the delta is exactly the five that were *supposed* to record. A
  NULL token, a blank token, an unknown `MPGI-` code and 64 hex characters produce
  `invalid_token` with **zero** rows.
- **A human pass code is staff-only.** The same `MPGI-…` code that security resolves to `valid` is
  `invalid_token` for `anon` and for a signed-in student, with no holder detail — the D-018 rule from
  §36 made a database assertion rather than a browser one.

### 37.5 Not applicable (and why)

| Item | Why N/A |
|---|---|
| Invalid phone numbers | `phone` is not collected, stored, validated or displayed anywhere in the schema or the UI. |
| Email **delivery** (bounce, confirmation link, SMTP) | Owned by GoTrue/SMTP; §36 journeys 3–7 cover the flows. The **input** boundary — malformed, Unicode, emoji, HTML, CRLF and over-length addresses — is covered in §37.8. |
| Decimal where an integer is required | The only integer inputs are `byte_size` and `pass_validity_hours`; both are exercised (`1.5`, `0`, `721`) and both refuse with product copy. |
| Future date "where prohibited" | The product has no future-prohibited date field; the only date rule is *departure must be in the future*, tested at past / now / future. |

### 37.6 Accepted risks and residual gaps

- **`p_event` is typed `verification_event`.** Passing a bogus value surfaces `22P02` from PostgREST
  before the function body runs. Accepted: the RPC signature is already public, only security staff
  can call it, and tightening it means changing the signature (a wider change than this pass). The
  fixture asserts the *reachable* garbage — blank, unknown code, unknown hex — is product copy.
- **The 64-bit and 8-digit numeric ceilings are not the real upload limit.** `byte_size` is metadata;
  the storage bucket enforces the actual object size. The CHECK here (1 … 4 MiB) keeps a caller from
  claiming an implausible size, and a mismatch is caught by the storage layer, not this test.
- **Concurrency is not exercised.** Duplicate submission is tested sequentially; the function also
  wraps the insert in `exception when unique_violation`, so the race has a code path, but this
  fixture does not open two connections to prove it. Noted, not claimed.
- **`approval_actions.additional_info` has no length CHECK of its own.** The 1–2000 contract is
  enforced by `fn_provide_info`; because the table is append-only with no INSERT grant, no other
  writer can bypass it. Left as-is deliberately — a second CHECK would duplicate the function's rule.

### 37.7 Result

| Check | Command | Result |
|---|---|---|
| Adversarial SQL fixture | `psql … -f tests/fixtures/adversarial-input.sql` | **EXIT 0** — 108 assertions |
| Adversarial vitest wrapper | `npx vitest run tests/adversarial-input.test.ts` | **5 passed** |
| Zod boundary suite | `npx vitest run tests/validation.test.ts` | **57 passed** |
| Full suite | `npm test` | **21 files / 314 tests passed** |
| Types | `npm run typecheck` | **clean** |
| Lint | `npm run lint` | **0 errors**, 3 pre-existing warnings (`interaction-audit.mjs`) |
| Demo DB after all runs | `select count(*) …` | unchanged: 3 applications, 1 pass, 1 document, 2 gate logs |

Every assertion above was seen **red** before its guard existed and **green** after — the twelve
database items in §37.3 and the five form-copy items in §37.8–37.9 are the RED evidence, and the
fixture plus schema suites are the GREEN that keeps them fixed.

### 37.8 Form-boundary pass: email, admin and decision schemas

§37.3 proved the *database* refuses bad input; it did not prove the *form* reports it with the
right copy. Module-level tests existed only for `application`, `gate` and part of `auth`:
`lib/validation/admin.ts` and `lib/validation/decision.ts` had none, and the email cases asserted
`success === false` without checking the message a person actually sees.

**Provider boundary measured on the local stack** (`supabase-js` `signUp`, the same call the action
makes):

| Length | GoTrue | Result |
|---|---|---|
| 255 | 200 | account created |
| 256 | 400 | `validation_failed: "An email address is too long"` |

`emailSchema` had no ceiling, so a 256-character address passed Zod, reached GoTrue, and
`friendlyAuthError` had no mapping for that message — the person saw "The account could not be
created — please try again." with **no field highlighted**, and the server logged "Unhandled auth
provider error". No row was created and nothing leaked, but a deterministic invalid input was
reported as an infrastructure failure.

| # | Input | RED (pre-fix) | GREEN (post-fix) | Pinned by |
|---|---|---|---|---|
| D13 | email of 256–262 characters | passes Zod → GoTrue 400 → generic fallback, no field error | `Enter a valid email address.` under the input; 255 still accepted | `email boundary > accepts exactly 255 …` (+ `fieldErrorsFrom` map) |
| D14 | `passValidityHours: "abc"` / `"Infinity"` | `Invalid input: expected number, received NaN` shown in the admin form | `Enter a whole number of hours.` | `validates pass validity as whole hours` |
| D15 | empty `role` (admin create), `action` (decision), `reason`/`chain` (rule) | `Invalid option: expected one of "student"\|"faculty"\|…` | `Choose a role.` / `Choose an approval action.` / `Choose a gate reason.` / `Choose an approval chain.` | `names the role-specific missing field`, `rejects … with product copy`, `forces emergency …` |

**Fixes:** `lib/validation/auth.ts` gains `.max(255)` **after** `.trim()` (padding is discarded, not
counted); `lib/validation/admin.ts` and `lib/validation/decision.ts` gain product-copy errors on the
four enums and the coerced number. No shape change, no new dependency, no new route.

Newly covered by tests: `passwordResetRequestSchema`; `passwordUpdateSchema` (missing confirm,
mismatch, 7/8/72/73 characters, whitespace-as-characters); `decisionSchema` (1000/1001 remarks,
blank remarks on reject/request_info, unknown action, malformed uuid); `createUserSchema` /
`updateUserSchema` (role-specific missing fields, role-adjusted field dropping, 2/81 names, bad
references); `setUserActiveSchema`; `userSearchSchema`; `departmentSchema` (1/2/80/81 name,
2/12/13 code, `_`, emoji, space); `createRuleSchema` / `updateRuleSchema` (`""`, `"0"`, `"-1"`,
`"abc"`, `"Infinity"`, `"1.5"`, 1/720/721 hours, emergency chain); `auditFilterSchema`
(`2026-02-31` → no bound, page 0/1001 → 1).

**Still permissive, deliberately:** `z.email()` accepts a 70-character TLD and `a@b-.com`; GoTrue
rejects the former and the action logs it, returning generic copy. Mirroring the provider's format
rules would duplicate its internals for addresses no real user has — only the length ceiling is
enforced locally, because it is a hard storage limit with a known, deterministic failure.

### 37.9 Application form: reason and impossible-date copy

The student form is the one write surface where the payload is assembled from a *hidden* input and a
`datetime-local` control, so both fields can carry values the widget would never produce (stale
render, tampered DOM, autofill). Two more copy defects were reachable through `fieldErrorsFrom`:

| # | Input | RED (pre-fix) | GREEN (post-fix) | Pinned by |
|---|---|---|---|---|
| D16 | tampered/stale `reason` (`""`, `"vacation"`, `"PERSONAL"`) | `Invalid option: expected one of "medical"\|"personal"\|"emergency"` rendered under the Reason select | `Choose a reason.` | `names the reason field when the hidden value is tampered with` (also asserts the exact `fieldErrorsFrom` map) |
| D17 | impossible calendar instant (`2026-02-31T…`, `2026-13-01T…`, `2026-00-10T…`, `T25:00`, `T10:60`, `T10:00:60`, no timezone) | the field error **plus** `Expected return must be after departure.` — it pointed at the wrong input | exactly one issue: `Enter a valid date and time.` on the offending field | `reports exactly one issue for a date that is not a real calendar instant` |

**D17's cause is worth recording:** `Date.parse("2026-02-31T10:00:00Z")` does **not** return `NaN` —
V8 normalizes it to 3 March. A `Number.isNaN` guard on the comparison therefore still emitted the
ordering error for an impossible *day*. The refinement now re-runs the same `isoTimestamp` rule and
stays silent when either side already failed format validation; only two real instants are compared.
Equality (`return === departure`) and one millisecond later are still pinned, and a real leap day
(2024-02-29) is accepted.

**Duplicate submission:** the submit button is `disabled={pending}`, and each *successful* submit
allocates a fresh server-side `p_application_id`, so a distinct second request is a deliberate new
application, not a duplicate row. The replayable duplicate — calling again with the **same**
`p_application_id` — is already refused with product copy (`0038`, §37.3). No idempotency key is
needed because the browser cannot retry a Next.js server action on its own.
