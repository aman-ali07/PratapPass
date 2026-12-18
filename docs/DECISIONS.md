# DECISIONS — PratapPass (ADR log)

Format: decision · date · context · decision · alternatives considered · consequences.
Statuses: **Active** / Superseded / Reversed. Append new entries; never delete history entries.

---

### D-001 — MPGI branding with modern shadcn/ui execution · **Active** · 2026-10-23
**Context** Product brief initially loosely referenced a college site; user specified MPGI
(mpgi.edu.in) *"but with modern UI/UX components and elements"*.
**Decision** Brand as Maharana Pratap Group of Institutions; palette extracted from the live site
(deep blue #0F4C97/#003366, gold #FFC107, plus semantic green/red) rebuilt as Tailwind/shadcn
tokens with clean typographic execution rather than replicating the WordPress-era layout.
**Alternatives** (a) neutral generic institutional design — rejected, user-requested similarity;
(b) Pratap University Jaipur palette — superseded by this user instruction.
**Consequences** `DESIGN_SYSTEM.md` is the binding palette; landing page mirrors university-site
information structure (notices/stats) in modern components.

### D-002 — Student registration via roll number; staff admin-provisioned · **Active** · 2026-10-23
**Context** User answered the signup-policy question: *"registration using roll number, later i
will provide you with the other detail."*
**Decision** Students self-register with roll number + email + password; department derived via a
roll-prefix map once provided (temporarily "Unassigned"); all staff roles are provisioned by
admins only — no staff self-registration path exists.
**Alternatives** fully admin-provisioned accounts for everyone (stricter, more friction),
open email-domain signup (weaker identity binding).
**Consequences** schema holds `profiles.roll_number` (unique, partial index); `KNOWN_ISSUES.md`
KI-001 tracks the pending format/map; extension fields must degrade gracefully until provided.

### D-003 — Supabase as single data plane (DB + Auth + Storage) · **Active** · 2026-10-23
Supabase satisfies project needs and brief's explicit stack clause with best RLS/flexible
migration workflow. Alternatives (standalone Postgres + separate identity/storage services) add
operational burden without benefit at this scale. Cloud project credentials pending (KI-002);
local Supabase CLI is the interim dev fallback.

### D-004 — Server Actions for mutations; route handlers only for special cases · **Active** · 2026-10-23
Forms/dashboards use Next.js Server Actions (typed, Zod-validated). Route handlers exist for QR
image serving, programmatic gate endpoints, and signed-URL redirect. Alternative of an
all-route-handler API adds indirection without benefit for form-driven flows. Contract lives in
`API.md`.

### D-005 — QR encodes the verification URL; no in-app camera scanner in MVP · **Active** · 2026-10-23
**Decision** Approved pass QR encodes `{SITE}/verify?token=…`; any phone camera resolves it;
security staff need no native app/scanner library. The raw token is stored hashed (SHA-256) on
`gate_passes` and never persisted in plaintext.
**Alternatives** (a) in-app scanner (zxing/html5-qrcode) — deferred (needs camera permissions UX;
URL-flow covers phones); (b) separate `pass_tokens` table — folded into `gate_passes` columns
(hashed token + expiry + revocation) to avoid an extra joining table for one 1:1 relation
(`DATABASE.md` §2).

### D-006 — Approval history & audit logs are append-only · **Active** · 2026-10-23
`approval_actions`, `gate_verification_logs`, `audit_logs` get **no UPDATE/DELETE policies at all**
(admins included). Inserts occur only via SECURITY DEFINER functions/triggers; app code never has
direct INSERT. Consequence: corrections require new compensating rows, never edits.

### D-007 — Emergency applications expedite directly to HOD · **Active** · 2026-10-23
Brief-driven default: `approval_rules` for `reason='emergency'` provision only a single `hod`
approval step (no faculty stage). Admin UI (T-12) remains able to re-tune chains per
department/reason thereafter.

### D-008 — `approval_rules` configuration table added beyond the brief's 10 tables · **Active** · 2026-10-23
The brief enumerated 10 tables but grants freedom to "create appropriate relational tables."
A distinct `approval_rules` table (`department/reason → chain, requires_medical_document,
pass_validity_hours`) keeps admin-configurable behavior relational rather than semi-structured
column hacks inside `departments`.

### D-009 — Roles read from `profiles` in RLS policies · **Active** · 2026-10-23
Instead of syncing a custom JWT claim on role change, RLS policies join `profiles` for role and
department checks (session only contributes `auth.uid()`). Trade-off: every policy needs the join;
gains: zero stale-claim privilege windows after role changes, simpler admin operations. Revisit
only if query-plan cost is demonstrated on fixture sizes (record in a new entry).

### D-010 — Documentation scope at setup time · **Active** · 2026-10-23
Created `AGENTS.md`, `README.md`, `PRD.md`, `ARCHITECTURE.md`, `TASKS.md`, `TECH_STACK.md`,
`DESIGN_SYSTEM.md`, `DATABASE.md`, `API.md`, `SECURITY.md`, `.env.example`, `docs/DECISIONS.md`,
`KNOWN_ISSUES.md`, `.gitignore`.
**Deliberately not created**: `TESTING.md`, `DEPLOYMENT.md`, `CHANGELOG.md` — no code/tests exist;
their doc files would restate TASKS/TECH_STACK without any factual content. They are created at
T-15/first release (TASKS §deferred), preventing invented-history documentation.

### D-011 — Documentation marked "planned", never "implemented" · **Active** · 2026-10-23
Repository was empty at setup. Every doc asserted the **documentation-foundation** status banner;
all features described as planned; "Completed work: none" stated the truth in `TASKS.md` *at that
date*. No historical claims or fabricated changelog dates are permitted — banners must be updated
as milestones complete (T-01/T-02a now), never allowed to drift stale in either direction.

### D-012 — MPGI theme tokens finalized from the live site kit · **Active** · 2026-10-23
**Context** Brief demanded "college website similarity" (MPGI); the site autopsy identified the
definitive sources: `.elementor/css/post-*.css` kit definitions (`--e-global-color-primary: #003366`,
`--e-global-color-accent: #F7AF2F`, `--e-global-color-text: #222222`,
`--e-global-color-secondary: #54595F`, custom `#FCFCFC`), Poppins (300–900) as the primary-loaded
Google font, `45deg #ffcc00→#ff9800→#ffd54f` gold signature, and `border-radius: 0` shape language.
**Decision** PratapPass tokens = those kit values compiled into `app/globals.css` (light theme);
dark mode derived by navy-inversion; **Poppins becomes the sole typeface** (Rubik dropped);
modernization keeps a small radius `0.375rem` and shadcn **v4/base-nova** (via `@base-ui/react`,
`render` prop instead of `asChild`); gold gradient reserved for CTA/hero only.
**Alternatives** display serif for hero headings (KI-006 candidate) — closed: contradicts the
institution's real typography. Full kit-fidelity squared corners at radius 0 — rejected for
modern-component ergonomics (e.g. focus-ring legibility).
**Consequences** Closes KI-006; `DESIGN_SYSTEM.md` §1 is the binding palette. Site autopsy
(WP 6.8/LiteSpeed/Elementor) exists purely as reference — PratapPass remains Next.js + Supabase.

### D-013 — Local-first dual-target database (CLI stack now, cloud keys later) · **Active** · 2026-10-23
**Context** Development began before the Supabase cloud project exists; the user supplies
credentials only at the end ("at last I will put the supabase credentials" — tracked as KI-002).
**Decision** `supabase/migrations/*` is the single source of truth. Dev runs against the local CLI
stack (`./node_modules/.bin/supabase`, pinned devDependency 2.121.0); `.env.local` is generated
from `supabase status -o env` for local. At go-live the SAME migrations are pushed to the cloud
project (`supabase db push`) and `.env.local` is swapped to the cloud keys — no code changes
expected (all clients are env-driven).
**Alternatives** Blocking all progress until keys arrive — rejected; maintaining a divergent dev
schema — rejected at this scale (the migration set is shared, so drift is impossible by
construction).
**Consequences** Local conveniences differ from cloud defaults: demo local keys, email
confirmations off — the register flow already handles the cloud's no-session
`needs-email-confirmation` path. Local `[analytics]` is disabled on this host (vector sidecar
cannot read the Docker logging driver; KI-010) — no feature impact.

### D-014 — Profile self-edit scope = row policy + column GRANTs · **Active** · 2026-10-23
**Context** The 4-agent post-T-02 audit found the 0001 self-update policy allowed rewriting
`role`/`department_id` — a one-call admin escalation. PostgreSQL has **no column lists in
`CREATE POLICY`**, and Supabase default privileges grant EXECUTE explicitly to
anon/authenticated/service_role (a PUBLIC-only REVOKE is a no-op) — both traps shape the fix.
**Decision** Scope comes from two layers: table-level RLS policy pins the row (`id = auth.uid()`)
and column-level GRANTs pin the write surface (UPDATE on `full_name`/`phone` only; anon keeps
nothing). Helper execution: `get_user_role`/`is_admin` revoked from anon (by name, not just
PUBLIC). Roll uniqueness is case-insensitive via expression index `lower(roll_number)`.
**Consequences** Admin provisioning paths keep full write via service_role/definer functions.
Future column-scoped edits must follow the same policy+grant pattern (documented in
`DATABASE.md` §2).

### D-015 — QR token = deterministic HMAC; issuance via trigger · **Active** · 2026-10-23
**Context** Closes KI-012 before T-04's `fn_issue_pass` bakes the token format in: a random raw
token could never be re-rendered for a second QR fetch/print, and a token *table* contradicts
the single-plane design. Gate log rows must reference a pass (unknown probes cannot be logged).
**Decision** `raw = HMAC-SHA256(qr_token_secret, gate_passes.id)` (hex); only `SHA-256(raw)` is
stored. Determinism lets the T-10 QR route re-derive the raw token from the pass id — no token
storage, no plaintext, revocation still rebinds via `revoked_at`. Secret lives in
`private.app_secrets` (non-API schema, all client roles revoked) — single DB-side source of truth
read by `fn_issue_pass`; the QR route re-derives the raw token through `fn_pass_qr_token` (0010,
D-017) — the originally planned service-role-client read proved impossible because `private` is
not PostgREST-exposed. Pass issuance is
a 0006 trigger on the application's transition to `approved` (the decide function only decides).
**Consequences** Rotation invalidates previously issued QRs but pass codes (`MPGI-*`) stay valid —
guards can fall back to code entry. Go-live must provision the production secret (KI-002);
issuance fails loudly (never silently) without it. Edge semantics (late returns accepted, unknown
probes unlogged) are specified in `DATABASE.md` §6 addendum.

### D-016 — Medical-document upload: server-mediated, cap 4 MB · **Active** · 2026-10-23
**Context** Resolves KI-011 before building T-06: a 10 MB document cannot traverse a Server
Action (Next's own 1 MB default limit / Vercel's hard ~4.5 MB function-body ceiling, which has no
override — confirmed against current Vercel docs). Direct-to-storage alternatives (presigned
`createSignedUploadUrl` or a streaming route handler) were weighed against keeping the validated
server action as the single boundary. The owner explicitly chose: keep the server-mediated
transport faithful to `SECURITY.md`/`DATABASE.md §4`, and lower the product cap to 4 MB.
**Decision** The browser submits fields + file in one server-action call and never receives a
bucket write credential. The action: Zods the fields and the file claim; **sniffs magic bytes and
rejects on any declared/sniffed mismatch** (renamed-binary defense); generates the application
UUID server-side and uploads directly to the FINAL `{application_id}/{uuid}.{ext}` path via the
service-role client (0008 lets `fn_submit_application` accept that id — no staging prefix, no
post-commit move); calls `fn_submit_application` under the real session; on function failure it
removes the uploaded object (no orphans). The 4 MiB cap is enforced at three layers: Zod
(`lib/validation/application.ts`), the bucket `file_size_limit` (0007), and the DB CHECK (0008);
`next.config.ts` raises Next's action-body limit to 4.5 MB so a legal payload always clears.
**Consequences** The product accepts a smaller document ceiling as the explicit trade-off for a
uniform validated boundary. Times arrive as UTC ISO converted in the browser (naive strings would
be parsed in the server's timezone — client component mirrors `datetime-local` → hidden ISO
input). The UI shows the file input for reason=medical only; rule-driven requirements for other
reasons surface the DB function's message at submit (KI-013).

### D-017 — Raw QR token via a guarded SECURITY DEFINER function, not a PostgREST-exposed secret · **Active** · 2026-10-24
**Context** D-015 specified deterministic raw tokens and a QR route that re-derives them. At T-10 it
became concrete that `supabase/config.toml` exposes only `public`/`graphql_public` — `private.app_secrets`
is deliberately outside the API surface. The Node route therefore *cannot* read the secret, and
exposing the schema to PostgREST would widen the secret's reachability for every API role.
**Decision** Migration `0010` adds `fn_pass_qr_token(p_pass_id)` (SECURITY DEFINER,
authenticated-only grant): re-derives `raw = hmac(data=secret, key=pass_id)` with the SAME
pgcrypto argument order as `fn_issue_pass`, returns it ONLY to the pass's owning student or an
admin, and verifies `SHA-256(raw) = token_hash` — failing loudly on secret rotation. The route
calls it under the caller's session, so the function's owner/admin guards run as a second layer
beneath the route's explicit scope re-check (route = boundary, DB = authority).
**Consequences** The secret never leaves the database; the raw credential is minted only inside
the DB, per request. Rotation invalidates outstanding QRs loudly (D-015 consequence stays valid).
The QR route serves SVG by default and PNG via `?format=png` (raster for downloads/decoding) with
`Cache-Control: no-store`; T-10's evidence machine-decodes the PNG (pngjs + jsqr) back to the
exact `/verify?token=…` URL and cross-checks the fn output against an independent Node HMAC
recomputation. `private` remains unexposed; any future secret consumer follows this pattern.

### D-018 — Public verify is read-only and token-only for anonymous callers · **Active** · 2026-10-24
**Context** T-11 makes `/verify` public because the QR is scanned at the gate, often by a guard's
phone with no session. But `gate_verification_logs.gate_user_id` is NOT NULL, so the previous
SECURITY.md wording "every attempt writes `gate_verification_logs`" was unachievable for anonymous
scans. Separately, `MPGI-*` pass codes carry only 24 bits of entropy — a public endpoint that
resolved codes would be trivially enumerable.
**Decision** Migration `0011` adds `fn_gate_verify(p_token_or_code)` (SECURITY DEFINER, stable,
EXECUTE to anon+authenticated): a READ-ONLY classifier that never writes logs. Anonymous callers may
present only the 256-bit raw token; the `MPGI-*` code path is gated to security/admin, with an
explicit NULL-role guard so an anonymous caller cannot slip through a `NOT IN` that evaluates to
NULL. `fn_gate_record` remains the sole writer (security/admin) and appends one row per
authenticated recording attempt; unknown probes are refused without a row because a log requires a
pass reference. The public surface returns holder, pass code, department, validity window and exit
state — never reason, explanation, document links or health text.
**Consequences** "Every attempt" in SECURITY.md now means every authenticated *recording* attempt;
anonymous scans are intentionally unlogged because there is no identity to bind. Anonymous probing
is mitigated by the 256-bit token and rate limiting (KI-009), not by audit rows. The token travels
in the URL by design (D-015), so edge/access-log retention must be limited at go-live; the page
itself sends `no-store`, `no-referrer` and `noindex`.

### D-019 — Admin console mutations are audited SECURITY DEFINER functions · **Active** · 2026-10-24
**Context** T-12 adds the first administrative writes. `departments` has SELECT-only RLS and no
client write policy; `profiles.role` and `approval_rules` are deliberately not client-writable. The
console must not become a second authorization surface, and every administrative change must be
attributable.
**Decision** Every admin mutation is a `public` SECURITY DEFINER function with an
`is_admin() is not true` guard (fail-closed when a caller has no profile row), `search_path = public`,
and EXECUTE revoked from `anon`/`public` (authenticated keeps Supabase's explicit grant). The UI's
`requireAdmin()` gate is convenience only. Functions re-validate the same field contracts as the Zod
boundary and append `admin.*` rows to `audit_logs` — ids/enums/name/code only, never email or
secrets. Department deletion is strict: profiles, applications, approval steps and rules are
pre-counted and the delete is refused while any exist; no cascade is ever added. T-12b's final-admin
guard serializes on `pg_advisory_xact_lock` because a bare admin count can race.
**Consequences** T-12b/T-12c follow the same shape. Removing a department requires reassignment, not
data destruction. Audit rows are append-only by the 0006 guards, so the trail cannot be edited by
the admin who created it.

### D-020 — Generated staff credentials, no user deletion · **Active** · 2026-10-24
**Context** Email delivery is deferred (KI-003) and there is no self-service password reset. Deleting
an auth user cascades `gate_pass_applications` (and its steps/documents/passes) and nulls
`approval_actions.actor_id` / `audit_logs.actor_id`, destroying history.
**Decision** T-12b provisions staff/student accounts with a server-generated 16-character password
shown once in the action result; it is never stored, logged, or written to audit metadata. Admins
get a reset-password action for recovery. No user deletion is exposed in T-12. Deactivation
(`profiles.is_active` + auth ban) is deferred as the history-preserving replacement.
**Consequences** Credentials are shared out-of-band by the admin; a lost password is recovered by an
admin reset rather than email. Departing staff keep their history until the deactivation task lands
(KI-015).
**Correction (2026-12-03 DB audit).** The context sentence above — "deleting an auth user cascades
`gate_pass_applications` … and nulls `approval_actions.actor_id` / `audit_logs.actor_id`" — is no
longer true and has not been true since `0014`. History is now protected twice: the append-only
triggers in `0006` reject any UPDATE/DELETE the cascade would attempt, and `0014`
(`ON DELETE RESTRICT` on `audit_logs.actor_id`) refuses the delete outright. The practical result
is the opposite of the original worry: **an account with history cannot be deleted at all.** The
decision stands (no deletion is exposed), but the reason is stronger than stated, and the admin
"rollback" delete path therefore only works for accounts with no history (KI-021).

### D-021 — Audit-actor FK `RESTRICT`; password resets do not revoke sessions · **Active** · 2026-10-24
**Context** T-12b's provisioning rollback deletes a just-created auth user when profile finalization
fails. Deleting the profile fires the `ON DELETE SET NULL` RI action on `audit_logs.actor_id`; the
0006 append-only guard is a **statement-level** trigger, so it rejected that UPDATE even when no
audit row referenced the user — every profile delete aborted, including the rollback. Separately,
GoTrue's admin password update changes the credential but does not revoke existing refresh tokens.
**Decision** `0014` changes the FK to `ON DELETE RESTRICT`. A profile with audit history can never
be deleted (the delete fails loudly at the FK); a fresh account with no history can be rolled back.
The admin UI still exposes no deletion (D-020). Password reset updates the credential and appends
`admin.user_password_reset`, but existing sessions remain valid; this is recorded as KI-016 rather
than silently assumed to be a session revocation.
**Consequences** Provisioning rollback is safe and the invariant is explicit in the schema.
Departing-user deactivation still needs KI-015. A stolen session survives a password reset until
its token expires, so a reset is credential recovery — not incident response — until KI-016 lands.

### D-022 — Approval-rule semantics: immutable key, undeletable globals, presets · **Active** · 2026-10-24
**Context** T-12c exposes `approval_rules` (D-008) to admins. The table keys rules by
`(department_id NULLS NOT DISTINCT, reason)` and pins `emergency ⇒ ["hod"]` with a CHECK. Two
questions had no prior answer: what happens when an admin "moves" a rule, and what stops the rule
set from ending up with no fallback.
**Decision** (1) The `(department_id, reason)` key is **immutable after creation**:
`fn_admin_update_rule` takes no reason/department argument and validates the **stored** reason, so a
client cannot move a rule between scopes — moving means create the new scope and delete the old
override. (2) Global defaults (`department_id IS NULL`) are editable but **never deletable**;
deleting a department override reverts that department to the global rule. This guarantees every
`fn_submit_application` / `fn_issue_pass` call resolves a rule. (3) The chain is 1–2 **distinct**
roles from `{faculty,hod}` with order preserved (steps are created in array order), and the UI offers
exactly four presets: `Faculty → HOD`, `Faculty only`, `HOD only`, `HOD → Faculty`. Emergency is
fixed to `["hod"]` in both the table CHECK and the function. (4) No advisory lock: the unique
constraint plus `SELECT … FOR UPDATE` on update/delete cover the concurrent cases; unlike the
final-admin guard (0013) there is no cross-row invariant to serialize.
**Consequences** Rule edits are safe to reason about: they only shape **future** submissions, because
`fn_submit_application` materializes `approval_steps` at submit time and in-flight applications keep
theirs. The `0015` migration also backfills the missing global `other` default (the T-05 seed had
only medical/personal/emergency), fixing a real submit failure. Known gap: the student apply form is
still reason-driven rather than rule-driven, so a non-default `requires_medical_document` surfaces
only as the database's submit-time message (KI-013).

### D-023 — Analytics/audit are read-only admin reads, and reads are not audited · **Active** · 2026-10-24
**Context** T-13 needs institution-wide counts and an audit viewer. PostgREST cannot express
`GROUP BY`, `audit_logs` is admin-only under RLS, and the log is append-only. Two questions had no
prior answer: should these reads themselves be logged, and what exactly do the metrics mean?
**Decision** (1) Four `SECURITY DEFINER` functions are the read path: `fn_admin_analytics`,
`fn_admin_analytics_breakdown`, `fn_admin_list_audit`, `fn_admin_audit_actors` — same
`is_admin() is not true` guard, `search_path = public`, anon/public EXECUTE revoked as 0012–0015.
(2) They are **read-only and write no audit rows**: the log records mutations and document access,
a dashboard/audit view is not an event, and auditing reads would make "who read the log" recursive
and let an admin inflate the append-only log. (3) Metric definitions are fixed in SQL: pending =
`submitted + under_review + additional_info_required`; approved includes `completed`; approval rate
= approved ÷ (approved + rejected), NULL until a decision exists (never a misleading 0%);
processing = `decided_at − submitted_at` (wall clock, so an information-request pause counts);
overdue = still pending AND `expected_return_at < now()`. (4) Audit filtering: `p_action` is a
**literal prefix** (`left(action, char_length(p_action)) = p_action`; `%`/`_` are not wildcards),
the date range is inclusive and the UI converts IST calendar days to UTC instants, ordering is
`(created_at, id)` descending, and `p_limit` clamps to 1–200.
**Consequences** `/admin/analytics` reconciles exactly to plain SQL over `gate_pass_applications`,
and the page states its definitions so a reader can reproduce them. The audit viewer cannot rewrite
history, and reading it leaves no trace by design — acceptable because admin access is already
all-read under RLS; if read-access auditing is ever required it needs a separate, tamper-evident
store rather than `audit_logs`. Known limits: analytics is all-time (no date-range filter yet), and
overdue rows are informational because there is no admin application-detail route.

### D-024 — Tests exercise the real Postgres authority; Vitest without component-test tooling · **Active** · 2026-10-24
**Context** T-15 needs a repeatable authorization matrix, workflow transitions, upload validation,
and QR/verify coverage. Until now, evidence came from ad-hoc `scripts/dev/*-smoke.mjs` runs against
accumulated fixtures. Mocking the Supabase client would test the mock, not RLS or the
`SECURITY DEFINER` functions that are the actual authorization authority; adding Testing Library
would only pay off with component tests, which the acceptance criteria do not require.
**Decision** (1) Use **Vitest 4.1.12** (`node` environment, files run sequentially) and drive the
local Supabase Postgres through `psql`. (2) Simulate PostgREST sessions with
`set local role authenticated|anon` + `request.jwt.claims`; the matrix covers five roles × every RLS
table plus anonymous. (3) Every write fixture runs in one transaction and ends in `ROLLBACK`; tests
assert scope predicates and fixed seed ids rather than absolute row counts, so accumulated demo data
cannot make them flaky. (4) Denial probes call the real function and assert the exact Postgres
error (`P0001` messages or `permission denied`), so an authorization regression turns the suite red.
(5) Testing Library is **not** installed; UI/visual behavior stays with the real-session browser
smoke scripts under `scripts/dev/`. (6) `SUPABASE_DB_URL` can point the suite at another seeded
database; the default is the local CLI port.
**Consequences** `npm run test` proves the same RLS/definer behavior production relies on, and
`./scripts/test.sh` is the CI-equivalent local gate (typecheck + lint + tests). The suite requires a
running, seeded Postgres and `psql`, so it is not a pure unit-test job. Component-level tests remain
absent by design; the browser smoke scripts are the evidence there, and they are not part of
`npm run test`.

### D-025 — 44px is a coarse-pointer floor in CSS, not a global control height · **Active** · 2026-12-04
**Context** A breakpoint sweep (320→1920, touch emulated below 431px) measured every rendered
control. At 320/375/430 nothing was under 44px, because `app/globals.css` already carries a
committed `@media (pointer: coarse)` rule that sets `min-height: 2.75rem` on buttons, inputs,
select triggers and textareas. At 768+ (fine pointer) buttons render 28–36px and inputs 32px.
That is shadcn's intended desktop density and clears WCAG 2.2 AA 2.5.8 (24×24 CSS px), so it is
not a violation. The one gap was `[data-slot="select-item"]`: dropdown options stayed ~30px even
on touch. `DESIGN_SYSTEM.md` §4 restricts `components/ui` to the shadcn CLI.
**Decision** Keep the floor in `globals.css` rather than hand-editing the primitives, and add
`[data-slot="select-item"]` to the existing coarse-pointer rule. Height expresses target size at
the input-modality level; the primitive size scale keeps expressing density on desktop. Printing
every control at 44px on desktop was rejected: it grows form and table rows 8–16px for no
accessibility gain at a fine pointer.
**Consequences** Touch targets meet the documented 44px minimum wherever the pointer is coarse,
including dropdown options, and desktop keeps its tighter rhythm. The floor is inert in
emulation that reports a fine pointer at tablet widths, so the rule must be verified with real
touch emulation enabled or on a device. Any future control slot needs adding to that block
explicitly — the rule is a slot allowlist, not a wildcard.

### D-026 — Free pilot host: Netlify Free; email via one verified sender · **Active** · 2026-12-04
**Context** Go-live needs a host the college can run at zero cost, and email without a domain the
college does not own. Vercel Hobby was the runbook default, but its terms limit Hobby to
"personal or non-commercial use" (§4), let Vercel train AI/ML models on Hobby content (§3), and
allow removal at Vercel's discretion — a poor fit for an institutional admissions/gate-pass system.
**Decision** Recommend **Netlify Free** for the pilot (300-credit monthly cap; ~20 production
deploys; Next.js adapter v5 supports this repo's 15.5.28; states it does not train on customer
code) with the outbox driven by a Netlify scheduled function or an external 5-minute scheduler.
Keep Vercel for demos only. For mail, keep Resend as the default (3,000/month, 100/day, verified
domain required) and document a no-domain fallback: Brevo free with one verified sender mailbox,
replacing the single module behind `lib/email/resend.ts`. In-app notifications remain the source of
truth, so email may be left unconfigured without breaking the workflow.
**Alternatives** (a) Vercel Hobby — rejected on licence/retention risk; (b) Cloudflare Workers
Free — rejected on 10 ms CPU per invocation against Next.js SSR; (c) college server — best on
paper, but depends on IT capacity and is not a click-through deploy; (d) buying a domain — not
needed while a Brevo-verified sender works.
**Consequences** No application code changes for the host switch, but `vercel.json` is inert on
Netlify and the cron needs its own wiring; deploy frequency must be budgeted, not incidental.
Email sent from a free-mail address via Brevo will often be flagged as spam, so the pilot treats
in-app notifications as primary and the college-domain subdomain as the upgrade path. Re-read the
chosen host's terms at launch: allowances and clauses change, and the Netlify commercial-use
clause was not confirmed from primary terms text.


### D-027 — PratapPass is light-only; the OS dark preference is ignored · **Active** · 2026-12-04
**Context** The accessibility pass (§29) found the dark token set was correct but unreachable — no
user action could select it. Following the OS `prefers-color-scheme` was implemented and verified
(38 page/scheme checks, 0 axe nodes, tokens *and* `dark:` utilities tracked the media query), then
reviewed with the product owner, who chose the light identity for the institution.
**Decision** The app renders the light scheme regardless of the device setting. The reversed
`@media (prefers-color-scheme: dark)` block was removed; `@custom-variant dark` is again
`.dark`-class-only, so the dark token list stays in `app/globals.css` for a future explicit toggle but
nothing applies it. A user's OS choice is deliberately not honoured.
**Alternatives** (a) follow the OS — rejected by the owner as a brand presentation decision, not an
accessibility requirement (1.4.3/1.4.6 are satisfied in the light scheme; dark is not a WCAG
obligation); (b) a manual light/dark switch — extra surface (persistence, per-page testing) for a
palette the institution does not want to ship.
**Consequences** No route can go dark unless `.dark` is set programmatically, so the dark
invalid-border fix (§29.9, 2.50:1 → 6.23:1) is dormant but correct if that changes. Any future
"follow the system" request is a product decision to re-open here, not a bug fix.

### D-028 — Residency is enforced continuously, and a correction retracts unused state · **Active** · 2026-12-05
**Context** T-25 enforced the day-scholar/teaching-staff rule at submission only. An admin
correcting a student to `hosteller` left already-approved applications and issued passes usable
(KI-030). The status vocabulary has no `cancelled` value, and `ALTER TYPE … ADD VALUE` cannot be
used in the same migration that writes it.
**Decision** (1) One pure classifier, `private.eligibility_of(role, residency)`, is shared by
submission, issuance and the gate through `private.applicant_eligibility(uid)`; user-facing copy is
unchanged. (2) `fn_issue_pass` refuses an ineligible applicant, so a final approval rolls back
rather than minting a dead pass. (3) `fn_gate_record` refuses an `exit` for an ineligible holder,
revokes the pass on the spot, logs `revoked` and audits it; a `return` is never refused on
eligibility. (4) An `AFTER UPDATE OF role, residency` trigger retracts state only on an
eligible → ineligible transition: in-flight applications become `rejected` (unreached steps
`cancelled`, no actor), and live passes **without a valid exit** are revoked; a pass already used
for an exit stays live so the student can come back. (5) The retraction writes
`application_closed`/`pass_revoked` notifications (CHECK extended) and `application.cancelled`/
`pass.revoked` audit rows attributed to the acting admin.
**Consequences** A correction takes effect immediately instead of waiting for the next gate scan.
Reusing `rejected` avoids a same-migration enum write; the audit reason distinguishes it from an
approver rejection. Passes used for an exit are deliberately left live — revoking them would block
the return. The declared residency is still not verified against an institutional roster; that
input gap remains KI-030.

### D-029 — Installability without a service worker · **Active** · 2026-12-09
**Context** The product owner asked for PratapPass to be added to a phone home screen. The usual
recipe for that is a manifest plus a service worker; here the second half is actively harmful. A
service worker's cache is the normal way an "installed" app feels fast, and it would also keep
`/verify` payloads, pass tokens and server-minted document URLs on a shared gate tablet after the
credential expired. The owner's stated need was the home-screen icon, not offline use.
**Decision** Installability only. `app/manifest.ts` publishes `start_url: "/"`, `display: standalone`,
theme `#003366` and 192/512/maskable-512 icons; `app/layout.tsx` adds the Apple web-app metadata,
`apple-touch-icon` and `themeColor` (icons are root-absolute, so no `metadataBase` is needed). **No service worker is registered and none
should be added without revisiting this entry.** `components/pwa/install-prompt.tsx` advertises the
install where the platform allows it (Android/desktop `beforeinstallprompt`) and explains the Share →
Add to Home Screen path on iOS and in chat webviews, which have no prompt at all.
**Alternatives** (a) manifest + a cache-first service worker — rejected: it buys offline behaviour
nobody asked for at the cost of persisting credentials and medical documents on shared devices;
(b) no manifest at all, instructing users to bookmark — rejected: bookmarks do not give a standalone
window, an icon, or the gate-tablet workflow the guards need; (c) camera-based scanning to avoid the
browser entirely — already rejected in D-005 as unnecessary.
**Consequences** Chrome/Edge/Samsung install with no service worker (the requirement was dropped
years ago); Safari on iOS has **no** install prompt, so the in-app hint is the only path there, and
an installed iOS app may ask for a fresh sign-in once on first launch because its storage is separate
from Safari's. Nothing is cached, so every launch is an online request — acceptable for a workflow
that needs a live token anyway.

### D-030 — A day scholar's pass is one-way; only a hosteller scans back in · **Active** · 2026-12-09
**Context** The product models leave as a round trip — exit scan, return scan, `completed` — which
is wrong for the larger group of users. A day scholar leaves campus and comes back on their own;
there is no gate on re-entry and nobody to scan them. Requiring a return scan left every
day-scholar application stuck in `exited`, and asking them to type a return time asked for a fact
the institution does not track.
**Decision** (1) The day-scholar form does not ask for a return time: `fn_submit_application`
computes `expected_return_at = departure + 24 h` **before** its guards and overrides any value a
direct RPC caller supplied; hostellers and staff applicants must still state theirs. (2) The
stored value is the pass's **expiry horizon** — the column is NOT NULL and the pending-expiry
sweep needs a date — not a return the student will scan. (3) `fn_gate_record` completes the
application on a valid **exit** when the applicant is not a hosteller; a later `return` attempt is
logged `staff_rejected` instead of silently completing a trip that never had a return. (4) Whether
a return is legal is decided by the **application's state** (a valid exit exists and the
application is still `approved`), not by re-reading live residency, so D-028's mid-trip residency
clear still cannot strand a student who is already outside. `fn_gate_verify` returns `residency` so
`/verify` hides the return action and explains the one-way pass, and a closed one-way pass reports
`exit_state = 'returned'`.
**Alternatives** (a) keep the round trip for everyone — rejected: it manufactures a state no one
can leave and a gate action that cannot happen; (b) a separate `one_way` flag on the application —
rejected as a second source of truth for a fact residency already carries (staff applicants are
one-way for the same reason); (c) let a return scan complete both residencies — rejected: it would
hide the fact that a day scholar never returned, and would make the return-scan count meaningless.
**Consequences** A day-scholar pass is consumed at the exit and its application is terminal there;
hostellers keep exit → return → `completed`. If the institution ever starts scanning day scholars
back in, that is a new decision here plus a residency-aware gate change, not a UI toggle.

### D-031 — A pending request terminates at its expected return time · **Active** · 2026-12-09
**Context** A request that nobody decided stayed `submitted`/`under_review` forever. Its window
closed, its reviewers' queue kept showing it, and the student had no answer — a permanently
pending row that looked like it might still be approved.
**Decision** A gate pass still in flight when `expected_return_at` passes is `expired` (`0053`
adds the enum value in its own migration; `0054` widens the `0024` decided-state CHECK). Two
consequences are enforced rather than left to a cron: a trigger refuses **any** transition into
`approved` once the window has passed — reviewers and administrators alike — while rejection,
withdrawal and the sweep stay legal; and `fn_expire_stale_applications` cancels the open steps,
sets `expired` + `decided_at = now()`, notifies the student and audits
`application.cancelled` with `reason: 'expected_return_passed'`. The sweep is `service_role`-only,
advisory-locked, batched (`for update skip locked`, limit 500) and safe to re-run — proved by a
second run returning 0 — and it runs from `/api/cron/expire-applications`, registered alongside the
other two crons in `vercel.json` and pinned by `tests/cron-schedule.test.ts` (a schedule that would
move with the host per D-026, not a hosting decision of its own).
**Alternatives** (a) lazy expiry on read — rejected: a read must never write, and the reviewer
queue is a read; (b) block expiry and let the admin reject — rejected: leaves the state that
prompted the change; (c) reuse `rejected` — rejected: nobody rejected it, and the student's history
must distinguish "the window closed" from "a reviewer said no".
**Consequences** The queue cannot grow stale rows, and analytics no longer counts a dead request as
pending. An application whose window has passed cannot be rescued by an override (D-032 is about
*who* decides, not *when*). Relaxation requests are deliberately out of scope: their window is an
absence period, not a gate trip (D-033).

### D-032 — Admin override is an explicit, audited action, not a relaxed guard · **Active** · 2026-12-09
**Context** Staff leave and chains get stuck: the assigned approver is on leave, the HOD has
changed, and the request sits with no reachable decider. Admins need to unblock it — but the
existing reviewer guards (role, department, lowest-step, chain order) are the authorization
boundary, and weakening them to accommodate an admin would weaken them for everyone.
**Decision** A separate `fn_admin_decide_application(uuid, text, text)` accepts `approve` or
`reject` from an admin only. `fn_decide_application` is untouched. The override takes the row
`FOR UPDATE`, refuses a request not in flight, marks every open step `cancelled` — **never
`approved`**, because no approver approved it — then flips the application, and records both an
`admin_override` approval action and an `application.admin_override` audit row carrying the prior
status and the number of steps closed. The `0054` overdue trigger still fires: an override changes
who may decide, never when.
**Alternatives** (a) let admins call `fn_decide_application` by admitting `admin` in its guards —
rejected: every reviewer call site would inherit a wider role check, and the timeline would show an
admin as an approver; (b) mutate the chain to add the admin as a step — rejected: it rewrites the
record of what was configured; (c) a database-superuser escape hatch — unobservable and unauditable.
**Consequences** An override is visible and attributable in both the student-facing timeline and
the audit log, and the "no step claims an approval that did not happen" invariant holds. Admins
with an admin read policy can review the application and its documents first (the admin
applications surface reuses the reviewer's read-only detail component), so the decision is made on
the same evidence a reviewer would have seen.

### D-033 — Attendance relaxation is a column on `gate_pass_applications`, not a parallel table · **Active** · 2026-12-09
**Context** The follow-up batch added a second student request: attendance relaxation (a medical
absence approved by a chosen coordinator). Modelled as its own table it would need its own status
machine, document store, history, notifications and audit — five near-copies of machinery that
already exists, and a second place for the pass pipeline to leak into.
**Decision** `request_kind` (`gate_pass` | `attendance_relaxation`) plus `request_type` (default
`gate_pass`) and `coordinator_id` on the existing applications table. A relaxation is submitted by
`fn_submit_relaxation_request` (medical document **required**, chosen coordinator resolved from
`fn_faculty_directory`), routed as a single `faculty` step assigned to that coordinator, and decided
through the same `fn_decide_application` — which gains `escalate` for this kind only. The cost of
sharing the table is paid explicitly: a trigger refuses to issue a pass for a relaxation row, and
the expiry sweep and overdue-approval trigger consider gate passes only. The assigned coordinator's
read scope (who may teach outside the applicant's department) comes from SECURITY DEFINER helpers
`fn_application_assigned_to` / `fn_profile_is_assigned_applicant`, following `0043`, because a
policy on `applications` that subqueries `approval_steps` re-enters the step policies and recurses.
**Alternatives** (a) a separate `relaxation_requests` table — rejected: five copies of the workflow
for one different field set, and `approval_actions`/`documents` would need a polymorphic key;
(b) reuse `reason = 'medical'` on a gate pass — rejected: a relaxation has no departure or gate
scan, and issuing a pass for it would be wrong; (c) a JSON `kind` column with no enum — rejected:
the pipeline branch must be a constraint, not a convention.
**Consequences** One history, one audit trail, one document pipeline. The trade is mitigated, not
ignored: the pass pipeline, the expiry sweep and the overdue guard each name the kind they serve.
**UI landed 2026-12-11** — student tab at `/student/apply?type=relaxation`, coordinator picker
from `fn_faculty_directory`, required medical document, and `escalate` ("Forward to HOD") in the
decision panel for a relaxation faculty step only; verified end to end on the dev stack (chain
`1:faculty:cancelled → 2:hod:approved`, no gate pass, no QR). One knowing deviation remains in
`0055`'s admin override, whose rejection notice still names a gate pass (KI-045).
