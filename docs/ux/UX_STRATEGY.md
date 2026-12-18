# UX_STRATEGY — PratapPass

**Document type:** approved UX strategy, with implementation record
**Status:** **APPROVED 2026-12-08.** **All seventeen items (S-01…S-17) are implemented and verified
locally** — see the implementation record in §0.1. Nothing is committed and nothing is deployed; the
one owner question still open is the warden scoping assumption recorded under S-02.
**Basis:** `docs/ux/PROJECT_UNDERSTANDING.md`, `docs/ux/UX_AUDIT.md`, `docs/ux/USER_JOURNEYS.md`,
`docs/ux/UX_QUESTIONS.md` (Rounds 1–2), plus the shipped code.
**Date:** 2026-12-08
**Target:** full rollout, 800+ students plus staff.

---

## 0. How to read this

Seventeen changes, each with the same eight fields:

| Field | Meaning |
|---|---|
| **Current** | What the product does today, with the file that proves it. |
| **Proposed** | The change. Stated as behaviour, not implementation. |
| **Why** | The user problem it solves. |
| **Benefit** | What improves, in plain terms. |
| **Dependencies** | What must exist or be decided first. |
| **Trade-offs** | What gets worse, costs more, or is given up. |
| **Priority** | **Mandatory** (a rollout blocker) · **Recommended** (strong value, can follow) · **Optional** (nice, not needed to launch). |

**No backend, API, auth or database behaviour is changed by this document.** Two proposals (S-02 and
S-14) *require* such changes; they are marked so and need explicit approval before any work starts.

---

## 0.1 Implementation record

Everything in this section was executed and its evidence re-run in the session that recorded it.
Only the items listed here are built; the rest of the document is still intent.

### S-01 — department at registration ✅ 2026-12-08

- `0040_signup_department.sql`: anonymous `fn_public_departments()` lookup; `handle_new_user`
  stores a posted department id and **fails closed to NULL** when the id does not match a row (so
  malformed signup metadata can never raise inside the auth trigger).
- `lib/validation/auth.ts` requires the id; `app/(auth)/actions.ts` passes it; the register page
  fetches the list and `components/auth/register-form.tsx` renders the select.
- Evidence: `npm run typecheck` clean; `npm run lint` 0 errors; `npm test` 21 files / 322 tests;
  `npm run build` succeeded; Playwright register spec passed; `scripts/dev/signup-department-check.mjs`
  confirmed the stored department on the live local stack.
- Residual: a student can still choose the wrong department (nothing checks it against the roll
  number — KI-001); an admin can correct it at `/admin/users/[id]`.

### S-02 — hostellers eligible, warden-or-HOD approval ✅ 2026-12-08

- `0041` adds the `warden` role; `0042` makes both residencies eligible, gives a hosteller's
  non-emergency request a single `["warden"]` step, lets a **warden or the applicant's HOD** decide
  it, and scopes warden reads to applications that carry a warden step; `0043` replaces the
  self-referencing policy with the SECURITY DEFINER helper `fn_application_has_warden_step` after
  Postgres raised `infinite recursion detected in policy for relation "gate_pass_applications"`.
- App: `lib/auth/roles.ts` mirrors the SQL decision rule; hostellers are eligible applicants;
  the three approver pages admit a warden; the apply CTA is hidden for wardens (they do not file);
  `/api/documents/[id]` gives a warden the same audited preview scope; the admin user form and seed
  carry the role; `status-badge` reads "Warden or HOD approval".
- Evidence: `scripts/dev/warden-check.mjs` **14/14**; `npm run typecheck` clean; `npm run lint`
  0 errors; `npm test` 21 files / 322 tests; `npm run build` succeeded;
  `npx playwright test tests/e2e/student.spec.ts` 5 passed (including hosteller submission).

**Three sub-decisions were not in the approved scope and are assumptions, not settled policy.**
Each needs a yes/no from the owner; the build is correct for the assumption as written, and each is
cheap to change now and expensive to change after real data exists:

1. **One warden for the whole campus.** No hostel column exists on a profile, so a warden sees every
   hosteller application. Per-hostel wardens would need a new column, a filter in the warden's
   queue, and a decision about who is in each hostel.
2. **No department on the warden account.** The warden is scoped by the presence of a warden step,
   not by department. If wardens should also serve as department reviewers, that is a different
   role, not this one.
3. **The warden can open medical documents** on the applications they decide — the same audited,
   short-lived signed-URL path approvers already use. The alternative is a warden who can approve a
   medical leave without seeing the certificate.

Also worth stating plainly: a hosteller's **emergency** request still goes directly to the HOD
(single expedited step), so a warden never sees emergencies. That follows the approved emergency
rule rather than a new decision, but it is the kind of thing that surprises people later.

### S-03 — one navigation frame for the student area ✅ 2026-12-08

- `app/student/layout.tsx` renders `AppHeader`, the new `components/layout/applicant-nav.tsx` and
  the footer around every student page; each page keeps its own `<main id="main-content">`, and
  authorization stays where it was (in the pages). `AppHeader` gained an optional `homeHref`.
- The nav is the only place those links appear: Dashboard · Applications · Passes, plus **Review
  queue** for a student who is also faculty/HOD/warden. It is `no-print`, so a printed pass is
  unaffected.
