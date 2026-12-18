# DATABASE — PratapPass

Status: **migrations 0001–0028 and 0030–0033, 0035–0037 applied and verified** (T-02 auth slice + T-02a hotfix → T-05 seed →
T-06 storage/cap → T-08 staff/student profile read → T-10 guarded QR token re-derivation → T-11
public gate classification → T-12a/b/c admin functions → T-13 analytics/audit → T-18 reject cancels
the rest of the chain → 0019 admin session revocation + user deactivation → 0020 rule lookup for the
student form → T-21 operations + audit migrations 0021–0025 → backend-audit 0026–0028 →
db-integrity audit 0030–0031 → gate-pass eligibility/residency 0032 → continuous residency
re-validation 0033 → gate result `not_yet_valid` 0035/0036 → deactivation-denied authorization
0037 (`0029` is the concurrent least-privilege workstream); T-15 adds tests, no migration).
demo seed lives OUTSIDE migrations in `supabase/seed.sql` (this document is the normative source).

> **Type generation quirk (toolchain).** The pinned CLI (`supabase` 2.121.0) emits generated types
> that drop `| null` on several function arguments and on some function return columns, while the
> committed `lib/supabase/database.types.ts` keeps them (`fn_admin_create_user` legitimately accepts
> NULL `department_id`/`roll_number`/`designation` — it has no DEFAULT arguments). Regenerating with
> that CLI produces six false type errors. Merge new objects into the committed file by hand, or
> upgrade the CLI first and then re-check the diff before accepting it.

Conventions: UUID PKs (`gen_random_uuid()`), `created_at`/`updated_at` `timestamptz` not null
defaults via trigger touch, all FKs explicit, RLS **enabled on every table**, enforcement of
workflow through `SECURITY DEFINER` functions — clients receive no direct UPDATE grant on
workflow-relevant columns. There are **no views or materialized views**; reporting reads go through
the `fn_admin_analytics*` definer functions so RLS-free aggregates are never exposed as a queryable
object.

## 1. Enums

| Type | Values |
|---|---|
| `user_role` | `student` \| `faculty` \| `hod` \| `warden` (0041) \| `security` \| `admin` |
| `residency` | `day_scholar` \| `hosteller` (0032 — student only; NULL for staff) |
| `gate_reason` | `medical` \| `emergency` \| `personal` \| `other` |
| `app_status` | `submitted` \| `under_review` \| `additional_info_required` \| `approved` \| `rejected` \| `completed` \| `withdrawn` (0046) \| `expired` (0053) |
| `request_kind` | `gate_pass` \| `attendance_relaxation` (0056) — the row's shape is one applications table; `request_type` selects the pipeline |
| `step_status` | `pending` \| `approved` \| `rejected` \| `info_requested` \| `cancelled` (never reached — reject ends the chain) |
| `verification_event` | `exit` \| `return` \| `rejection` |
| `verification_result` | `valid` \| `not_yet_valid` \| `expired` \| `revoked` \| `already_exited` \| `already_returned` \| `invalid_token` \| `staff_rejected` |

## 2. Core tables (required by the product brief)

