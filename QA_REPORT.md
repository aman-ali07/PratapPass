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
3. **Four Route Handlers** for binary/JSON boundaries (documents, QR image, gate verify, gate record),
4. **Postgres** as the actual application core — authorization, workflow state machine, rule resolution, pass issuance, audit, and analytics all live in SQL (`SECURITY DEFINER` functions + RLS).

```
Browser
  │
  ├─ Next.js middleware  ── session refresh (Supabase cookies) + coarse role gate
  │
  ├─ App Router (RSC)
  │     ├─ pages (22)                  read via Supabase server client (RLS-scoped)
  │     ├─ server actions (18)         write via Zod → RPC / Auth admin
  │     └─ route handlers (4)          /api/documents/[id], /api/passes/[id]/qr,
  │                                    /api/gate/verify, /api/gate/record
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

### 3.2 Route handlers (4)

| Route | Method | Auth | Responsibility |
|---|---|---|---|
| `/api/documents/[id]` | GET | Session + ownership/department scope | Audit row **before** minting a 60 s signed URL; 307 redirect to Storage |
| `/api/passes/[id]/qr` | GET | Session + student ownership | Render PNG QR of the `/verify?t=…` URL; `no-store` |
| `/api/gate/verify` | POST | **Anonymous** (token only) | Classify a pass via `fn_gate_verify`; rejects pass-code enumeration for anon |
| `/api/gate/record` | POST | Session, `security`/`admin` only | Record exit/return via `fn_gate_record` |

These four are the only true HTTP API. Everything else is RSC + Server Actions.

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
| Vercel deploy | **Configured, never executed** | No `vercel.json`; defaults assumed; KI-002 |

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
| Hosting config | none (`vercel.json` absent) |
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

| Method | Path | Auth | Request | Response | Notes |
|---|---|---|---|---|---|
| GET | `/api/documents/[id]` | Session, scoped | — | `307` → signed URL (60 s) | Audit row written before mint; 404 for out-of-scope |
| GET | `/api/passes/[id]/qr` | Session, student owner | — | `image/png` | `Cache-Control: no-store` |
| POST | `/api/gate/verify` | Anonymous (token) | `{ token: string }` | `{ result, pass?, holder? }` | No-store; pass code refused for anon |
| POST | `/api/gate/record` | Session, security/admin | `{ token, event }` | `{ recorded, result }` | Writes `gate_verification_logs` |

### 19.2 Server Actions (RPC-style, not HTTP)

Listed in §3.1. They are the de facto write API. Contract details live in `API.md`.

### 19.3 Postgres functions as internal API (35)

Grouped in §4.2. All state transitions are functions; none are callable by `anon` except `fn_gate_verify` and `check_roll_number_available` (both intentional).

**API finding:** there is **no versioning and no OpenAPI spec**. For a single-client app this is acceptable; it becomes a problem if a mobile client or security-hardware integration is added.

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
| No request timeout on Supabase/PostgREST calls | Medium | Adding `AbortSignal` requires a shared fetch wrapper; out of scope for this diff. Resend already has one. |
| Storage delete precedes row delete: if the DB purge fails after Storage succeeds, the row points at a missing file until the next run | Low | Ordering is deliberate (the alternative leaks files); Supabase `remove` on an already-absent path is a no-op, so the retry converges. |
| `GET` and `POST` are both exported on the cron routes | Low | Both require the same secret; Vercel uses `GET`. Kept so an operator can trigger manually. |
| Cron claim uses `attempts` as the CAS token, not a lease with expiry | Low | A worker that crashes after claiming leaves the row `pending` with `attempts+1`; the next run retries it. Documents cannot be lost, only retried. |
| No per-account limit on `/api/gate/verify` beyond IP | Low | Staff are authenticated and rate-limited; anonymous callers only hold a 256-bit token. |
| Authenticated mutations (application submit, info response, decisions) are **not** rate-limited | Low | They require a live session and a role, every field is Zod-validated, and DB constraints/`FOR UPDATE` prevent duplicate effects. A malicious account can still generate churn (audit rows, notifications); cover with per-user buckets if that ever appears in logs. |
| `vercel.json` schedules the outbox at `*/5 * * * *` | Low | Vercel's Hobby plan limits cron jobs to once per day, so this schedule needs a plan that allows it; otherwise email drains late but nothing is lost (rows stay `pending`). The schedule itself is untested until deploy. |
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