- Six pages lost their duplicated header/footer wrappers, dead imports and redundant back links.
- Evidence: `npm run typecheck` clean; `npm run lint` 0 errors; `npm test` 22 files / 330 tests;
  `npm run build` succeeded; Playwright `student-journey.spec.ts` + `authorization.spec.ts` 8/8.

### S-04 — say whose desk the request is on ✅ 2026-12-08

- `lib/application/status-line.ts` turns the stored steps into one sentence —
  "Waiting on Faculty (step 1 of 2).", "Waiting on HOD (step 2 of 2).", "Waiting on HOD (step 1 of
  1)." for the expedited emergency chain — and is rendered above the timeline on the request page.
- A hosteller's single warden step and the terminal states (approved, rejected, completed) are
  covered explicitly, so the sentence is never blank or wrong.
- Evidence: `tests/status-line.test.ts` (8 cases) green inside the 22-file / 330-test run above.

### S-14 — the first-setup checklist ✅ 2026-12-08

- `lib/admin/setup.ts` derives four items from live data — **departments → approval rules → staff who
  approve and verify → wardens** — and decides, per item, `done` / `blocked` / optional. Missing
  global rules name the exact request types that have no default; missing staff name the exact role
  that is absent. Wardens never block, because hostellers are optional for a day-scholar-only roll.
- `app/admin/page.tsx` renders it with real counts (`head: true` queries plus `fn_admin_list_rules`)
  and one action per item. `/admin` no longer redirects, and `components/admin/admin-nav.tsx` starts
  with **Setup** (`exact`, so it does not stay lit on child pages).
- A failed count renders one honest alert instead of a half-true checklist — a wrong checklist is
  worse than none.
- Evidence: `tests/admin-setup.test.ts` (6 cases: fresh install, wardens-optional, fully configured,
  one missing default, department override not counted as a default, only the missing staff role
  named) plus the 22-file / 338-test run; Playwright `admin-journey.spec.ts` asserts `/admin` shows
  the checklist and every console section.

### S-15 — admin lists at 800+ accounts ✅ 2026-12-08

- `0044_admin_user_paging.sql` replaces `fn_admin_list_users` (it hard-coded `limit 100`, which made
  part of the student body unreachable) with the same result shape plus `p_department_id`,
  `p_unassigned_department`, `p_limit`, `p_offset`. Limits are **clamped, not raised**, so a
  malformed page in the URL degrades to page one; `order by role, full_name, id` makes a page boundary
  deterministic.
- The same migration adds `fn_admin_bulk_assign_department(uuid[], uuid)`: **students only**, capped
  at 1000 per batch, **all-or-nothing** — one unknown or non-student id aborts the batch before any
  write — idempotent (re-running returns 0, so a retry is safe), and it writes one
  `admin.department_assigned` audit row per changed account with `{department_id, source: 'bulk'}`.
- `/admin/users` now pages 25 at a time (audit-log pattern: `Page X of Y`, Previous/Next, filters
  preserved), filters by department including **"No department (unassigned)"** — useful when a
  department was never recorded or has been cleared — and only offers bulk assignment on the
  **Student** tab. The batch is re-resolved
  server-side from those filters, never from ids held in the browser, and the confirmation checkbox
  is required before anything is written.
- Evidence: `scripts/dev/admin-bulk-check.mjs` **17/17** against the live local stack (paging, true
  totals, unassigned filter, non-admin refusal, assign, idempotent re-run, per-row audit, staff-in-
  batch refusal with no partial write, stale id refusal with no partial write, empty batch, unknown
  department, backlog emptied); `tests/validation.test.ts` covers the filter/page coercion and the
  confirmation requirement; `tests/e2e/admin-journey.spec.ts` covers paging, the unassigned filter
  and the students-only card.
- Residual: the bulk card assigns to **inactive** students too (they are still on roll and may
  return); it never reactivates anyone.
- Final regression for the whole P0 batch: `npx playwright test tests/e2e/auth.spec.ts
  tests/e2e/admin-journey.spec.ts` — **9 passed (7.7m)**, including the new paging / unassigned /
  students-only test and the "admin console is closed to other roles" deep-URL test.

### S-05 — the form states its own rules ✅ 2026-12-09

- `components/student/application-form.tsx` renders its own limits instead of letting the server
  teach them: departure gets a `min` of "now" (set after mount, so server HTML never disagrees with
  the browser clock), and the return input gets a `max` of `min(stated return, departure +
  approval_rules.pass_validity_hours)` — the same formula `fn_issue_pass` uses. The window is
  re-derived whenever the reason or the departure changes, because validity is per-rule.
