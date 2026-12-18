# UX_AUDIT — PratapPass

**Document type:** UX audit of the shipped interface (read-only; no code changed)
**Method:** source inspection of every page, component, server action and validation boundary, cross-
referenced with `FEATURE_INVENTORY.md`, `KNOWN_ISSUES.md`, `DESIGN_SYSTEM.md`
**Date:** 2026-12-08

## How to read this file

Every finding carries a **confidence** label:

| Label | Meaning |
|---|---|
| **Verified** | The behaviour is visible in the code at the cited file. I am asserting what the system does, not what users feel. |
| **Potential** | The code supports the reading, but whether it actually harms users depends on facts I have not observed (device mix, volume, reviewer habits). Needs validation. |
| **Assumption** | A belief about users, not about code. Listed in `PROJECT_UNDERSTANDING.md` §9. |

**Severity** is about user impact, not engineering effort:

| Level | Definition |
|---|---|
| **S1 Critical** | A whole role cannot complete its core job. |
| **S2 High** | A meaningful cohort abandons, loops, or takes an irreversible wrong action. |
| **S3 Medium** | Repeated friction, rework, or confusion that costs time but does not stop the task. |
| **S4 Low** | Polish; noticed only on close inspection. |

**No user research has been conducted.** Nothing below claims what users said or did.

---

# A. Verified issues

## UX-001 · The student portal has no persistent navigation, and its header actions change on every page

- **Surface:** `/student`, `/student/requests`, `/student/requests/[id]`, `/student/passes`, `/student/passes/[id]`, `/student/apply`
- **Observed:** `AppHeader` takes a single `right` slot that each page populates differently:
  - `/student` → *Sign out* only (`app/student/page.tsx`)
  - `/student/requests` → *Back to dashboard* (`app/student/requests/page.tsx`)
  - `/student/requests/[id]` → *All applications* (`app/student/requests/[id]/page.tsx`)
  - `/student/passes` → *Sign out*, plus an inline text "Dashboard" link above the `h1`
  - `/student/passes/[id]` → *Sign out* only (no back link at all)
  - `/student/apply` → *Back to dashboard*

  The only route into *Applications* or *My passes* from the dashboard is a button buried inside the
  "Gate-pass applications" card. `AdminNav` exists for admins only; nothing equivalent exists here.
- **Why it is a UX problem:** the control that gets you somewhere is in a different place on every
  screen, and on a pass detail page there is none. Users must remember the path instead of recognise
  it. Combined with UX-011 (brand exits the portal), a student who opens a notification from the
  dashboard and then a pass can reach a screen with no forward or backward affordance except *Sign
  out*.
- **Affected:** all applicants (students and teaching staff who file their own requests).
- **Severity:** S2.
- **Evidence:** the six files above; `components/layout/app-header.tsx` renders only `right`;
  `components/admin/admin-nav.tsx` shows what a real nav looks like in this codebase.
- **Potential improvement:** one shared applicant nav (Dashboard · Applications · Passes) rendered by
  a student layout, with the page-specific action moved into the content area. Keeps the existing
  header contract; no route changes.

---

## UX-002 · Faculty and HOD who file their own pass fall into the student portal with no way back

- **Surface:** `/approver/requests` → *Request a gate pass* → `/student/apply` → `/student` → …
- **Observed:** the review-queue header links to `/student/apply`. `isApplicantRole` admits faculty
  and HOD, so the apply page renders for them. Its header is *Back to dashboard* → `/student`, which
  also renders for them (role shown as "Faculty"/"HOD"). From `/student` the only header action is
  *Sign out*; there is no link to `/approver/requests` anywhere on the student surface, and
  `landingPathForRole` is only used for guards and redirects — never for navigation.
- **Why it is a UX problem:** teaching staff are dual-role users, and the product silently swaps
  their entire portal when they do the second-most-common thing they do. To get back to the queue
  they must click the brand → `/` → *Sign in* → middleware bounce, or type the URL. That is three
  deliberate steps to undo one click.
- **Affected:** faculty and HOD (the entire approver population, since they may all apply).
- **Severity:** S2.
- **Evidence:** `app/approver/requests/page.tsx` (header link), `lib/auth/applicant.ts`
  (`APPLICANT_ROLES`), `app/student/page.tsx` (header = sign out only), `lib/auth/landing.ts`.