**Two layers, not one.** RLS decides *which rows* a role may read or change; GRANTs decide *which
operations* it may attempt at all. Until `0029`, Supabase's bootstrap ACLs also gave `anon` and
`authenticated` `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`/`REFERENCES`/`TRIGGER` on every `public`
table — capabilities RLS was the only thing blocking, and `TRUNCATE` is not governed by RLS. `0029`
revokes them. The resulting client surface is: `SELECT` on every table (row-filtered by the policies
below), plus exactly two column-scoped writes — `profiles(full_name, phone)` and
`notifications(read_at)`. `departments`, `profiles` and every other row are written only through
`SECURITY DEFINER` functions or the service role; `email_outbox`, `rate_limit_buckets` and
`private.app_secrets` carry no client grants at all. `tests/least-privilege.test.ts` pins this shape.
See `SECURITY.md` §2.1 for the residual risk (`supabase_admin`'s own default ACL).

### `profiles`
`id` FK→`auth.users` CASCADE · `role user_role` DEFAULT `student` · `full_name` NOT NULL ·
`roll_number` (students; NULL for staff — **case-insensitive unique**:
partial expression index on `lower(roll_number)`, 0002) · `phone` ·
`department_id` FK→departments · `designation` (staff title) · `is_active boolean` DEFAULT `true`
(0019 — the admin console's account state of record; sign-in enforcement is the GoTrue ban set by
the server action, and an access token already issued keeps working until its short TTL) ·
`residency residency` (0032 — `day_scholar` | `hosteller`; declared at student signup, correctable
via `fn_admin_update_user`; CHECK `residency is null or role = 'student'`, so staff rows stay NULL
and seeded students carry `day_scholar`; **0033** adds an `AFTER UPDATE OF role, residency`
trigger — see §5) ·
A `warden` row (0041) is staff-like: no roll, no residency, and — unlike faculty/HOD — **no
department requirement**, because one warden serves the whole campus.
timestamps.
*Email lives only in `auth.users` (no drift-prone copy).*
RLS (0001/0002/0009/0032): self select; self **update scoped by column GRANTs to
`full_name`/`phone`** (Postgres has no column lists in `CREATE POLICY` — row scope is
the policy, write scope is the grant — so `residency` is **not** client-writable) · admin all ·
faculty/hod select same-department **student and staff applicant rows** (queue context — 0009,
widened by 0032 for teacher applicants) ·
security: none (verify function returns minimal view). **Role/department/roll/designation/
residency writes are admin-only via the audited `fn_admin_create_user` / `fn_admin_update_user`
functions (T-12b, `p_residency` added by 0032)** — the table itself stays non-writable by clients
(0002 column grants).

### `departments`
`name` UNIQUE · `code` UNIQUE (e.g. `CSE`) · timestamps. Read: all authed; write: admin only via the audited `fn_admin_*_department` functions (T-12a).

### `gate_pass_applications`
`student_id` FK→profiles · `department_id` FK (snapshot at submit) · `reason gate_reason` ·
`request_type request_kind` DEFAULT `gate_pass` (0056 — a relaxation request is the same row with a
different pipeline, not a parallel table) · `coordinator_id` FK→profiles (0056 — the chosen
coordinator for a relaxation; NULL for a gate pass, required for a relaxation) ·
`status app_status` DEFAULT `submitted` · `departure_at` NOT NULL · `expected_return_at` NOT NULL
CHECK (> departure) · `explanation` NOT NULL, length ≤ 2000 · `additional_info` (student's answer
to an info request) · `submitted_at` DEFAULT now() · `decided_at` · timestamps.
Indexes: `(student_id, submitted_at DESC)`, `(department_id, status)`, `(status, submitted_at DESC)`,
`(departure_at)`, `(coordinator_id)` (0056).
RLS: student insert own + select own · faculty/hod select where `department_id` in their scope ·
admin select all · **no direct client UPDATE** (status written by functions only).

### `medical_documents`
`application_id` FK→applications CASCADE · `storage_path` UNIQUE (opaque: `{application_id}/{uuid}.{ext}`) ·
`content_type` CHECK IN (`application/pdf`,`image/jpeg`,`image/png`) · `byte_size` CHECK ≤ 4 194 304 (0008, D-016) ·
`label` (display text, no filename) · `uploaded_by` FK · `uploaded_at`.
RLS: student select own · approver select limited to applications inside their decision scope ·
**access only via server signed-URL action** (audit-gated); no public bucket paths, ever.

### `approval_steps`
`application_id` FK · `step_order` int ≥1 · `approver_role` CHECK IN (`faculty`,`hod`,`warden` — 0042) ·
`department_id` FK (scope of the step) · `assigned_to` FK→profiles NULL (**explicit assignment —
audit addition; NULL = any staff of the step's role in that department**) ·
`status step_status` DEFAULT `pending` · `decided_by` · `decided_at` ·
UNIQUE `(application_id, step_order)`.
Built by the submit function from `approval_rules` (expedited: single `hod` step; a hosteller's
non-emergency request: single `warden` step, 0042). RLS: scoped read —
student (own, for timeline), step-assignee role in scope, admin; a **warden** reads applications
carrying a warden step (0042, via `fn_application_has_warden_step`).

### `approval_actions` — **append-only history**
`application_id` FK · `step_id` FK NULL · `actor_id` FK→profiles ·
`action` ('approve'\|'reject'\|'request_info'\|'provide_info'\|'withdraw' (0046)\|'admin_override'
(0055)\|'escalate' (0056)) · `remarks` ≤ 2000 · `created_at`. `admin_override` is how an admin
decision appears here — it never masquerades as an approver's `approve`, because every step on that
row was `cancelled`, not `approved`. `escalate` moves the request sideways (attendance relaxation
only) and is not a terminal decision.
RLS: insert **only** via the decide function; select scoped like steps; **no UPDATE/DELETE policies
exist** — history is immutable to every role, including admins.

### `gate_passes`
`application_id` UNIQUE FK · `token_hash` UNIQUE NOT NULL (SHA-256 of raw token; raw token appears
only inside the QR URL) · `pass_code` UNIQUE-when-present (human pass code, PRD SE-1 — set by
`fn_issue_pass`; the QR token stays machine-only) · `issued_at` DEFAULT now() · `valid_from`,
`expires_at` (from `approval_rules.pass_validity_hours` bounded by expected return) · `revoked_at` NULL.
RLS: student select own · hod/admin select (dept/all) · **security reads only via verify function**;
revocation only via server function.

### `gate_verification_logs` — **append-only**
`pass_id` FK · `gate_user_id` FK (recording security profile) · `event verification_event` ·
`result verification_result` · `occurred_at` DEFAULT now(). Index `(pass_id, occurred_at)`.
Insert via gate function only.

### `notifications`
`user_id` FK · `type` CHECK (`application_submitted`,`review_required`,`decision_made`,`info_requested`,
`info_received`,`pass_issued`,`application_closed`,`pass_revoked`,`escalated` (0056)) · `title`, `body` ·
`application_id` FK NULL · `read_at` NULL.
Index `(user_id, read_at NULLS FIRST, created_at DESC)`.
RLS: select own; update limited to `read_at` (own rows — implemented as column GRANT `UPDATE (read_at)`
in 0003 + own-row policy in 0004); insert via workflow functions (triggers) only — no client inserts.

### `audit_logs` — **append-only**
`actor_id` FK NULL (NULL = system trigger; **`ON DELETE RESTRICT`** since 0014 — a profile with audit
history can never be deleted) · `action` text (`application.submitted`,
`document.signed_url_issued`, `application.decided`, `application.cancelled` (withdrawal, expiry
sweep), `application.admin_override` (0055), `pass.issued`, `gate.exit`, `gate.return`,
`admin.user_created`, `auth.role_changed`, …) · `entity_type` text, `entity_id` uuid ·
`metadata` jsonb (ids/timestamps only — no secrets, no file contents, no bulk PII) · `created_at`.
RLS: select admin; append via functions; no UPDATE/DELETE.

## 3. Configuration table (added by decision D-008)

### `approval_rules`
Per ``(department_id NULL = global default, reason)`` (UNIQUE pair, `NULLS NOT DISTINCT`):
`chain jsonb NOT NULL` (ordered array, 1–2 elements per MVP; CHECK enforces `emergency ⇒ ["hod"]`
— D-007: emergency is always expedited) · `requires_medical_document bool NOT NULL` (set by admin
UI/seed, **not** a derived column — the drafted auto-default from `reason` is unimplementable in
Postgres DEFAULTs and admin control is safer) · `pass_validity_hours int DEFAULT 12 CHECK 1..720`.
Editable by admin UI only, through the audited `fn_admin_*_rule` functions (0015, T-12c); read only by
admins (RLS) — workflow functions read via definer path. `0015` also backfilled the **global `other`
default** the T-05 seed omitted (idempotent insert), so every `gate_reason` now resolves to a rule.
Global defaults (`department_id IS NULL`) are editable but never deletable; deleting a department
override reverts that department to the global default. The `(department_id, reason)` key is immutable
after creation — moving a rule means creating the new scope and deleting the old override.

## 3.1 Client role privileges (least privilege, `0029`)

RLS decides rows; GRANTs decide operations. Supabase's bootstrap ACLs hand `anon` and
`authenticated` the full bundle (`SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER`) on
every `public` table, so before `0029` the client roles held write capabilities that only RLS was
blocking — and RLS does not apply to `TRUNCATE` at all. `0029` revokes the unused capabilities; the
result, verified live:

| Role | Privilege on `public.*` |
|---|---|
| `anon` | `SELECT` only |
| `authenticated` | `SELECT` only, plus `UPDATE (full_name, phone)` on `profiles` and `UPDATE (read_at)` on `notifications` |
| `service_role` | full (server only; bypasses RLS by design) |

`TRUNCATE`, `REFERENCES` and `TRIGGER` are also revoked from the schema's default privileges for
both client roles, so a migration-created table cannot re-inherit them. No client role has table-wide
`INSERT`/`UPDATE`/`DELETE` anywhere. `tests/least-privilege.test.ts` asserts the exact shape (RLS on
every exposed table, no `TRUNCATE`/`REFERENCES`/`TRIGGER`, no table-wide write, exact column
allowlist, storage server-only). Residual: `supabase_admin` owns the schema's baseline default ACL
and `postgres` cannot alter it — see `SECURITY.md` §2.1.

## 4. Storage

- Bucket **`medical-documents` — private** (0007): path `{application_id}/{uuid}.{ext}` (no PII in
  paths); bucket-level `file_size_limit` = 4 MiB + mime allowlist mirror the app boundary.
- Progress documents (profile photo) optional, separate private bucket, same rules.
- Browser upload goes through the validated server action (magic bytes are the content-type
  authority; a declared type that disagrees with the sniffed bytes is rejected; size ≤ 4 MiB);
  the anon client never receives a bucket write credential (no `storage.objects` client policies —
  default-deny smoke-proven).

## 5. SECURITY DEFINER functions (workflow authority)

| Function | Caller | Enforces |
|---|---|---|
| `get_user_role(uid)` · `is_admin(uid)` | every RLS policy and workflow guard (0037) | the single authorization oracle: the role is returned **only while `profiles.is_active` is true**, so a deactivated account resolves to `NULL` on its next request rather than at JWT expiry; `is_admin()` returns `coalesce(…, false)` so a missing role is never mistaken for a boolean `false`-pass. Reactivation restores the role with no token work |
| `fn_submit_application(reason, departure, expected_return, explanation, docs jsonb, application_id? = null)` | student, faculty, hod | applicant eligibility via the shared `private.applicant_eligibility` (0033, revised by 0042: `student` with **either** residency is eligible; `faculty`/`hod` always; NULL residency / other role refused), extended by 0037 so a deactivated account is `inactive` and refuses with `This account has been deactivated — contact the administration`; future departure window, rules lookup (department rule → global), `requires_medical_document` ⇒ ≥1 doc row, chain built (emergency ⇒ single `hod` step; **a hosteller's non-emergency request ⇒ single `warden` step**, 0042) and the first step notifies its scope (a warden step notifies every warden **and** the applicant's HOD); audit + notifications; doc metadata validated; the optional id is server-allocated by the submission action (0008) so uploads land on the FINAL path. **0050:** the window is resolved before the guards — a `student` with `residency = 'day_scholar'` does not type a return time, and the server fixes `expected_return_at = departure + 24 h`, ignoring any supplied value; hostellers and staff applicants must state theirs. The stored value is the pass's expiry horizon (the column is NOT NULL and the expiry sweep needs it), not a return the day scholar will scan |
| `fn_decide_application(p_application_id, p_action, p_remarks)` | approver (faculty/hod/warden, 0042) | role = faculty/hod/warden; a **warden step** is decidable by a warden **or** the applicant's HOD (either is enough) while every other step stays role- and department-exact; a warden is campus-wide, so the department check is skipped for that role (0042); actor is the *active step's* role in the step's department (or explicit assignee) **or the relaxation's assigned coordinator** (0056, who may teach outside the applicant's department); lowest pending step is the ONLY reachable one; reject/request_info require remarks; transitions per §6; **reject cancels every later `pending` step** (`cancelled`, no actor) so no approver gets a dead queue row (0018, KI-019); **0056 adds `escalate`**, which is accepted only for an `attendance_relaxation` row and hands it to the next reviewer without ending it; appends `approval_actions`; on final approve sets app `approved` (0006 trigger issues the pass — for a gate pass only, 0056); notifications |
| `fn_admin_decide_application(p_application_id, p_action, p_remarks)` | admin (0055) | An **explicit, audited override — not a relaxation of the reviewer guards**: `fn_decide_application` is unchanged, and this function only accepts `approve`/`reject`. It takes the application row `FOR UPDATE`, refuses anything not in flight, cancels every open step (`cancelled`, never `approved`), then approves or rejects the application, and records an `admin_override` approval action plus an `application.admin_override` audit row carrying the previous status and the number of steps closed. **It cannot approve a request past `expected_return_at`** — 0054's trigger fires for admins too, because an override changes *who* decides, never *when*; rejecting an overdue request stays legal |
| `fn_withdraw_application(p_application_id)` | owning applicant (0047) | Only while the request is in flight (`submitted`/`under_review`/`additional_info_required`); marks it `withdrawn` with `decided_at = now()`, cancels open steps (no actor on them), notifies the reviewers who lost their queue row, and audits `application.cancelled`. An already-decided request is refused rather than reopened |
| `fn_gate_recent_verifications(p_limit)` | security/admin (0048) | **Read-only** over the append-only `gate_verification_logs`, newest first, limit clamped 1–20; returns pass code, event, result and time for the caller's own scans — never holder identity, reason or medical text. It exists so a guard can confirm "the last five" with one tap without a new table or a client read policy on the log |
| `fn_submit_ux_feedback(p_application_id, p_rating, p_comment)` | owning applicant (0049) | SECURITY DEFINER write for the S-17 clarity feedback: one row per (student, application) — a resubmission revises the row in place — and it refuses a request that is not the caller's own. A direct INSERT grant on `ux_feedback` is deliberately absent |
| `fn_expire_stale_applications(p_limit)` | cron (`service_role`) (0054) | The pending-expiry sweep: selects in-flight **gate-pass** rows whose `expected_return_at` has passed (`for update skip locked`, so overlapping runs are safe), cancels their open steps (`cancelled`), sets `expired` + `decided_at = now()`, notifies the student (`Application expired`), and audits `application.cancelled` with `reason: 'expected_return_passed'`. Returns the number closed; a second run is a no-op. Relaxation rows are deliberately out of scope (0056 — their window is an absence period, not a gate trip) |
| `fn_submit_relaxation_request(p_start, p_end, p_explanation, p_coordinator, p_docs)` | student (0056) | The attendance-relaxation pipeline in the same `gate_pass_applications` table: `request_type = 'attendance_relaxation'`, the chosen coordinator resolved by name from `fn_faculty_directory`, **a medical document required**, window validated, a single `faculty` step assigned to that coordinator, and no pass can ever be issued for it (`private.refuse_pass_for_relaxation` trigger). UI shipped 2026-12-11 (KI-040 resolved): the student tab and the coordinator's "Forward to HOD" surface |
| `fn_faculty_directory()` | student (0056) | The coordinator picker's data: active faculty with their department, so a student can choose by name without a client read policy on `profiles` |
| `fn_application_assigned_to(p_application_id)` · `fn_profile_is_assigned_applicant(p_profile_id)` | RLS policies (0056) | SECURITY DEFINER boolean helpers (the `0043` pattern) so the relaxation select policies do not subquery `approval_steps` — a policy on `applications` that reads steps re-enters the step policies and recurses (`42P17`). The first answers "is this application assigned to me?"; the second answers "is this profile the applicant of an application assigned to me?" (the document and profile policies need the latter) |
| `fn_provide_info(p_application_id, p_text)` | owning applicant (student/faculty/hod — 0032) | only while `additional_info_required`; paused step resumes `pending`; app back to `under_review`; audit + notify resumed approvers |
| `fn_issue_pass(p_application_id)` | system (0006 trigger) | not client-executable (`permission denied`); **0033 re-checks eligibility and refuses an approved application whose applicant has no eligible residency**, so the final approval rolls back instead of minting a dead pass (0042 made hostellers eligible, so only an unrecorded residency or a non-applicant is refused); one pass per application (UNIQUE); token = `HMAC-SHA256(qr_token_secret, pass_id)` hex (D-015 — raw never stored; re-derived on demand by `fn_pass_qr_token`); `pass_code` `MPGI-<6hex>` with retry; validity = trip window bounded by `pass_validity_hours`; notification + audit |
| `fn_application_has_warden_step(p_application_id)` | every warden RLS policy (0042/0043) | SECURITY DEFINER boolean helper: does this application carry an `approver_role = 'warden'` step? Policies cannot subquery another RLS-protected table without recursing, so the check lives in a definer function that reads `approval_steps` directly. `search_path = public`; EXECUTE granted to `authenticated` only (a client can call it, but it discloses only whether a warden step exists) |
| `fn_gate_record(p_token_or_code, p_event)` | security/admin | resolves by raw-token hash OR `MPGI-*` code (normalized); classifies
`valid/not_yet_valid/expired/revoked/already_exited/already_returned/invalid_token/staff_rejected` (0035/0036: an early window is `not_yet_valid`, a closed one stays `expired`); **0033 refuses an `exit` for an ineligible holder, sets `revoked_at`, logs `revoked` and audits `pass.revoked`** (a `return` is never refused on eligibility — a student already outside must not be stranded); 0036 carries the same `v_role is null or …` guard as 0037; appends `gate_verification_logs` — **unknown probes return `invalid_token` without a log row** (logs require a pass reference); valid `return` completes the application; returns holder name + validity ONLY (never reason/medical text) |
| `fn_gate_verify(p_token_or_code)` | anon / authenticated (0011, T-11) | **READ-ONLY** classification for `/verify` + `/api/gate/verify` — never writes logs (anonymous scans have no `gate_user_id`, D-018). Resolves the raw-token hash for anyone; the `MPGI-*` code path is security/admin-only with an explicit NULL-role guard (anonymous `NOT IN` would otherwise be NULL, i.e. pass-through). Returns `valid/not_yet_valid/expired/revoked/already_exited/already_returned/invalid_token` + holder/department/window/exit_state ONLY (never reason/medical text). Result precedence: revoked > already_returned > already_exited > not_yet_valid > expired > valid |
| `fn_pass_qr_token(p_pass_id)` | owning applicant (student/faculty/hod — 0032) / admin (0010, T-10) | re-derives the deterministic raw token from `private.app_secrets` in-session and returns it ONLY to the pass's owning applicant or an admin; `SHA-256(raw)` must equal the stored `token_hash` or it fails LOUDLY (rotation detection). `private` is not PostgREST-exposed, so this is the sole raw-token path (D-017); gate security is deliberately not a caller |
| `fn_admin_create_department(p_name, p_code)` · `fn_admin_update_department(p_id, p_name, p_code)` · `fn_admin_delete_department(p_id)` | admin (0012, T-12a) | `is_admin() is not true` fails closed (a missing profile would otherwise make `NOT NULL` pass); `search_path = public`; EXECUTE revoked from anon/public. Name 2–80, code `^[A-Z0-9-]{2,12}$` after trim/upper (shared `private.assert_department_fields`). Create/update/delete append `admin.department_*` audit rows (name/code only). Delete pre-counts profiles/applications/steps/rules and refuses while any exist — there is **no cascade**; a concurrent FK insert maps to the same refusal |
| `fn_admin_list_users(p_search?, p_role?, p_user_id?, p_department_id?, p_unassigned_department?, p_limit?, p_offset?)` · `fn_admin_create_user(p_user_id, p_full_name, p_role, p_department_id, p_roll_number, p_designation, p_residency = null)` · `fn_admin_update_user(…, p_residency = null)` · `fn_admin_record_password_reset(p_user_id)` · `fn_admin_bulk_assign_department(p_user_ids uuid[], p_department_id)` | admin (0013, T-12b; residency 0032; paging/bulk 0044) | Same admin/`search_path`/EXECUTE contract as 0012. Field contract shared by `private.normalize_user_fields`: name 2–80, roll `^[A-Z0-9]{3,20}$` uppercased, designation ≤80; students require roll+department, faculty/HOD require department, staff never carry a roll, students never carry a designation; `p_residency` applies to students and is forced NULL for staff. `fn_admin_update_user` takes `pg_advisory_xact_lock(730421)` **before** re-checking `is_admin()`; refuses self-role changes, demoting the last admin, changing an approver who owns pending steps (assigned or unassigned matching role+department), and moving a student with in-flight applications off the role. List joins `auth.users` for email, ordered by `(role, full_name, id)` so a page boundary never repeats or skips a row; `p_department_id` filters one department, `p_unassigned_department` filters `department_id IS NULL` (accounts whose department was never recorded or has been cleared), `p_limit` clamped 1–200 with `p_offset` (both defaulted, so older callers keep working), and `total_count` is the size of the whole filtered set for pagination. `fn_admin_bulk_assign_department` is the 800-account remedy: admin-only, deduplicates the ids, and **rejects the whole batch before any write** when it is empty, over 1000, names an unknown department, contains a stale id, or contains a non-student; it takes the same advisory lock, writes one `admin.department_assigned` audit row per changed student (`{department_id, source:'bulk'}`), and returns the changed count (idempotent — already-correct students are skipped). Rows carry `is_active` (0019) and `residency` (0032) so the console can distinguish deactivated and hosteller accounts; the bulk action never reactivates anyone. Audits `admin.user_created` / `admin.user_updated` / `admin.user_password_reset` / `admin.department_assigned` — ids/enums/role transitions only, never email or a password. Passwords never enter SQL: GoTrue hashes them; the reset function only records the administrative action (D-020) |
| `fn_admin_list_rules(p_rule_id?)` · `fn_admin_create_rule(p_department_id, p_reason, p_chain, p_requires_medical_document, p_pass_validity_hours)` · `fn_admin_update_rule(p_id, p_chain, p_requires_medical_document, p_pass_validity_hours)` · `fn_admin_delete_rule(p_id)` | admin (0015, T-12c) | Same admin/`search_path`/EXECUTE contract as 0012. Field contract shared by `private.assert_rule_fields`: chain is a 1–2 element array of **distinct** roles from `{faculty,hod}` (order preserved — steps are created in array order), document flag non-null, validity 1–720, `emergency ⇒ ["hod"]`. Create checks the department exists and maps the unique violation to "already exists — edit it instead". Update locks the row `FOR UPDATE` and validates the **stored** reason, so the immutable `(department_id, reason)` key cannot be moved by a client; it takes no reason/department argument at all. Delete refuses `department_id IS NULL` (global defaults always remain as the fallback) and reverts the department by removing the override. Audits `admin.rule_created|updated|deleted` with reason, department id, chain(s), document flag and validity — no PII |
| `fn_admin_set_user_active(p_user_id, p_active)` · `fn_admin_revoke_sessions(p_user_id)` | admin (0019) | Same admin/`search_path`/EXECUTE contract as 0012. `set_user_active` is the history-preserving replacement for deletion (D-020): it **refuses to deactivate the last active administrator**, returns early when the value is unchanged, and appends `admin.user_activated` / `admin.user_deactivated` (target id + boolean only). Sign-in enforcement is not SQL — the server action bans the user in GoTrue first, then calls this function; since `0037`, `get_user_role()` also returns `NULL` while `is_active` is false, so the live session loses its role on the next request. `revoke_sessions` deletes the target's `auth.sessions` rows (FK cascade clears `auth.refresh_tokens`), returns the row count, and appends `admin.user_sessions_revoked`. Issued stateless access tokens remain valid until expiry — the function is revocation of refresh capability, not a live cut-off |
| `private.on_profile_eligibility_changed()` (`profiles_revalidate_eligibility` trigger, 0033) | system (trigger) | Fires `AFTER UPDATE OF role, residency` **only when eligibility goes eligible → ineligible**. Cancels the unreached `pending`/`info_requested` steps of the applicant's in-flight applications, marks those applications `rejected`, revokes every live pass that has **no valid exit** (passes already used for an exit stay live so the return completes), and writes `application_closed` / `pass_revoked` notifications plus `application.cancelled` / `pass.revoked` audit rows (actor = the admin who made the change). `private.eligibility_of(role, residency)` is the pure classifier shared with submission, issuance and the gate |
| `fn_rule_for_reason(p_reason gate_reason)` · `fn_student_rules()` | any authenticated user (0020) | `SECURITY DEFINER` (the caller's own row only — `auth.uid()`; no arguments that select a person), `search_path = public`, EXECUTE revoked from anon/public. `approval_rules` is admin-only under RLS, so these expose exactly the two fields the student form needs, resolving department override → global default with the same lookup order as `fn_submit_application`. `fn_rule_for_reason` returns 0 rows for an unconfigured reason (the form then warns instead of guessing); `fn_student_rules` returns the caller's department's effective rows. The approval **chain is never returned** |
| `fn_admin_analytics()` · `fn_admin_analytics_breakdown()` · `fn_admin_list_audit(p_actor_id?, p_system_actor?, p_action?, p_from?, p_to?, p_limit?, p_offset?)` · `fn_admin_audit_actors()` | admin (0016, T-13) | **Read-only** — these functions write no audit rows (a dashboard/audit view is not a mutation; the log records mutations and document access). Same `is_admin() is not true` / `search_path = public` / anon-EXECUTE-revoked contract as 0012–0015. Metric definitions: pending = `submitted + under_review + additional_info_required`; approved includes `completed`; rate = approved ÷ (approved + rejected), NULL until a decision exists; processing = `decided_at − submitted_at`; overdue = pending AND `expected_return_at < now()`. The breakdown returns `reason` and `department` rows in one call (department is the submit-time snapshot). Audit: actor or system-only (NULL), `p_action` is a **literal prefix** (`%`/`_` are not wildcards), inclusive `[p_from, p_to]`, newest-first with `(created_at, id)` as the stable key, `p_limit` clamped 1–200, and `total_count` for pagination |
| *notifications read-at touch* | user | plain `UPDATE (read_at)` own unread rows via the 0003 column GRANT + 0004 own-row policy. Migration 0005 also defines `fn_mark_notifications_read(p_ids uuid[])`, but the app does not call it: for an RLS-covered touch it adds no authority. The function is retained for compatibility with the migration history. |

Where the secret lives: `private.app_secrets (qr_token_secret)` — a non-API schema
(`db_extra_search_path` untouched), full revokes on all client roles; `fn_issue_pass` and
`fn_pass_qr_token` read it in-session (never through PostgREST). Production value is provisioned
at go-live (KI-002 parity checklist).

All notify/audit appends live inside these functions (or triggers) so ordinary roles need no
direct INSERT on logs/notifications.

## 6. State machine (authoritative)

```
submitted ──(first step action)──> under_review
under_review ──approve (non-final)──> under_review (next step becomes active)
under_review ──request_info──> additional_info_required
additional_info_required ──fn_provide_info──> under_review (same step resumes)
under_review ──approve (final step)──> approved ──(fn_issue_pass)──> pass row
under_review ──reject (any step)──> rejected (terminal; later steps → cancelled)
any in-flight state ──fn_withdraw_application (owner)──> withdrawn (terminal; 0047)
any in-flight state ──expected_return_at passes + sweep──> expired (terminal; 0054)
any in-flight state ──fn_admin_decide_application (admin)──> approved | rejected (0055)
gate valid 'exit' recorded ──> exited; hosteller: valid 'return' ──> completed
gate valid 'exit' recorded, day-scholar/staff applicant ──> completed (one-way, 0051)
```

`withdrawn` and `expired` are both decided states (`decided_at IS NOT NULL`) and neither is
reachable from the reviewer's `fn_decide_application`: a request that never reached a decision is
still terminated, and the reason lives in its audit row (`application.cancelled`).
Emergency/expedited: submit function emits only a `hod` step.

§6 addendum (edge semantics implemented in `fn_gate_record` — decided at T-04, see D-015):
- **Exit before the window opens** → `expired` (classification covers both ends; the guard sees
  `valid_from`).
- **Late return is ALWAYS accepted** once a valid exit exists — rejecting a student who is
  *coming back* would strand them at the gate and freeze the application; strictness lives at the
  exit window, admins can revoke if ever needed.
- **Return without a recorded exit** → `staff_rejected` (manual verification; log kept, no transition).
- **A return scan only closes a hosteller's trip (0051).** For a day-scholar or staff applicant the
  pass is one-way: the valid **exit** both logs the exit and completes the application, and a later
  `return` attempt is logged `staff_rejected` (no new enum value) rather than silently completing a
  trip that never had a return. A closed one-way pass reports `exit_state = 'returned'` so `/verify`
  shows it as finished, not as a pass still waiting at the gate.
- **Approval after the window has passed is impossible (0054).** A trigger refuses any transition
  into `approved` for a gate pass once `expected_return_at <= now()`, for reviewers and admins alike;
  rejection, withdrawal and the sweep stay legal.
- **Unknown tokens/codes** → `invalid_token` with NO log row (logs reference a pass id).
- **Double decisions are serializable, not automatically impossible.** The decide guard rejects
  anything other than `submitted`/`under_review`, so a *sequential* second call fails. Two
  *concurrent* calls used to both read the same pre-decision state and both succeed (audited
  2026-12-03: two `approve` rows, both returning `approved`). `0025_workflow_row_locks.sql`
  closes the window by taking `SELECT … FOR UPDATE` on the application row before any state is
  read; the second transaction now blocks, re-reads, and fails the guard. The same lock pattern
  applies to `fn_gate_record` (a concurrent exit race previously produced two `valid` exit logs)
  and `fn_provide_info`. Partial unique indexes on `gate_verification_logs` back the gate rule
  with a hard constraint so even a future unlocked writer cannot duplicate a valid exit/return.


## 7. Migrations (applied)

| Migration | Contents | Status |
|---|---|---|
| `0001_profiles_auth.sql` | `pgcrypto`; `user_role` enum; `departments`, `profiles` (+ indexes, `touch_updated_at`); `handle_new_user` bootstrap trigger on `auth.users`; role helpers `get_user_role`/`is_admin`; `check_roll_number_available` RPC; RLS on both tables (authenticated select, profile update by self, department writes closed until admin functions) | ✅ applied — T-02 |
| `0002_profiles_policy_fix.sql` | T-02a audit hotfix: self-update scoped by column GRANTs (`full_name`/`phone`) replacing the column-open UPDATE policy (P0); case-insensitive roll unique (`lower(roll_number)`, partial); role helpers revoked from anon | ✅ applied — T-02a |
| `0003_schema_applications.sql` | remaining tables/enums/indexes/constraints: `applications`, `approval_steps`, `gate_passes`, `documents`, `approval_actions`, `notifications`, `audit_logs`, `approval_rules` | ✅ applied — T-03 |
| `0004_rls_policy_matrix.sql` | RLS enable + policies per §2 for the tables above (append-only enforcement for history tables; workflow UPDATE constraints live in the functions) | ✅ applied — T-03 |
| `0005_workflow.sql` | SECURITY DEFINER transition functions (§5) with chain-order enforcement (no bypass); `private.app_secrets` schema (D-015 QR secret); client EXECUTE labeled (fn_issue_pass/system-only) | ✅ applied — T-04 |
| `0006_triggers.sql` | pass-issuance trigger on app-status → `approved`; **absolute append-only guards** (BEFORE UPDATE/DELETE RAISE on approval_actions, gate_verification_logs, audit_logs — binds owner/definer too, grants alone cover only client roles); no remaining `updated_at` touches (0001/0003 cover every timestamped table; history tables are timeless) | ✅ applied — T-04 |
| `0007_storage_bucket.sql` | private `medical-documents` bucket (4 MiB `file_size_limit`, PDF/JPG/PNG allowlist, idempotent); **no** `storage.objects` client policies — default deny holds, service-role writes only (D-016) | ✅ applied — T-06 |
| `0008_document_cap_and_submit_id.sql` | document cap 10 MiB → 4 MiB (`byte_size` CHECK, D-016); `fn_submit_application` gains optional server-allocated `p_application_id` so uploads land on the FINAL `{application_id}/{uuid}.{ext}` path with no staging/move (five-param overload dropped; grants re-issued on the six-param identity) | ✅ applied — T-06 |
| `0009_profiles_staff_student_read.sql` | the profiles read slice that DATABASE.md §2 had planned but 0003/0004 never authored: faculty/hod SELECT on same-department **student** rows (queue identity context; staff profiles and cross-dept students stay invisible; security gains nothing; D-014 write scope untouched) | ✅ applied — T-08 |
| `0010_pass_qr_token_fn.sql` | `fn_pass_qr_token(p_pass_id)` (SECURITY DEFINER, authenticated-only): re-derives the D-015 raw token in-session, owner/admin-only, digest must round-trip `token_hash` (loud rotation error). `private` stays outside PostgREST — the fn is the sole raw-token path (D-017) | ✅ applied — T-10 |
| `0011_gate_verify_fn.sql` | `fn_gate_verify(p_token_or_code)` (SECURITY DEFINER, stable, EXECUTE to anon+authenticated): read-only classification for `/verify` + `/api/gate/verify`; anonymous callers are raw-token-only (codes are security/admin-only; explicit NULL-role guard), no log writes (D-018) | ✅ applied — T-11 |
| `0012_admin_departments.sql` | admin-only department CRUD functions (0012, T-12a): `fn_admin_create_department` / `fn_admin_update_department` / `fn_admin_delete_department`, shared `private.assert_department_fields`; audited; strict referenced-delete refusal with exact counts (no cascade) | ✅ applied — T-12a |
| `0013_admin_users.sql` | admin user directory + provisioning/role functions (T-12b): `fn_admin_list_users`, `fn_admin_create_user`, `fn_admin_update_user`, `fn_admin_record_password_reset`, shared `private.normalize_user_fields`; advisory-lock final-admin guard; self-role, pending-approver and in-flight-student guards; audited (ids/enums only) | ✅ applied — T-12b |
| `0014_audit_actor_restrict.sql` | `audit_logs.actor_id` FK `ON DELETE SET NULL` → **`ON DELETE RESTRICT`**: the 0006 append-only guard is statement-level, so the RI nulling update fired even with zero matching rows and blocked every profile delete. RESTRICT makes the invariant explicit — history-bearing users are undeletable, fresh provisioning rollbacks work | ✅ applied — T-12b |
| `0015_admin_rules.sql` | admin-only approval-rule functions (T-12c): `fn_admin_list_rules` / `fn_admin_create_rule` / `fn_admin_update_rule` / `fn_admin_delete_rule`, shared `private.assert_rule_fields`; immutable `(department, reason)` key; global defaults undeletable; audited; plus the idempotent global `other` default the seed omitted (submissions for `other` previously failed) | ✅ applied — T-12c |
| `0016_admin_analytics.sql` | read-only admin analytics + audit viewer (T-13): `fn_admin_analytics`, `fn_admin_analytics_breakdown`, `fn_admin_list_audit`, `fn_admin_audit_actors`; admin-guarded, `search_path = public`, anon-EXECUTE revoked; no writes (reads are not audited); literal action prefix, inclusive range, limit clamp 1–200 | ✅ applied — T-13 |
| `0017_step_status_cancelled.sql` | adds `cancelled` to `step_status` (KI-019): terminal marker for steps the chain never reached, distinct from an approver's `rejected`; own migration because Postgres cannot use a new enum value in the transaction that adds it | ✅ applied — T-18 |
| `0018_reject_cancels_chain.sql` | `fn_decide_application` rewritten: `reject` marks the active step `rejected` and cancels every later `pending` step (`decided_by`/`decided_at` stay NULL); backfills already-rejected applications that still carried pending steps (KI-019) | ✅ applied — T-18 |
| `0019_admin_user_security.sql` | `profiles.is_active` DEFAULT true; `fn_admin_set_user_active(p_user_id, p_active)` (last-active-admin guard, audited); `fn_admin_revoke_sessions(p_user_id)` (deletes `auth.sessions` → cascades `auth.refresh_tokens`, audited); `fn_admin_list_users` dropped/recreated to return `is_active` (KI-015, KI-016) |
| `0020_rule_for_reason.sql` | student-visible rule lookups (KI-013): `fn_rule_for_reason(p_reason)` and `fn_student_rules()` — SECURITY DEFINER, caller-scoped, department override → global, returning `requires_medical_document` + `pass_validity_hours` only (never `chain`) |
| `0021_rate_limit_and_health.sql` | shared rate limiting (KI-009): `rate_limit_buckets` (RLS on, no client policies) + `fn_rate_limit_hit(p_bucket, p_limit, p_window_seconds)` (SECURITY DEFINER, fixed-window counter, returns whether the caller is now limited); `fn_health()` readiness probe for `/api/health` | ✅ applied — T-21 |
| `0022_email_outbox.sql` | transactional email (KI-003): `email_outbox` (`pending`/`sent`/`failed`/`skipped`, `attempts`, `last_error`) mirrored from every notification insert by trigger; drained by the authenticated cron route through Resend. Never carries medical documents | ✅ applied — T-21 |
| `0023_medical_document_retention.sql` | medical-document retention (KI-008): `fn_purge_expired_medical_documents(p_retention_days, p_dry_run)` returns expired `(document_id, storage_path)` pairs ordered oldest-first, writes one audit row per document on a real run, and never touches non-terminal applications. **Superseded by `0027`** (same name, third argument added) | ✅ applied — T-21 |
| `0024_integrity_constraints.sql` | State-consistency + config validation audit fixes: `approval_steps_decision_state_check` (a `pending`/`info_requested` step carries no `decided_by`/`decided_at`; a decided step requires both), `gate_pass_applications_decided_state_check` (same rule for the application's `status`/`decided_at`), `approval_rules_chain_roles_check` (`chain` must be a non-empty jsonb array of distinct `faculty`/`hod` values — rejects `["admin"]`, `["hod","hod"]`, `[1,2]`), partial unique indexes `gate_verification_logs_one_valid_exit_idx` / `gate_verification_logs_one_valid_return_idx`; `fn_provide_info` rewritten to clear `decided_by`/`decided_at` when it reopens a step (the new CHECK requires it) and a one-shot repair of stale `pending` steps that still carried a decision | ✅ applied — T-21 audit |
| `0025_workflow_row_locks.sql` | Concurrency audit fix: `fn_decide_application` and `fn_gate_record` recreated with `SELECT … FOR UPDATE` on the application/pass row before reading workflow state, so concurrent decisions and concurrent gate scans serialize instead of double-applying; grants and behaviour unchanged. (`fn_provide_info`'s lock and clean-reopen live in `0024`, which is where its body already had to change.) | ✅ applied — T-21 audit |
| `0026_rate_limit_service_only.sql` | Closes the `0021` authorization hole: `fn_rate_limit_hit` is revoked from `public`/`anon`/`authenticated` and granted to `service_role` only. The policy (`limit`, `window`) is caller-supplied, so a client could otherwise reset its own window (`p_window_seconds = 1`) or burn another account's bucket. `lib/rate-limit.ts` is the only caller and now uses the admin client | ✅ applied — backend audit |
| `0027_retention_purge_explicit_ids.sql` | Removes the preview→purge race in `0023`: `fn_purge_expired_medical_documents(p_retention_days, p_dry_run, p_document_ids uuid[])` falls back to "all expired" when the ids array is NULL, but when given ids it is *narrowed* by the same retention predicate. The caller deletes exactly the Storage objects it previewed, so a document crossing the expiry boundary between preview and purge can no longer leave an orphaned file (PHI past policy) | ✅ applied — backend audit |
| `0028_rate_limit_prune_service_only.sql` | `fn_rate_limit_prune` was executable by `anon`/`authenticated`: `0021` revoked only the implicit `PUBLIC` grant, which does not remove Supabase's *direct* default grants on new functions. Waiting 60 s then pruning one's own bucket reset the counter — a rate-limit bypass. Revoked from `public`/`anon`, kept on `service_role` (the cron route is the only caller); also revokes the default anon grant on `fn_purge_expired_medical_documents` (its internal `is_admin()` check already blocked anon) | ✅ applied — backend audit |
| `0029_least_privilege_table_grants.sql` | Least-privilege grants (§3.1): revokes `TRUNCATE`/`REFERENCES`/`TRIGGER` (RLS does not govern `TRUNCATE`) from `anon`/`authenticated` on every `public` table and from the schema's default privileges; removes Supabase's bootstrap `INSERT`/`UPDATE`/`DELETE` on `departments` and `INSERT`/`DELETE` on `profiles`; re-asserts the 0002 column scope (`UPDATE (full_name, phone)` on `profiles`, `UPDATE (read_at)` on `notifications`). No data rewrite; every app write already went through definer functions/service role | ✅ applied — Supabase security audit |
| `0030_fk_coverage_indexes.sql` | Referencing-side indexes for the nine foreign-key columns that had no leading index (`approval_actions.actor_id`/`step_id`, `approval_steps.assigned_to`/`decided_by`, `audit_logs.actor_id`, `gate_verification_logs.gate_user_id`, `medical_documents.uploaded_by`, `notifications.application_id`, `email_outbox.notification_id`). Integrity was never at risk — every FK was already enforced — but parent deletes/updates scanned the child table, which is the account-deletion and retention path. Index-only; no grants or behaviour change | ✅ applied — db-integrity audit |
| `0031_account_deletion_guard.sql` | Turns the emergent "account with history cannot be deleted" behaviour into a stated contract: `forbid_historical_account_delete()` + `BEFORE DELETE` trigger on `profiles` raises one named, actionable error (`This account has workflow history and cannot be deleted; deactivate it instead`, hint pointing at `fn_admin_set_user_active(id, false)`) *before* any cascade runs. Freshly provisioned accounts with no history still delete (admin provisioning rollback). Append-only history and `ON DELETE RESTRICT` are unchanged | ✅ applied — db-integrity audit |
| `0032_residency_and_staff_applicants.sql` | Gate-pass eligibility policy (**eligibility widened by 0042** — both residencies may apply): `residency` enum + `profiles.residency` (CHECK `residency is null or role = 'student'`, existing students backfilled `day_scholar`); `fn_submit_application` recreated — `student` only with `residency = 'day_scholar'`, `faculty`/`hod` accepted, hosteller / unrecorded / other roles refused with distinct P0001 copy; own-scope policies renamed `*_select_applicant_own` and keyed on applicant ownership for student/faculty/HOD (applications, steps, actions, documents, passes, notifications); `profiles_select_department_staff` widened to staff applicants; `fn_pass_qr_token` + `fn_provide_info` owner checks widened; `fn_admin_create_user`/`fn_admin_update_user` gain `p_residency` (drop+recreate, default NULL, forced NULL for staff) and `fn_admin_list_users` returns `residency` | ✅ applied — T-25 |
| `0033_residency_revalidation.sql` | Continuous residency enforcement (KI-030 fix): `private.eligibility_of(role, residency)` + `private.applicant_eligibility(uuid)` are the one rule; `fn_submit_application` refactored onto it (copy unchanged); `fn_issue_pass` re-checks eligibility (approval rolls back); `fn_gate_record` revokes an ineligible **exit** and logs `revoked`; `on_profile_eligibility_changed` trigger retracts in-flight applications and unused passes on an eligible→ineligible correction. Adds `application_closed` / `pass_revoked` to the `notifications.type` CHECK | ✅ applied — T-26 |
| `0035_add_not_yet_valid_result.sql` | Adds `not_yet_valid` to `verification_result` (SM-03, KI-025): a pass scanned before its departure window opens is early, not dead. Additive enum change — no existing row or consumer changes meaning | ✅ applied — state-management QA (`QA_REPORT.md` §34.6) |
| `0036_gate_verify_not_yet_valid.sql` | `fn_gate_verify` and `fn_gate_record` return `not_yet_valid` when `now() < valid_from` and keep `expired` for a closed window; `lib/gate/results.ts` + the `/verify` presentation follow the same eight labels | ✅ applied — state-management QA |
| `0037_deactivated_accounts_denied.sql` | Closes the deactivation window: `get_user_role()` returns the role only while `profiles.is_active` is true, `private.applicant_eligibility()` reports `inactive` (delegating to `private.eligibility_of` when the residency workstream is present), `is_admin()` returns a strict boolean, and `fn_decide_application` / `fn_provide_info` / `fn_submit_application` are rewritten with fail-closed guards (`v_role is null or …` in the two approver/info functions; the shared eligibility classifier in submission — `NULL not in (…)` is `NULL` and skipped the denial). Numbers above 0033 so it is the last writer of the role oracle; `fn_gate_record` keeps its 0036 body | ✅ applied — authorization QA (`QA_REPORT.md` §33) |
| `0038_validation_hardening.sql` | Closes the twelve database-boundary inputs from the adversarial pass (KI-036): `fn_submit_application` trims/limits the explanation, refuses a NULL window and blank/invalid document metadata with product copy, rejects traversal/absolute/blank storage paths and a path owned by another application, and maps the duplicate-id race to a P0001 instead of `23505`; `fn_decide_application` treats whitespace-only remarks as absent; `fn_provide_info` refuses NULL and resumes only on a real answer. Every guard raises `P0001` with user-facing copy before any write | ✅ applied — adversarial pass (`QA_REPORT.md` §37) |
| `0039_remarks_answer_capacity.sql` | `approval_actions.remarks` CHECK widened 1000 → 2000 so a valid long answer is representable; decision remarks stay capped at 1000 inside the function (the two uses share a column but not a limit) | ✅ applied — adversarial pass |
| `0040_signup_department.sql` | S-01: anonymous `fn_public_departments()` (definer, EXECUTE to `anon`/`authenticated`) so the registration page can list departments; `handle_new_user` stores a posted `department_id`, comparing as text so malformed metadata cannot raise, and **fails closed to NULL** when it matches no row (the pre-existing recoverable state, with the existing submission message) | ✅ applied — UX S-01 |
| `0041_warden_role.sql` | Adds the `warden` value to `user_role` in its own migration — Postgres cannot use a new enum value in the transaction that adds it | ✅ applied — UX S-02 |
| `0042_hosteller_warden_chain.sql` | S-02: `approval_steps.approver_role` CHECK admits `warden`; both residencies are eligible (only an unrecorded residency or a non-applicant is refused); a hosteller's non-emergency chain becomes one `["warden"]` step (emergency keeps `["hod"]`); `fn_decide_application` lets a warden **or** the applicant's HOD decide a warden step (the department check applies only to the HOD, since the warden is campus-wide) and notifies that same scope; warden read policies on applications/steps/actions/documents honour the step | ✅ applied — UX S-02 |
| `0043_warden_rls_helper.sql` | Fixes `infinite recursion detected in policy for relation "gate_pass_applications"` after 0042: `fn_application_has_warden_step(uuid)` is a SECURITY DEFINER boolean (EXECUTE to `authenticated`) that reads `approval_steps` directly, so the warden policies no longer subquery an RLS-protected table they are themselves part of | ✅ applied — UX S-02 |
| `0044_admin_user_paging.sql` | S-15: drops and recreates `fn_admin_list_users` with `p_department_id`, `p_unassigned_department`, `p_limit` and `p_offset` (all defaulted, clamped 1–200) and a `(role, full_name, id)` order, so every account is reachable instead of the previous silent 100-row cap; adds `fn_admin_bulk_assign_department(uuid[], uuid)` — students-only, dedup, reject-empty / >1000 / unknown department / stale id / non-student **before** any write, advisory lock 730421, one audit row per changed student. The writes are collected before they are counted because a volatile function's own later statements cannot see its earlier writes | ✅ applied — UX S-15 |
| `0045_student_rules_validity.sql` | S-05: `fn_student_rules` is dropped and recreated (return type changed) with the effective rule's `pass_validity_hours` added; the signature is unchanged, so callers keep their grant and the form can compute the real pass end before submit | ✅ applied — UX S-05 |
| `0046_withdrawn_status.sql` | S-08: adds `withdrawn` to `app_status` as a terminal state distinct from `rejected` — a withdrawn request was ended by the student, a rejected one by a reviewer, and the student's history and the audit trail must keep those apart | ✅ applied — UX S-08 |
| `0047_withdraw_application.sql` | S-08: `fn_withdraw_application(uuid)` — SECURITY DEFINER, the caller's own application only, in-flight only, inside the 730421 advisory lock; sets `withdrawn` + `decided_at`, writes one `withdraw` row to `approval_actions`, and cancels any `pending`/`info_requested` step so no reviewer keeps working on an ended request | ✅ applied — UX S-08 |
| `0048_gate_recent_verifications.sql` | S-13: `fn_gate_recent_verifications(p_limit)` (clamped) returns the caller's own last gate events from `gate_verification_logs`. No new table and no policy change: the ledger stays admin-read-only and gate staff read only their own rows through the definer | ✅ applied — UX S-13 |
| `0049_ux_feedback.sql` | S-17(c): `ux_feedback` — one row per (student, application, surface) with `unique` on the triple, RLS own-row insert/update/select and admin read-only. Deliberately tiny so a student can revise an answer but cannot stuff the table | ✅ applied — UX S-17 |
| `0050_day_scholar_one_scan.sql` | Owner decision: a day scholar does not scan back in, so the request is one-way. `fn_submit_application` (body of `0042`) resolves the window **before** the guards: for a `student` with `residency = 'day_scholar'` the server fixes `expected_return_at = departure + 24 h` and ignores any supplied value; hostellers and staff applicants must still state theirs explicitly. The stored value is the pass's expiry horizon (the column is NOT NULL and the pending-expiry sweep needs it), not a return the student will scan | ✅ applied — follow-up batch |
| `0051_gate_one_scan_day_scholar.sql` | Gate half of `0050`: a valid **exit** by a day-scholar/staff applicant completes the application on the spot (no row is left `exited` waiting for a return that never happens); a `return` attempt is refused and logged `staff_rejected` rather than silently completing a trip with no return; hostellers keep exit → return → complete. `fn_gate_verify` also returns `residency` so `/verify` hides the return action and explains the one-way pass. Bodies are `0036`'s plus the two branches | ✅ applied — follow-up batch |
| `0052_withdrawn_decided_state.sql` | S-08 fix: `0046` added the status but the `0024` integrity CHECK still asserted that any status outside the three in-flight states carries `decided_at`, while `withdrawn` was in neither branch, so the first real withdrawal failed its own UPDATE (`gate_pass_applications_decided_state_check`). The constraint is replaced so the in-flight branch is `submitted, under_review, additional_info_required` with `decided_at IS NULL` and the decided branch is `approved, rejected, completed, withdrawn` with `decided_at IS NOT NULL` | ✅ applied — UX S-08 |
| `0053_expired_status.sql` | Adds `expired` to `app_status` in its own migration (Postgres will not add an enum value in a transaction that stores it). A request still waiting on a reviewer when its expected return passes is a terminal state of its own — neither the reviewer's `rejected` nor the student's `withdrawn` | ✅ applied — follow-up batch |
| `0054_overdue_applications.sql` | "Pending requests must terminate at the expected return date", in three pieces: the `0024` decided-state CHECK admits `expired`; `private.block_overdue_approval` (trigger) refuses **approval** of a request whose return time has passed while leaving rejection, withdrawal and the sweep allowed; `fn_expire_stale_applications` cancels open steps, sets `expired` + `decided_at`, notifies and audits. The sweep is cron-owned (`service_role`), advisory-locked and safe to re-run — a read never writes | ✅ applied — follow-up batch |
| `0055_admin_override.sql` | `fn_admin_decide_application(uuid, text, text)` — an explicit, audited admin decision, **not** a relaxation of `fn_decide_application` (scope/chain/role guards are unchanged for reviewers). Every open step is `cancelled`, never `approved`; approve flips the application so the `0006` trigger issues the pass; reject ends it with a reason; the timeline gains an `admin_override` action and the audit log `application.admin_override` with the prior status and closed steps. `0054`'s overdue guard still applies: an override changes who may decide, never when | ✅ applied — follow-up batch |
| `0056_attendance_relaxation.sql` | Attendance relaxation as a **column**, not a parallel table: `request_kind` enum + `request_type` (default `gate_pass`) and `coordinator_id` (NULL for gate passes, required for relaxation); `escalate` added to the action vocabulary and notification types; `fn_submit_relaxation_request` (medical document required, chosen coordinator resolved by name) and `fn_faculty_directory`; the assigned coordinator — who may teach in another department — reads the row, its documents and its history through `fn_application_assigned_to` / `fn_profile_is_assigned_applicant` (SECURITY DEFINER, the `0043` pattern, because a policy on applications that reads steps re-enters the step policies); `fn_decide_application` gains escalate; the pass pipeline ignores relaxation rows (a trigger refuses a pass). UI shipped 2026-12-11 (KI-040 resolved): the student tab and the coordinator's "Forward to HOD" surface | ✅ applied — P-03 backend |
| `supabase/seed.sql` | **synthetic** demo data only (§8) — identities incl. GoTrue-required `auth.users` shape (zero-uuid `instance_id`, provider `raw_app_meta_data`, empty token strings) + `auth.identities` rows; fixed UUIDs; every insert idempotent (`on conflict`/`where not exists`) | ✅ T-05 |

Run: `supabase db reset` (local; migrations apply on `start`/`reset`) / applied to the cloud project
by CLI push with user-provided credentials (KI-002, go-live).

### 7.1 Verification and rollback

**Clean-database replay is verified.** The full chain was replayed into an empty database
(`2026-12-03`, audit) with `npx supabase db push --db-url … --include-all --yes`: every migration
then in the repo applied in order with zero failures, `supabase_migrations.schema_migrations`
recorded one row per file, and `supabase/seed.sql` then loaded cleanly (6 profiles, 3 applications).
Re-running the integrity/RLS/privilege probes against that rebuilt database gave the same results as
the incrementally-migrated one, so the migrations are order-independent of local drift.

**Migrations `0027`–`0028` were applied incrementally, not to a clean database.** `0026` was part of
the 26/26 clean replay recorded above; `0027`/`0028` were applied with `psql -f` against the working
local database and recorded in `supabase_migrations.schema_migrations` (28 rows), then verified by
privilege/behaviour probes (see `QA_REPORT.md` §26). Both are `create or replace function` /
`revoke` / `grant` statements with no data rewrite, so a full `db reset` is expected to reproduce
them; that replay has **not** been re-run since they were added, and is part of the go-live
checklist (`docs/GO_LIVE.md`).

**Migrations `0045`–`0049` and `0052` were applied additively** to the working local database
(`npx supabase migration up --local` / `psql -f`), like `0032`–`0037`; none of them rewrites data
(`0045`/`0047`/`0048` are function bodies, `0046` adds an enum value, `0049` adds one small table,
`0052` replaces a CHECK). Each was verified by probe against the migrated database — the SQL fixtures
in `tests/fixtures/` for withdraw/feedback and rolled-back `psql` transactions for the RPCs — and the
cold `db reset` replay for them is part of the go-live checklist, not done here.

**`0052` shipped because the first withdrawal failed in practice**: the migration chain was
self-inconsistent, so the status could be set by hand but never by the workflow. That is the reason
the constraint, not the RPC, is the recorded fix.

Prefixes `0050`, `0051` and `0053`–`0056` belong to a parallel workstream (day-scholar single scan,
expired status, overdue list, admin override, attendance relaxation) and are not described here yet;
`tests/migrations.test.ts` only requires unique four-digit prefixes, so a reserved number is not a
duplicate-migration failure.

**Migrations `0030`–`0031` were applied with `psql -f` to the disposable audit sandbox and verified
there, not replayed through `db push`.** `0030` is index-only: after it ran, `public` held 46 indexes
(37 before) and every new index was valid; `\d` showed no other change. `0031` adds a function and a
`BEFORE DELETE` trigger, both present after applying. `tests/migrations.test.ts` additionally
enforces that every migration filename matches `NNNN_snake_case.sql` with a unique four-digit prefix
starting at `0001` — it checks uniqueness, format and non-emptiness, **not** strict contiguity, so a
number reserved by a parallel workstream (as `0029` is) does not fail a clean checkout. Gaps are
harmless; duplicate numbers are the real failure.

**Migrations `0032` was applied additively**, not as part of a clean replay: `npx supabase migration
up --local` ran it against the already-migrated local database (recorded as version `0032`), after
which the eligibility/RLS regression fixture passed. `0032` is `create type` + `alter table` +
`create or replace`/`drop … create` functions/policies plus a one-table backfill, so a cold
`db reset` is expected to reproduce it, but that replay is pending (go-live checklist).

**`0033` was applied the same additive way** (`npx supabase migration up --local`, version `0033`);
it is functions, a trigger, a notification CHECK replacement and `create or replace` bodies, with no
data rewrite. Its fixture (`tests/fixtures/eligibility_revalidation.sql`) passes on the migrated
database; the cold-replay check remains part of go-live.

**`0035`–`0037` were also applied additively** and were renumbered once during development: the
deactivation migration was authored as `0032` in parallel with the residency workstream, so a
duplicate four-digit prefix would have broken migration history. It now sorts last as `0037` and
`tests/migrations.test.ts` still sees unique prefixes. `0037` replaces three function bodies and
changes no table, policy or grant; it has no down script because reverting would restore the
vulnerable guards, so the correct "rollback" is fixing forward.

**The grants assumption matters.** `0001` creates tables inside the `public` schema already
provisioned by Supabase. A hand-rolled "clean" replay that only does
`drop schema public cascade; create schema public;` strips the baseline `USAGE`/default
privileges Supabase grants to `anon`, `authenticated` and `service_role`, and every client probe
then fails with `permission denied for schema public` — a reproduction artefact, not a migration
defect. Replaying via `supabase db push` (or restoring the baseline grants first) avoids it.

**There are no `down` migrations, and that is deliberate.** Supabase migrations are forward-only;
`supabase db reset` rebuilds from scratch rather than reversing. The supported rollback path is
therefore:

1. **Forward fix first.** A bad migration is corrected by a *new* numbered migration. Committed
   files are immutable — never edit or renumber one that has been applied anywhere.
2. **Point-in-time recovery for data loss.** Cloud projects restore to a timestamp through the
   Supabase dashboard (plan-dependent retention). Local recovery is `supabase db reset` + seed:
   the local stack holds no data worth preserving.
3. **Destructive statements need a documented reverse.** A `DROP COLUMN`/`DROP TABLE`/narrowing
   `CHECK` must name, in the migration header, the forward migration that would restore the shape
   and whether the dropped data is recoverable.

None of the audit fixes (`0024`–`0028`, `0030`–`0031`) are data-destructive: they add constraints
(after a one-shot repair of rows that violated them), add indexes, change function grants, and
replace function bodies that can be replaced again. To undo `0024`/`0025` in an emergency, re-apply
the previous function bodies from `0005`/`0018` and `DROP` the three `CHECK`s and two partial indexes —
all listed in the migration files. `0026`/`0028` are reverted by granting EXECUTE back to
`anon`/`authenticated` (**do not** — that re-opens the bypass); `0027` by re-applying
`0023`'s two-argument body (do **not** do that without also reverting `lib/documents/retention.ts`,
which passes the third argument).

**Short, mechanical reverses are checked into `supabase/rollback/`, and were executed once.**
`supabase db push`/`db reset` never read that directory; it is documentation and a rehearsed script,
not an automatic down path. Two exist today:

| Forward | Down script | Verified reverse |
|---|---|---|
| `0030_fk_coverage_indexes.sql` | `0030_fk_coverage_indexes_down.sql` | `DROP INDEX` the nine named indexes → `public` index count `46 → 37`, all nine names absent from `pg_indexes` → re-apply → `37 → 46` |
| `0031_account_deletion_guard.sql` | `0031_account_deletion_guard_down.sql` | `DROP TRIGGER`/`DROP FUNCTION` → deleting a seeded student fails with the raw FK error (`medical_documents_uploaded_by_fkey`) → re-apply → the named guard error with the deactivate hint returns |

Both reverse runs were executed against the disposable `pp_audit_sandbox`, and both were re-applied
afterwards. The procedure, the "never run a down file against a database that never had the forward"
warning, and the "no down script for data changes — use PITR" rule live in
`supabase/rollback/README.md`.

## 8. Seed data policy

Only clearly synthetic identities (fake roll numbers like `24FAKE0001`, placeholder names), a fake
one-page PDF/PNG "prescription" asset, and a demo rule set. **Never** real student names, roll
numbers, or medical documents. Mechanism: the file lives at `supabase/seed.sql` — the CLI seed
path that ONLY `supabase db reset` / dev seeding executes; `supabase db push` (cloud applies)
never runs it, which is why no seed migration exists. Proven: `db reset` → counts
(6 users / 3 apps / 1 issued pass / 2 gate logs / 4 notifications) → byte-identical replay keeps
every count; all five demo identities sign in via GoTrue and read their own profile
(`scripts/dev/seed-login-check.mjs`).