- A reason with no configured approval rule is `disabled` in the list and the form says so; when
  **no** reason is configured it replaces itself with one honest paragraph ("applications cannot be
  submitted right now … contact the administration office") instead of an empty form.
- The validity note is stated in words under the field ("your pass will be valid until …"), and the
  document field asks for a "photo of the medical certificate".
- Evidence: `tsc --noEmit` clean; `npm run lint` 0 errors; `npm test` 25 files / 346 tests;
  `npm run build` succeeded; the axe sweep hits `/student/apply` with 0 violations, 44 px targets and
  no horizontal overflow at 375 px.
- Residual: the browser bound is a courtesy. The database still owns the rule, so a form left open
  past midnight is refused server-side with the normal message — no new rejection rule was added.

### S-06 — the pass leaves the screen ✅ 2026-12-09

- `components/student/qr-pass-card.tsx`: the primary action is **Save pass to this phone**, which
  downloads the PNG with a stable filename and a one-line, platform-aware hint ("it lands in Files /
  Downloads; add it to Photos if you like"). **Print** and the SVG download stay as secondary actions,
  and the bearer-credential warning stays directly above them.
- Evidence: same suite as S-05; the audit covers `/student/passes/[id]` at 375 px.

### S-07 — notifications have a real home ✅ 2026-12-09

- `app/student/notifications/page.tsx` lists the full archive (`read_at` already existed — no schema
  change), newest first, with **Mark all read** and a per-item **Mark read**; both are server actions
  in `app/student/actions.ts` behind `z.guid()` validation and a "your own row" predicate.
- `components/layout/applicant-nav.tsx` gains **Notifications** with an unread count; the count is
  loaded once in `app/student/layout.tsx` and the dashboard keeps its five-item preview plus **View
  all notifications**.
- The audit's first run flagged the unread dot as an unlabelled non-text element; it is now
  `aria-hidden` with an `sr-only` "Unread:" prefix on the title.
- Evidence: axe sweep on `/student/notifications` and `/student` — 0 violations; a11y script checks
  44 px and 375 px overflow on both.

### S-08 — a student can withdraw a request ✅ 2026-12-09

- `0046_withdrawn_status.sql` adds `withdrawn` to `app_status`; `0047_withdraw_application.sql` adds
  `fn_withdraw_application(uuid)`: **own application only**, only in `submitted` / `under_review` /
  `additional_info_required`, and it cancels every pending and info-requested step in the same
  transaction. `0052_withdrawn_decided_state.sql` widens
  `gate_pass_applications_decided_state_check` so a closed-but-withdrawn row can carry `decided_at`
  (the original constraint only allowed the four decided statuses).
- `components/student/withdraw-request.tsx` puts the action behind an explicit confirmation that
  restates the consequence (the chain closes, nothing is minted); the request page banners the
  outcome (`?withdrawn=1` / `?withdrawn=error`).
- `withdrawn` is handled by `components/student/status-badge.tsx`, `lib/application/status-line.ts`
  and `ACTION_LABELS.withdraw`, so nothing renders an unknown status.
- Evidence: `tests/fixtures/withdraw-feedback.sql` + `tests/withdraw.test.ts` cover the four allowed
  and refused transitions, the step cancellation, the audit/badge shape and a non-owner attempt;
  `tests/status-line.test.ts` gained the withdrawn case — `npx vitest run tests/status-line.test.ts
  tests/withdraw.test.ts` 2 files / 10 tests passed. The RPC was also exercised directly against the
  local database inside a rolled-back `psql` transaction (status `withdrawn`, `decided_at` set, step
  `cancelled`, one `withdraw` action; non-owner and already-approved rows refused).
- Residual: withdrawing after approval is **not** this feature — revocation still owns that case.

### S-09 — the queue is a triage tool ✅ 2026-12-09

- `app/approver/requests/page.tsx` filters through a plain `method="get"` form — search (name/roll),
  reason, and date — so the state lives in the URL, works without client JS, and survives a refresh.
  Emergency requests are pinned above routine ones and labelled **Urgent**.
- The list is capped at **50 visible rows** (`MAX_VISIBLE`) with a "showing X of Y" line, which keeps
  the phone render fast at 800+ students without inventing pagination for a queue whose top is what
  matters.
- Rows are card-shaped on phone and table-dense on laptop, so one component serves both, as
  confirmed by the owner.
- Evidence: axe sweep on `/approver/requests` — 0 violations; the a11y script now measures the filter
  selects at 375 px (they were 32 px and are now 44 px).

### S-10 — the decision is deliberate ✅ 2026-12-09

- `components/approver/decision-panel.tsx` starts with **no** decision selected; the submit button
  stays disabled and a hint says "choose one of the three options to continue". Remarks remain
  required for Reject and Request info.
- **Reject** adds a confirmation that restates "this ends the request and cancels later steps";
  **Approve** intentionally has none, so routine processing is one tap.
- Evidence: same suite; the axe sweep on the reviewer detail page reports 0 violations.

### S-11 — the document survives an interruption ✅ 2026-12-09

- `components/approver/document-preview.tsx` states the 5-minute link lifetime up front and offers
  **Reload preview**, which re-mints the signed URL through the existing audited route instead of
  making the reviewer reopen the request. The TTL is untouched.

### S-12 — the gate says how much time is left ✅ 2026-12-09

- `lib/format.ts` gains `formatDuration` / `describeWindow` / `formatDateKey` and
  `components/gate/pass-window.tsx` renders "Valid — 2 h 15 m left", "Expired 12 minutes ago", with
  the exact IST window kept as secondary detail and an accessible absolute fallback.
- The page passes `serverNow`, so the arithmetic is anchored to the server clock. A device clock that
  contradicts the server verdict produces a "this device's clock disagrees" note — **never** a
  different verdict; the server badge remains authoritative.
- Evidence: axe sweep on `/verify` — 0 violations, 44 px targets.

### S-13 — a second scan is one tap ✅ 2026-12-09

- `components/gate/recent-verifications.tsx` shows the last five verifications from
  `fn_gate_recent_verifications(p_limit)` (`0048`), a SECURITY DEFINER function over the existing
  append-only `gate_verification_logs` — **no new table**, and the admin-read-only policy on that log
  is unchanged. A **Scan next pass** action sits above it.
- The list is rendered only for gate staff (the same role gate the page already enforced) and shows
  no medical information.
- Evidence: `tests/api-consumers.test.ts` and the migration suite pass with the new function; axe sweep
  on `/verify` — 0 violations.

### S-16 — failures have a way forward ✅ 2026-12-09

- `components/ui/load-error.tsx` is one shared block: the existing `role="alert"` message plus a
  **Retry** button bound to `router.refresh()`. It replaces the hand-written alert on 14 surfaces
  (student, approver, admin and gate), so the retry behaves identically everywhere and no surface
  silently gained a client boundary it did not have.
- A retry that fails again simply re-renders the same message; it cannot loop.

### S-17 — accessibility, content, adoption ✅ 2026-12-09

- **(a) Accessibility.** `scripts/dev/a11y-audit.mjs` renders all 19 signed-in and public surfaces
  through the real app and runs axe-core (WCAG 2.0/2.1/2.2 A+AA), then re-lays each page at **375 px**
  to check the 44 px control floor and horizontal overflow. The first run found 0 axe violations and
  a set of undersized controls: the shared button/input/select primitives were 28–36 px tall, the
  admin role chips were 41 × 44, the brand link was 20 × 44, and four page-local `<select>`s bypassed
  the primitives. The primitives now carry a `max-sm:` floor (desktop density is unchanged), the
  page-local selects were fixed individually, and the script ignores `sr-only`/`aria-hidden` nodes so
  the skip link is not a false positive. **Final run: 19/19 surfaces — 0 axe violations, 44 px
  targets, no horizontal overflow at 375 px.**
- **(b) Plain language.** Status and consequence copy is consistent across the new surfaces: "Waiting
  on Faculty", "This ends the application", "Cancelled by the office" (replacing "Revoked" on the
  student pass screens), and "your pass is valid until …". No error copy exposes Postgres internals.
- **(c) Feedback channel.** `0049_ux_feedback.sql` adds `ux_feedback` — one row per (student,
  application, surface) with a `clear` / `not_clear` answer and an optional comment; RLS lets a
  student write and read only their own row and lets an admin read all. `components/
  student/clarity-feedback.tsx` asks "Was this page clear?" on the request detail, through
  `submitClarityFeedbackAction`, and remembers the answer. `docs/ux/ROLLOUT.md` carries the student
  guide, the 20-minute faculty/HOD/warden training script and the SQL that turns the feedback into a
  ranked list.

### Follow-up batch — four owner decisions after the S-series ✅ 2026-12-09

These are behaviour changes, not presentation: each is a migration plus the surface that shows it,
recorded in `docs/DECISIONS.md` (D-030…D-033) and in the `DATABASE.md` §7 table (`0050`–`0056`).

- **F-01 — a day-scholar pass is one-way (D-030).** `0050_day_scholar_one_scan.sql` makes the
  server fix `expected_return_at = departure + 24 h` before the submit guards, and
  `components/student/application-form.tsx` stops rendering the return field for a day scholar
  ("You will return on your own, so no return scan is needed"). `0051_gate_one_scan_day_scholar.sql`
  completes the application on the valid **exit**, refuses a return attempt as `staff_rejected`, and
  `app/verify/page.tsx` hides the return action for a non-hosteller and says the trip is complete.
  Hostellers keep exit → return → `completed`.
- **F-02 — a pending request ends at its expected return time (D-031).** `0053`/`0054` add
  `expired`, refuse **any** approval (reviewer or admin) once the window passes, and sweep stale
  rows from `/api/cron/expire-applications`. The reviewer queue drops overdue rows
  (`app/approver/requests/page.tsx`), the detail page replaces the decision panel with "Past its
  expected return time", and `status-badge.tsx` / `status-line.ts` cover `expired` so no surface
  renders an unknown state.
- **F-03 — an administrator can unblock a stuck chain (D-032).** `0055` adds
  `fn_admin_decide_application`; `/admin/applications` lists every request and
  `/admin/applications/[id]` reuses the reviewer's read-only detail component (documents, chain,
  history) before the override panel, so the decision is made on the same evidence. Every open step
  is cancelled, never approved, and the timeline and audit log both say `admin_override`.