- **Potential improvement:** when the viewer's role is faculty/HOD, render a *Review queue* action in
  the student header (and vice versa), driven by `landingPathForRole`. One conditional, no new route.

---

## UX-003 · Ineligible applicants are still offered "New application" and are bounced back with no explanation

> **Status update — 2026-12-08 (owner clarification).** Hostellers *are* legitimate applicants: they may
> leave campus and need warden or HOD approval. The shipped exclusion is wrong policy, so the fix is
> **not** "hide the button" — it is to make hostellers eligible with the correct approval path (Q2d).
> The silent-bounce defect described below still exists and still matters, but it is now a symptom of
> the larger rule error rather than the whole problem. Severity therefore rises: an entire student
> cohort is refused by a rule that should not exist.

- **Surface:** `/student/requests` empty state → `/student/apply`
- **Observed:** the empty state renders a *New application* button unconditionally:
  `app/student/requests/page.tsx` → `<Button render={<Link href="/student/apply" />}>New application</Button>`.
  `/student/apply` then checks eligibility (`canRequestGatePass`) and, if ineligible, redirects to
  `landingPathForRole` (`/student`). No message is carried across the redirect.
  `/student` does show a static note for hostellers ("arrange outings with your hostel warden") and
  for null residency, but the student has to notice it.
- **Why it is a UX problem:** a control that cannot complete must not look operable (AGENTS.md §4).
  This one loops: History → New application → Dashboard, with the reason appearing as an unrelated
  paragraph on the third screen. The student cannot tell whether they did something wrong.
- **Affected:** hosteller students and students with no residency recorded — which, per KI-001/KI-030,
  is a realistic cohort during onboarding.
- **Severity:** S2.
- **Evidence:** `app/student/requests/page.tsx` (unconditional CTA), `app/student/apply/page.tsx`
  (eligibility redirect), `lib/auth/applicant.ts#canRequestGatePass`.
- **Potential improvement:** gate the CTA on `canRequestGatePass` (the dashboard already does this)
  and replace it with the same explanatory note in place.

---

## UX-004 · A student with no department is shown a fully operable form that cannot submit

- **Surface:** `/student/apply`
- **Observed:** the page reads `role, residency` only and gates on `canRequestGatePass`. It never
  reads `department_id`. A day-scholar student with `department_id = NULL` (the state
  `handle_new_user` leaves every self-registered student in, KI-001) therefore passes the UI gate,
  fills the entire form, possibly attaches a 4 MB medical PDF, submits, and only then receives
  "Your profile is missing a department assignment — contact the administration"
  (`friendlySubmitError` allowlist, `app/student/actions.ts`).
- **Why it is a UX problem:** this is the **default first-run experience for every new student** until
  an admin manually assigns a department. The user does real work — including a file upload — and the
  failure is knowable before the form is drawn. It also puts the support burden on the administration
  office at exactly the moment of highest abandonment risk.
- **Affected:** every newly self-registered student (KI-001), and any student whose department was
  cleared.
- **Severity:** S2 (S1 if onboarding volume is high and assignment is not done promptly).
- **Evidence:** `app/student/apply/page.tsx` (select omits `department`),
  `supabase/migrations/0038_validation_hardening.sql` (raises the department error),
  `app/student/actions.ts` (maps it to user copy), `KNOWN_ISSUES.md` KI-001.
- **Potential improvement:** fetch `department_id` with the profile and show a blocking, actionable
  notice ("Your department is not assigned yet — the administration office can set it in a minute")
  instead of the form. No backend change.

---

## UX-005 · The form stays fully operable when no approval rule exists for the chosen reason