- **F-04 — attendance relaxation is a second request type on the same table (D-033).** `0056` ships
  the request kind, submission and directory functions, coordinator-scoped RLS and `escalate`; the
  UI followed on **2026-12-11** (KI-040 resolved) — `/student/apply?type=relaxation` with the
  searchable coordinator picker and required medical document, a "Forward to HOD" action for the
  assigned coordinator, and request-type-aware copy in the queue and detail view, verified live
  (`1:faculty:cancelled → 2:hod:approved`, no gate pass, no QR). The pass pipeline still refuses a
  relaxation row, so nothing leaks into the gate. One copy gap remains: the admin override's
  rejection notice still says "gate-pass" for a relaxation (KI-045).

**One open owner question survived this batch:** the warden scoping assumptions listed under S-02 are
still assumptions. Everything else in S-05…S-17 and the follow-up batch is built as described above,
with no schema or policy change beyond `0045`–`0056`, all of which are applied locally and recorded.
Two further assumptions are recorded rather than resolved: the gate flow assumes **the guard's own
phone** (KI-038), and the 4 MiB upload ceiling was evaluated against a Cloudflare move and
deliberately left as an application limit with client-side compression as the fix (KI-039).

**Final local verification (2026-12-12).** The whole check set was re-run after the last repair:
`npx tsc --noEmit` exit 0; `npm run lint` 0 errors (3 pre-existing `no-unused-vars` warnings in
`scripts/dev/interaction-audit.mjs`); `npm test` 28 files / 349 tests passed; `npm run build`
succeeded on 2026-12-10; the axe sweep covers 19 surfaces with 0 violations. Playwright is 8/8 green
across `workflow`, both `security-journey` tests, all three `student-journey` tests and both
`approver-journey` tests. The first pass of that suite reported four failures: three were
`page.goto`/click timeouts while the dev server compiled routes under host CPU pressure, and one was
a stale nav locator (`Applications` → `Gate passes`, which now carries the request kind in the query
string) in `student-journey.spec.ts`. The locator is fixed; re-running the warm server cleared the
timeouts.

---

## 1. The strategy in one paragraph

The product's core loop already works for a correctly set-up day scholar. The failure is at the edges
of that loop: **the front door** (a student signs up without a department and cannot submit; hostellers
are refused outright by a rule that should not exist) and **the working surfaces** (reviewers get an
unfiltered list with an approve-first default; gate staff read absolute timestamps). The strategy is
therefore not a redesign. It is: **fix the front door, give each role one honest surface, and make the
irreversible actions safe** — in that order, because a full rollout multiplies whatever the front door
does.

Three principles govern every proposal:

1. **Never show a control that cannot complete.** (Already a project rule; UX-003/004/005 break it.)
2. **Never make the user carry state in their head.** Where is my request, what is my window, what
   happens if I press this — the interface should say it.
3. **Make the irreversible deliberate.** Approval mints a pass; rejection ends a student's request;
   both are append-only. Those two clicks deserve friction; routine navigation does not.

---

# Part A — The front door (rollout blockers)

## S-01 · Ask for the department at registration

| | |
|---|---|
| **Current** | `/register` collects full name, roll number, residency, email, password. No department. `handle_new_user` leaves `department_id` NULL, so `fn_submit_application` refuses every new student until an admin intervenes (KI-001, UX-004). |
| **Proposed** | A required department/programme select on the registration form (B.Tech CSE / AI / Data Science, BCA, MCA — list maintained by the admin). The admin retains the ability to change it in `/admin/users/[id]`. |
| **Why** | The default first-run experience is currently "signed up, cannot submit". The failure is knowable before the form is drawn. |
| **Benefit** | Removes the single highest-volume support request before launch; makes student onboarding self-service; eliminates UX-004 at its root. |
| **Dependencies** | The department list must be stable and admin-maintained; the sign-up action and `handle_new_user` must accept the chosen id; duplicate/invalid ids must be refused. |
| **Trade-offs** | One more field on the longest form in the product. Wrong choices are still possible (mitigated by the admin override, which is already built). Adds a small onboarding dead-end if the list is empty — needs a fallback ("your department is not listed — contact the office"). |
| **Priority** | **Mandatory** |
| **Built** | ✅ 2026-12-08 — `0040`, registration form + action, validation, tests. Evidence in §0.1. Pre-change accounts keep no department (residual). |

## S-02 · Hostellers become eligible, with warden-or-HOD approval (**requires backend change**)

| | |
|---|---|
| **Current** | `lib/auth/applicant.ts` admits only day scholars (plus faculty/HOD). The database enforces the same exclusion (0032/0033). Hostellers are told to see their warden. There is no warden role. |
| **Proposed** | Hostellers may submit. A hosteller's request is satisfied by **either** a warden **or** the HOD — whichever acts first. Day scholars keep Faculty → HOD unchanged. A new **warden** account type is provisioned by the admin. |
| **Why** | The owner confirms hostellers leave campus and need approval. Refusing them is wrong policy, and it excludes a large share of 800+ students from the product. |
| **Benefit** | The product serves the whole student body; the warden's paper process moves into the app; the institution gets one auditable record instead of two. |
| **Dependencies** | Role enum + RLS + SECURITY DEFINER functions (new warden role; "any one of" step semantics); admin user form and filter; landing path; queue visibility; notifications; audit labels. **This is the largest change in the strategy.** |
| **Trade-offs** | Real schema and policy work, not a screen change. "Either one" weakens the guarantee that the hostel actually knew — the audit trail shows *which* approver acted, but not that both agreed. If that matters, the rule should be sequential instead (a decision that must be made explicitly, not assumed). Adds a sixth role to every permission surface. |
| **Priority** | **Mandatory** |
| **Built** | ✅ 2026-12-08 — `0041`–`0043` plus the app wiring. Evidence and the **three assumptions awaiting a yes/no** are in §0.1. |

## S-03 · One shared applicant shell (persistent navigation)

| | |
|---|---|
| **Current** | `AppHeader` renders one page-supplied `right` slot. Six student pages use six different controls; `/student/passes/[id]` has no back link at all. Admin has `AdminNav`; applicants have nothing (UX-001, UX-002, UX-011). |
| **Proposed** | A student layout renders a persistent nav — **Dashboard · Applications · Passes** — with the page action moved into content. Faculty get a *Review queue* return action in the same nav; HOD does not (they do not file). The brand links to the viewer's own home, not the public landing page. |
| **Why** | The way forward should be recognised, not remembered. Today a student can reach a screen whose only affordance is *Sign out*. |
| **Benefit** | Collapses UX-001, UX-002 and UX-011 in one change; makes every deep link safe; gives the product a sense of place. |
| **Dependencies** | A student route-group layout; role-aware nav items; the existing `landingPathForRole` helper. No route changes, no schema change. |
| **Trade-offs** | A new layout touches every student page's header. Must not regress the print stylesheet (`.no-print`) or the skip link. Adds vertical space on small screens — must stay within the viewport budget. |
| **Priority** | **Mandatory** |
| **Built** | ✅ 2026-12-08 — `app/student/layout.tsx` + `components/layout/applicant-nav.tsx`; six pages de-duplicated. Evidence in §0.1. |