- **Surface:** `/student/apply` → reason select
- **Observed:** `ApplicationForm` renders a small muted line —
  "No approval rule is configured for this reason yet — the submission will be refused until an
  administrator adds one." — while leaving the reason selectable and the submit button enabled. The
  database refuses on submit (`fn_submit_application`, surfaced as "No approval rule is configured
  for this request type — contact the administration").
- **Why it is a UX problem:** the interface states, in advance, that the action will fail, and then
  offers the action. That is worse than hiding it: it teaches the user the product is unreliable. It
  is also silent about *which* reasons are available — the user only discovers the gap by choosing
  the wrong one.
- **Affected:** students in departments whose rules are incomplete (a normal state during rollout and
  for any newly created department).
- **Severity:** S3.
- **Evidence:** `components/student/application-form.tsx` (`documentRequiredByReason[reason] ===
  undefined` branch), `friendlySubmitError` allowlist.
- **Potential improvement:** disable/annotate the unavailable reason options at the source
  (`fn_student_rules` already returns exactly the configured reasons — the form receives only
  `requires_medical_document`, losing the "which reasons exist" signal).

---

## UX-006 · The review queue has no filter, search, sort control or pagination, and emergencies are not distinguished

- **Surface:** `/approver/requests`
- **Observed:** one query — `approval_steps` where `status = 'pending'`, no `limit` — reduced to the
  minimum reachable step per application, filtered to the viewer's role, sorted only by
  `submitted_at` descending. No `searchParams` are read. `REASON_LABELS` is applied as plain text;
  there is no visual or ordering difference for `emergency`.
- **Why it is a UX problem:**
  1. Emergency requests go straight to the HOD **by design** — the queue then buries them among
     routine ones with no urgency signal. The one case where latency matters most is the one case the
     list cannot express.
  2. A HOD with a backlog cannot find a student by name or roll number, cannot filter by reason or
     date, and cannot page. The list grows unbounded with the term.
  3. The queue is a scanning surface; a flat undifferentiated list is the least scannable form of it.
- **Affected:** faculty and HOD, especially HOD (sole approver for emergencies, largest volume).
- **Severity:** S2.
- **Evidence:** `app/approver/requests/page.tsx` (whole file); contrast with `/admin/users`, which has
  server-side search + role filters, and `/admin/audit`, which has filters + `AUDIT_PAGE_SIZE`.
  `TASKS.md` T-08 claims "list + filters" — the code has none.
- **Potential improvement:** reuse the admin pattern already in the repo (search by name/roll, reason
  filter, date sort) and pin emergency rows to the top with the gold accent. Pagination or a cap with
  a "showing N of M" line.

---

## UX-007 · The decision panel defaults to Approve and terminal Reject has no confirmation

- **Surface:** `/approver/requests/[id]` → `DecisionPanel`
- **Observed:** `useState<DecisionAction>("approve")` — Approve is pre-selected on load. The three
  options are radio cards; one submit button whose label changes with the selection. Approve requires
  no remarks. Reject and Request info show a required remarks field. There is no confirm dialog and no
  undo (the ledger is append-only; rejection is terminal and cancels later steps).
- **Why it is a UX problem:** the default action is the permissive, irreversible-in-effect one, and
  the only barrier to it is attention. A reviewer who opens an application, reads, and presses Enter
  in the remarks field (or double-taps the primary button) approves. Reject — which cannot be walked
  back and ends the student's request — is one click away once remarks are typed, with no
  "this ends the application" checkpoint despite the help text saying exactly that.
- **Affected:** faculty and HOD; indirectly students whose applications are decided in error.
- **Severity:** S3 (S2 if reviewers are keyboard-heavy or on touch).
- **Evidence:** `components/approver/decision-panel.tsx` (`ACTIONS`, `useState("approve")`, single
  `Button type="submit"`).
- **Potential improvement:** no default selection (require an explicit choice before the submit button
  becomes active), and a lightweight confirm for Reject that restates the consequence and the chain
  cancellation.

---

## UX-008 · Notifications stop at five, have no archive, and can only be marked read all at once

- **Surface:** `/student` → Notifications card
- **Observed:** `.order("created_at", { ascending: false }).limit(5)`; unread count from a separate
  exact-count query; one action — *Mark all read* (`markNotificationsReadAction`). There is no
  `/student/notifications` route in the app tree.
- **Why it is a UX problem:** the only place a decision outcome is announced is a five-item window.
  A student who is away for a week can have the notification that matters — "a reviewer asked for
  more information", "your pass was revoked" — pushed out by routine ones, with no way to look
  further and no per-item read control. Mark-all also destroys the unread signal the user might still
  need.
- **Affected:** students and teaching staff who apply.
- **Severity:** S3.
- **Evidence:** `app/student/page.tsx` (queries + card), `app/student/actions.ts`
  (`markNotificationsReadAction`), route inventory (no notifications page).
- **Potential improvement:** full list (reuse the existing `Card` + `divide-y` pattern), keep five on
  the dashboard with a "View all" link, and allow per-item read.

---

## UX-009 · An applicant cannot withdraw or cancel a request they no longer need

- **Surface:** `/student/requests/[id]`
- **Observed:** `app/student/actions.ts` exposes submit, provide-info, mark-notifications-read and
  sign-out. The detail page offers an answer form when information is requested; otherwise it is
  read-only. No `cancelled`-for-applicant status exists in the workflow.
- **Why it is a UX problem:** plans change (the trip is cancelled, the medical appointment is moved).
  The only path to stop an approval chain is to wait for a reviewer to reject it, or to let it be
  approved and then not use the pass — which pollutes the review queue and the analytics the
  administration relies on. It also leaves a live QR in circulation.
- **Affected:** students and teaching staff.
- **Severity:** S3.
- **Evidence:** `app/student/actions.ts`, `app/student/requests/[id]/page.tsx`, status vocabulary in
  `components/student/status-badge.tsx`.
- **Potential improvement:** a `withdraw` transition (server function + status), with a confirm that
  explains the chain is closed. Requires a backend change — flagged for approval, not assumed.

---

## UX-010 · The apply form shows no time constraints and no validity window

- **Surface:** `/student/apply`
- **Observed:** Departure and Expected return are bare `datetime-local` inputs with no `min`, no
  relationship hint beyond the labels, and no display of the configured `pass_validity_hours`. The
  only rule is a server-side Zod `refine` (`expectedReturnAt > departureAt`) plus a database check
  ("Departure time must be in the future"). The apply page fetches `fn_student_rules` — which returns
  `pass_validity_hours` — but passes only `requires_medical_document` into the form.
- **Why it is a UX problem:** the two fields are the ones students get wrong (a past departure, a
  return before departure, a trip longer than the pass will cover). All three are caught only after a
  full submit, and the "your pass will be valid for 4 hours" fact — which determines whether the plan
  is even possible — is never shown, even though the server already knows it.
- **Affected:** all applicants.
- **Severity:** S3.
- **Evidence:** `components/student/application-form.tsx` (inputs),
  `lib/validation/application.ts` (refine), `app/student/apply/page.tsx` (`fn_student_rules` usage),
  `lib/application/form-state`/`actions.ts` (allowed error strings).
- **Potential improvement:** `min` on both inputs, derive the latest allowed return from
  `pass_validity_hours`, and state the window inline ("your pass will be valid from departure for N
  hours"). Purely presentational plus one extra field passed through.

---

## UX-011 · The brand link leaves the portal for the public marketing page

- **Surface:** every page (`components/layout/app-header.tsx`)
- **Observed:** the header logo/wordmark is `<Link href="/">`. `/` is the public landing page whose
  header shows *Sign in*; `/login` then bounces an authenticated user back to their portal via
  middleware.
- **Why it is a UX problem:** the conventional meaning of a product logo is "home" — for a signed-in
  user that is their dashboard, not a marketing page that no longer applies to them. Here the most
  reliable-looking control in the app is the one that ejects you from it. For a student mid-task it
  is a dead end (landing has no portal link); for staff it is a two-hop recovery.
- **Affected:** everyone signed in.
- **Severity:** S3.
- **Evidence:** `components/layout/app-header.tsx`, `app/page.tsx` (header `Sign in` CTA),
  `middleware.ts` (auth-route bounce).
- **Potential improvement:** point the brand at the viewer's `landingPathForRole` when a session
  exists (the helper already exists), and keep `/` for anonymous visitors.

---

## UX-012 · Residency at signup is a consequential, self-uncorrectable choice with no recovery path stated

- **Surface:** `/register`
- **Observed:** a required `<select>`: *Day scholar — I live off campus* / *Hosteller — I live in the
  hostel*, with the hint "Only day scholars can request a gate pass; hostellers arrange outings with
  their warden." The choice immediately determines eligibility (`fn_submit_application`, `0032`), and
  only an admin can change it (`/admin/users/[id]`). The hint does not say that an admin can correct
  it, nor where to ask.
- **Status update — 2026-12-08.** Both halves of the hint are now stale: S-02 (0042) made hostellers
  eligible, and the hint now reads "Everyone can request a gate pass. Hostel requests are reviewed by
  the warden or your HOD." The unstated correction path is still open.
- **Why it is a UX problem:** a 17-year-old picking between two plausible-sounding options at the
  moment of account creation is making an irreversible product decision with no confirmation. If they
  guess wrong, the product is silently unusable and the only clue is a paragraph on the dashboard.
- **Affected:** new students; the administration office (as help desk).
- **Severity:** S3.
- **Evidence:** `components/auth/register-form.tsx` (select + hint), `lib/auth/applicant.ts`,
  `KNOWN_ISSUES.md` KI-030.
- **Potential improvement:** keep the select but state the correction path ("wrong? the administration
  office can change this"), and surface the same correction path on the dashboard note.

---

## UX-013 · Load failures are announced but offer no retry

- **Surface:** `/student`, `/student/requests`, `/student/passes`, `/approver/requests`,
  `/approver/history`, `/admin/analytics`, `/verify`
- **Observed:** every failed fetch renders `role="alert"` copy such as "Applications could not be
  loaded — try again shortly." The recovery instruction is a manual browser refresh; no control is
  provided. This is the correct accessibility posture (KI-031) but not a complete interaction.
- **Why it is a UX problem:** on a phone at a gate or between classes, "refresh the page" is a
  non-obvious action, and a partial failure (one card failed, the rest rendered) gives no affordance
  for retrying just that card.
- **Affected:** all roles, intermittently.
- **Severity:** S4.
- **Evidence:** the `role="alert"` branches in the listed pages (`KI-031` records the pass that added
  them).
- **Potential improvement:** a small *Retry* button bound to `router.refresh()` in the same alert,
  reusing the existing `DashboardPoll` refresh mechanism.

---

## UX-014 · Admin user list is capped at 100 rows with no pagination

- **Surface:** `/admin/users`
- **Observed:** `fn_admin_list_users` caps at 100 and returns `total_count`; the page reads
  `users[0]?.total_count`. Search and role filtering exist; paging does not.
- **Why it is a UX problem:** once the institution exceeds 100 matches, the remainder is unreachable
  through the UI — and search only helps if the admin already knows the exact name, roll or email.
  "Show me all HODs" becomes impossible.
- **Affected:** administration office at scale.
- **Severity:** S4 today, S2 at full student rollout.
- **Evidence:** `app/admin/users/page.tsx`, `KNOWN_ISSUES`/`TASKS.md` T-12b (100 cap), contrast with
  `/admin/audit` which paginates.
- **Potential improvement:** reuse the audit page's pagination pattern.

---

## UX-015 · Sign-in and registration have no password visibility toggle

- **Surface:** `/login`, `/register`
- **Observed:** `type="password"` with no reveal control; both forms are short, and `noValidate` is set
  so the browser's own affordances are suppressed.
- **Why it is a UX problem:** students typing a password on a phone keyboard in a corridor mistype
  and are bounced with "Invalid login credentials" — the single most common auth failure — with no
  way to check what they typed.
- **Affected:** all users at first sign-in.
- **Severity:** S4.
- **Evidence:** `components/auth/login-form.tsx`, `components/auth/register-form.tsx`.
- **Potential improvement:** a reveal toggle inside the field, announced via `aria-pressed`.

---

# B. Potential problems — must be validated, not assumed

| ID | Surface | What I see | Why it may be a problem | What would confirm it |
|---|---|---|---|---|
| UX-P01 | `/student/requests/[id]` | The chain is rendered as a list of steps with badges; there is no sentence naming the current holder ("Waiting on Faculty, step 1 of 2"). | Students must parse a table to answer "where is my pass?" — the first question they will ask. | Ask 3 students to state where their request is, from a screenshot. |
| UX-P02 | `/verify` | Validity is shown as absolute IST timestamps (`formatInstant`). During recording, only the verdict badge changes; the window stays absolute. | A guard at 09:58 needs "expires in 2 minutes", not a timestamp they must subtract. | Observe a shift; time a guard reading a pass. |
| UX-P03 | `/verify` | Verification is a URL. The guard leaves the browser to scan with the phone's camera app, then the link opens. There is no in-app scanner (deferred, D-005) and no "recently scanned" list. | Per-scan cost and the risk of losing the browser tab during a queue of students. | Time N consecutive verifications at a gate. |
| UX-P04 | `/student/passes/[id]` | The durable affordances are *Print pass*, *Download PNG*, *Download SVG*. `Print` on a phone opens a print dialog. | A student's real need is "keep this on my phone". "Download PNG" is the answer but is not framed as "save to photos". | Ask 5 students to produce their pass at a gate. |
| UX-P05 | `/student/apply` | Choosing *Emergency* shows the select label "Emergency — goes straight to the HOD"; there is no confirmation of that consequence inside the form. | If emergency is a trust-sensitive shortcut, the UI should make its meaning unmistakable at the point of choice. | Ask the administration whether emergency misuse is a known problem. |
| UX-P06 | `/admin/*` (clean bootstrap) | Every admin page is a flat list. There is no guided order for a brand-new install (departments → rules → users). The T-19 runbook is a markdown file, not the product. | The first admin may not know that rules must exist before students can apply (UX-005). | Watch one admin bootstrap a fresh instance. |
| UX-P07 | `/student/requests/[id]` (rejected) | The page shows the status, the remarks and the chain; there is no explicit "what now" (reapply? contact whom?). | Rejection is terminal; without a next step the student re-submits blindly or escalates to the office. | Ask 3 rejected students what they did next. |
| UX-P08 | `/student/apply` (document) | The file input carries `accept` but no `capture` hint, and no visible camera path. | Medical certificates are usually photographed, not PDFs from a scanner. | Check what students actually uploaded in the seed/live data. |
| UX-P09 | `/approver/requests/[id]` | Document preview opens a signed URL with a 300 s TTL in a new tab. | A reviewer who reads slowly, or gets interrupted, meets an expired link with no in-page explanation. | Measure document-preview reopen rate; time a real review. |

---

# C. Strengths worth protecting

These are already better than typical, and should not regress while fixing A.

1. **Error copy is deliberately de-internalised.** `friendlySubmitError` allowlists user-actionable
   database messages and swaps everything else, logging server-side. Users never see Postgres text.
2. **Every load-failure branch is a live region.** Twelve `role="alert"` branches, mounted only when
   the fetch actually failed (KI-031) — silent on healthy pages.
3. **Auto-refresh is user-pausable and announced** (WCAG 2.2.2), with the cadence stated in a
   `role="status"` line (`components/student/dashboard-poll.tsx`).
4. **Gate verdicts are live regions with eight distinct, correct states**, including the
   `not_yet_valid` correction (KI-025/`0035`). The page shows holder, department, code, window, exit
   state — and provably no reason or medical text.
5. **Mobile tables collapse to cards; coarse-pointer targets are 44 px** (`app/globals.css`).
6. **Failed submissions preserve everything the user typed**, including the datetime round-trip
   (KI-032) — file and password deliberately excluded.
7. **The document requirement is rule-driven, not reason-hardcoded** (`fn_student_rules`, KI-013).
8. **Ineligible users get real explanatory copy on `/student/apply`** — the problem is that they must
   reach it by being bounced (UX-003), not that the copy is missing.
9. **Empty states are honest** ("No passes yet — approved applications receive one automatically")
   rather than decorative.
10. **The pass is printable to A4 with a dedicated stylesheet**, and the QR is served `no-store` from
    an authorized route rather than a cached image.

---

# D. What this audit does not cover

- **No visual/design critique of the brand execution.** The tokens and components are consistent; a
  separate art-direction pass would be needed to judge whether it feels institutional-premium.
- **No performance measurement.** No Lighthouse, no real-device timing. `/approver/requests` loading
  every pending step unbounded is a latent risk, not a measured one.
- **No accessibility re-run.** The repo records an axe pass (0 nodes, KI-034); I did not re-execute it.
- **No content/copy strategy review** beyond the dead-end and consequence-copy issues above.
- **No research with students, faculty, HODs, security staff or admins.** Every user claim in
  `PROJECT_UNDERSTANDING.md` is an assumption and is labelled there.