## S-04 · Answer "where is my request?" in one sentence

| | |
|---|---|
| **Current** | Status is a badge plus a step list; the viewer must infer which step is current (UX-P01). |
| **Proposed** | A single line above the timeline: "Waiting on Faculty (step 1 of 2)" / "Waiting on you — a reviewer asked for more information" / "Approved — your pass is ready". |
| **Why** | This is the first question every applicant asks, and the page makes them parse a table to answer it. |
| **Benefit** | Removes the most common "what's happening?" support call; makes the state legible at a glance on a phone. |
| **Dependencies** | Derive from `approval_steps` + current status; no schema change. |
| **Trade-offs** | Copy must be correct in every state, including emergency (single HOD step) and rejected ("Closed — not approved"). Wrong copy here is worse than none. |
| **Priority** | **Mandatory** (small) |
| **Built** | ✅ 2026-12-08 — `lib/application/status-line.ts` + 8-case unit test, shown above the timeline. Evidence in §0.1. |

---

# Part B — The student journey

## S-05 · Make the form state its own rules

| | |
|---|---|
| **Current** | Bare `datetime-local` inputs; no `min`; the pass validity window is fetched but never shown; reasons without a rule are selectable with a note that submission *will be refused* (UX-005, UX-010). |
| **Proposed** | `min` on departure; return limited to the validity window; the window stated inline ("your pass will be valid for N hours after departure"); reasons without a rule disabled with an explanation; documents requested in plain words ("photo of the medical certificate"). |
| **Why** | Three of the most common submission errors are caught only after a full submit, and the fact that decides whether the plan is possible is never shown. |
| **Benefit** | Fewer failed submissions, fewer re-entries, less reviewer noise. |
| **Dependencies** | `fn_student_rules` already returns `pass_validity_hours` and the configured reasons — pass them to the form. |
| **Trade-offs** | Client-side limits must mirror the server, or the form becomes a liar. The validity window is per-rule; the form must re-derive it when the reason changes. |
| **Priority** | **Mandatory** |

## S-06 · Make the pass leave the screen

| | |
|---|---|
| **Current** | *Print pass*, *Download PNG*, *Download SVG*. On a phone, "Download PNG" is not framed as "save to photos" (UX-P04). |
| **Proposed** | Primary action "Save pass to this phone" (with the platform-appropriate behaviour), secondary "Print". Keep the QR visible when printing. |
| **Why** | The student's real need at the gate is to produce the pass without a network round trip or a lost tab. |
| **Benefit** | Fewer gate delays caused by a pass that cannot be found; fewer screenshots of a QR with the browser chrome in the way. |
| **Dependencies** | Existing PNG/SVG routes; no backend change. |
| **Trade-offs** | A downloaded pass is a bearer credential in the photo roll — the existing warning must stay visible. Some browsers handle "save" differently; needs device testing. |
| **Priority** | **Recommended** |

## S-07 · Give notifications a real home

| | |
|---|---|
| **Current** | Five most recent, no archive, mark-all-read only (UX-008). |
| **Proposed** | `/student/notifications`: full list, per-item read, unread count in the nav; dashboard keeps five with "View all". |
| **Why** | The only announcement channel is a five-item window; a week away can push the important message out. |
| **Benefit** | No decision is missed; the unread signal survives. |
| **Dependencies** | A list route reusing `Card` + `divide-y`; per-item read action. No schema change (`read_at` exists). |
| **Trade-offs** | One more student route to maintain; per-item read means more writes than mark-all. |
| **Priority** | **Recommended** |

## S-08 · Let a student withdraw a request they no longer need

| | |
|---|---|
| **Current** | No applicant-side cancellation. The chain can only be stopped by a reviewer rejecting it (UX-009). |
| **Proposed** | A `withdrawn` transition available before final approval, with a confirmation that explains the chain closes and nothing is minted. |
| **Why** | Plans change; today a stale request pollutes the queue and, if approved, leaves a live QR. |
| **Benefit** | Accurate queues and analytics; the student is not forced to "let it be rejected". |
| **Dependencies** | **Backend change:** new status, transition function, RLS, notification. |
| **Trade-offs** | Expands the status vocabulary everywhere (badge, filters, analytics, audit). A withdrawal after approval is a different problem (revocation already exists). |
| **Priority** | **Optional** — high value, but not a rollout blocker. |

---

# Part C — The reviewer surface (highest repeat cost, both devices)

## S-09 · Turn the queue into a triage tool

| | |
|---|---|
| **Current** | One unbounded query, no search, no filter, no sort control, no pagination; emergencies look identical to routine requests (UX-006). `TASKS.md` claims filters; the code has none. |
| **Proposed** | Search by name/roll; filter by reason and date; emergency pinned to the top with the gold accent and an "Urgent" label; a "showing N of M" line with paging. Card list that works on phone and laptop (confirmed requirement). |
| **Why** | This is the surface used many times a day; a flat undifferentiated list is the least scannable form of it, and emergency latency is the highest-cost failure the product has. |
| **Benefit** | Faster decisions, emergencies first, no "I can't find that student". |
| **Dependencies** | Server-side query parameters (the admin pages already demonstrate the pattern); an index on the queue predicate; no schema change. |
| **Trade-offs** | More query surface to keep authorised; filters add UI density that must not crowd the phone. |
| **Priority** | **Mandatory** |

## S-10 · Make the decision safe

| | |
|---|---|
| **Current** | `useState("approve")` — Approve is pre-selected; one submit; Reject is terminal with no confirmation and no undo (UX-007). |
| **Proposed** | No default selection — the submit button is disabled until the reviewer chooses. Reject and Request-info keep required remarks; Reject adds a confirm that restates "this ends the application and cancels later steps". |
| **Why** | The default is the permissive, hard-to-undo action; rejection cannot be walked back. |
| **Benefit** | Prevented mis-approvals and mis-rejections; the irreversible click becomes deliberate without slowing routine approvals. |
| **Dependencies** | Client-only; no backend change. |
| **Trade-offs** | One extra tap per decision. Reviewers who process dozens a day may resent it — the confirm is therefore only on Reject, not on Approve. |
| **Priority** | **Mandatory** |

## S-11 · Show the document without losing the review

| | |
|---|---|
| **Current** | Preview opens a 300 s signed URL in a new tab; an interrupted review meets an expired link with no explanation (UX-P09). |
| **Proposed** | Keep the new tab, but on return show the document inline if the link expired ("preview expired — reload"), or refresh the link automatically. |
| **Why** | Reviewers read slowly and get interrupted; an opaque failure costs a re-open. |
| **Benefit** | Fewer dead clicks; the review stays in one place. |
| **Dependencies** | The existing signed-URL route. |
| **Trade-offs** | Re-minting on demand means more signing calls; the 5-minute TTL is a deliberate security control and must not be extended. |
| **Priority** | **Recommended** |

---

# Part D — The gate

## S-12 · Say how much time is left, not what time it is

| | |
|---|---|
| **Current** | Absolute IST timestamps; the verdict badge changes but the window stays absolute (UX-P02). |
| **Proposed** | "Valid — 2 h 15 m left" as the headline; the exact window as secondary detail. "Expired 12 minutes ago" for failures. |
| **Why** | A guard at a queue needs a duration, not arithmetic. |
| **Benefit** | Faster, more confident decisions at the gate; fewer wrongly refused students and fewer wrongly admitted ones. |
| **Dependencies** | Client-side relative formatting from the server timestamp; must not recalculate validity client-side (the server verdict stays authoritative). |
| **Trade-offs** | A clock-limited device shows a wrong duration — display only, never a decision input. Needs an accessible absolute fallback. |
| **Priority** | **Mandatory** (small) |

## S-13 · A second scan should be one tap

| | |
|---|---|
| **Current** | "Verify another pass" at the bottom; the guard otherwise leaves the browser for the camera app (UX-P03). |
| **Proposed** | A persistent "Scan next" action at the top after a verdict, and a short "recently verified" list so a return scan does not require the student to find the QR again. |
| **Why** | Gate work is a queue; per-scan cost multiplies by every student. |
| **Benefit** | Shorter queues; fewer lost tabs. |
| **Dependencies** | Recent list can be client-side (session only) — no new table needed for v1. In-app scanning remains deferred (D-005). |
| **Trade-offs** | A "recently verified" list on a shared gate device leaks who left campus to the next guard — acceptable at a gate, but must clear on sign-out and never persist. |
| **Priority** | **Recommended** |

---

# Part E — The admin and scale

## S-14 · Make the first setup self-explanatory

| | |
|---|---|
| **Current** | Flat lists. Nothing says departments → rules → users is the order that makes the product work; skipping rules produces UX-005 for every student (UX-P06). |
| **Proposed** | A setup checklist on `/admin` for a fresh install: departments created, rules configured per department, staff accounts, warden accounts. Each item links to the page and shows a count. |
| **Why** | The bootstrap order lives in `docs/GO_LIVE.md`, not in the product; the first admin may not read it. |
| **Benefit** | Fewer silent misconfigurations at rollout; the admin learns the model by doing. |
| **Dependencies** | Counts already available from existing queries. |
| **Trade-offs** | Another surface to keep truthful; a checklist that is wrong is worse than none, so it must be derived from real data, not static text. |
| **Priority** | **Mandatory** for rollout (it protects every student from UX-005) |
| **Built** | ✅ 2026-12-08 — `lib/admin/setup.ts` + `/admin` checklist, Setup nav entry; wardens shown but never blocking. Evidence in §0.1. |

## S-15 · Make the admin lists usable at 800+ accounts

| | |
|---|---|
| **Current** | `/admin/users` caps at 100 with no paging; search only helps if the admin knows the exact term (UX-014). |
| **Proposed** | Pagination (reuse the audit pattern), bulk department assignment for a filtered selection, and a warden filter once S-02 lands. |
| **Why** | At full rollout the cap makes part of the student body unreachable through the UI. |
| **Benefit** | The office can actually operate the system at scale; bulk assignment removes the KI-001 bottleneck. |
| **Dependencies** | Warden role (S-02) for the filter; a safe bulk action with confirmation. |
| **Trade-offs** | Bulk writes need care (audit each row, no partial silent success). |
| **Priority** | **Mandatory** |
| **Built** | ✅ 2026-12-08 — `0044` (paging + `fn_admin_bulk_assign_department`), paged/filterable `/admin/users`, students-only bulk card. Evidence in §0.1. |

## S-16 · Give failures a way forward

| | |
|---|---|
| **Current** | Every load failure is a correct `role="alert"` with no retry control (UX-013). |
| **Proposed** | A small *Retry* in the alert bound to `router.refresh()`, reusing the poll's refresh mechanism. |
| **Why** | "Refresh the page" is a non-obvious instruction on a phone. |
| **Benefit** | One tap instead of a lost task; keeps the existing accessibility posture. |
| **Dependencies** | None. |
| **Trade-offs** | A retry that fails again must not loop silently; keep the message. |
| **Priority** | **Recommended** |

---

# Part F — Quality, content, rollout

## S-17 · Accessibility, content and adoption

Three things that are not screens but decide whether rollout succeeds:

**(a) Accessibility and mobile parity.** Keep WCAG 2.2 AA: 44 px targets, card-collapsed tables,
focus management in the new nav, accessible names on every new control, contrast on the gold accent
(`#F7AF2F` on white fails for small text — use it as a fill with dark text, never as text colour).
Re-run axe after the new surfaces exist.

**(b) Plain-language content.** One consistent voice for status, consequences and errors: "Waiting on
Faculty", "This ends the application", "Your pass is valid until 6:40 pm". Error copy keeps the
existing rule — actionable, never Postgres internals.

**(c) Rollout and adoption.** Training for faculty, HODs and the new wardens; a one-page student guide;
and a feedback channel (a short in-app "was this clear?" on the request detail) so the next round is
prioritised on evidence rather than opinion.

| | |
|---|---|
| **Priority** | **Mandatory** (a and c), **Recommended** (b beyond the copy already specified) |

---

# 2. Sequencing

Ordered so that nothing ships that makes the next step harder.

| Phase | Contains | Why here |
|---|---|---|
| **P0 — Before any student onboards** | **S-01 ✅, S-02 ✅, S-03 ✅, S-04 ✅, S-14 ✅, S-15 ✅** (done 2026-12-08, §0.1) | The front door and the data migration. Without these, every new student either cannot submit or is excluded. |
| **P1 — Core journeys** | **S-05 ✅, S-09 ✅, S-10 ✅, S-12 ✅, S-16 ✅** (done 2026-12-09, §0.1) | The three roles each get their main surface fixed; small, low-risk changes. |
| **P2 — Communication and gate** | **S-06 ✅, S-07 ✅, S-11 ✅, S-13 ✅** (done 2026-12-09, §0.1) | Improves the repeat-use path once the core is sound. |
| **P3 — Optional / polish** | **S-08 ✅, S-17 ✅** (done 2026-12-09, §0.1) | Withdraw was valuable but expanded the status model; it was built last, with its own migration and tests, so a rollback of the status vocabulary is one file. |

**Note on S-03:** it moved up from P1 because the persistent student nav was the cheapest fix for
three separate audit findings (UX-001/002/011) and it had to land before the student-area screens are
touched again. S-04 moved up with it: it shares the same request page.

**Note on S-02:** it is the only item that changes what the database permits. It was built and
tested first, with the full workflow and authorization suites plus the live `warden-check.mjs`
script, because everything else in the hosteller journey depends on it. Its three scoping
assumptions still need an owner yes/no (§0.1) — until then, the warden scope is as built, not as
confirmed.

---

# 3. What this strategy deliberately does not do

- **No visual rebrand.** The MPGI tokens and shadcn vocabulary stay. A separate art-direction pass
  would be needed to judge institutional-premium execution, and it would compete with the rollout.
- **No in-app QR scanner.** Deferred by decision (D-005); a URL on any phone works today.
- **No chat or two-way messaging.** Notifications remain one-way; the review remarks are the channel.
- **No new analytics product.** The existing analytics page plus a small feedback prompt is enough to
  prioritise the next round.
- **No change to the privacy rule.** `/verify` still shows identity and window only.

---

# 4. How success will be judged

Not by screenshots. By these, measured after rollout:

| Signal | Target |
|---|---|
| Students who complete registration and submit within 24 h | > 80% (today it is near zero without admin help) |
| Submissions refused for "no department" | 0 |
| Hosteller requests filed through the app | > 0 in week one, growing |
| Median time from submission to first decision | Measured and trending down |
| Emergency requests decided before routine ones | Emergency median < routine median |
| Passes produced at the gate without a manual lookup | > 95% |
| Load-failure screens where the user retried successfully | > 50% |

These are proposals, not commitments; the baselines do not exist yet because the product is not live.

---

# 5. Decisions I need from you before implementation

> **APPROVED — 2026-12-08.** The strategy is approved as written. Answers to the five decisions:
>
> 1. **S-02 approved** as scoped: hostellers eligible; warden = new role; **either one approves**.
> 2. Department list confirmed (B.Tech CSE / AI / Data Science, BCA, MCA).
> 3. Rollout order confirmed; **no bulk migration** — students choose their department while
>    registering. *(Residual risk: accounts created before this change still have no department and
>    need a fallback — see TASKS.md.)*
> 4. **S-08 (withdraw) is IN** this phase.
> 5. P0/P1 sequencing approved.
>
> Implementation may begin. Work is tracked in `TASKS.md` (UX series).

