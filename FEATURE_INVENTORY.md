# FEATURE_INVENTORY — PratapPass

**Document type:** Product QA feature inventory (read-only audit — no code was changed)
**Repository:** MPGI PratapPass gate-pass system (Next.js 15 App Router + Supabase)
**Audited at:** working tree on the date of this report; baseline is T-01 → T-20 (migrations `0001`–`0020`) with T-19 go-live still pending cloud credentials; evidence is file-by-file source inspection
**Author:** Product QA Analyst

This inventory enumerates **every user-facing feature and every reachable secondary/hidden behaviour**
(dropdowns, filters, sorting, pagination, modals, navigation, keyboard/affordance behaviours,
contextual actions) that the repository actually ships. Each entry is backed by the file that
implements it, not by the product docs. Where `PRD.md` / `TASKS.md` claim something the code does
not do, the discrepancy is recorded in [§11](#11-doc-vs-code-discrepancies).

---

## 1. Status taxonomy

| # | Status | Meaning in this document |
|---|---|---|
| **1** | **Fully implemented** | End-to-end: UI + server action/route + DB authorization/RPC + all four UI states. Verified by source and by an existing smoke/CI script where noted. |
| **2** | **Partially implemented** | The happy path works, but a documented capability is missing, degraded, or gated behind manual setup. |
| **3** | **Frontend only** | Renders and looks operable, but no server/DB effect (static copy, unwired primitive, client-only affordance). |
| **4** | **Backend only** | DB function / route exists but no UI surface invokes it for end users. |
| **5** | **Mock** | Returns hard-coded or synthetic data with no real dependency. |
| **6** | **Not implemented** | Referenced in docs/UI copy or expected by the workflow, but absent from the codebase. |
| **7** | **Broken** | Implemented but observably wrong (contradicts its own contract, dead control, wrong state). |

**State shorthand used in every entry:** `Loading` = pending/skeleton state, `Success` = confirmed
result state, `Error` = failure surfacing, `Empty` = zero-data state.

---

## 2. Scope and method

**Surfaces audited (100% of route files):**

| Surface | Files |
|---|---|
| Pages | 22 `page.tsx` (public 1, auth 2, student 6, approver 3, admin 9, verify 1) |
| Layouts / boundaries | `app/layout.tsx`, `app/admin/layout.tsx`, `app/loading.tsx`, `app/error.tsx`, `app/not-found.tsx` |
| Route handlers | 4 (`/api/documents/[id]`, `/api/gate/verify`, `/api/gate/record`, `/api/passes/[id]/qr`) |
| Server actions | 18 across 8 `actions.ts` files |
| Components | 32 (12 admin incl. nav, 5 student, 1 approver, 2 auth, 2 layout, 10 UI primitives) |
| Libraries | 27 `lib/**/*.ts` (auth, validation, gate, admin, documents, supabase clients) |
| Data layer | 20 migrations (`0001`–`0020`), RLS policies, 20+ `SECURITY DEFINER` functions |
| Automated evidence | 5 Vitest suites + 16 `scripts/dev/*.mjs` smoke/E2E scripts |

**Method:** read every page, action, component, and lib; cross-check each against the RPC/policy it
calls; verify state coverage by locating the actual branches; treat `TASKS.md` claims as hypotheses
until a source file confirmed them. No build, no test run, no code modification.

---

## 3. Summary

| Status | Count | Share |
|---|---|---|
| 1 — Fully implemented | 77 | 85% |
| 2 — Partially implemented | 4 | 4% |
| 3 — Frontend only | 3 | 3% |
| 4 — Backend only | 1 | 1% |
| 5 — Mock | 1 | 1% |
| 6 — Not implemented | 5 | 6% |
| 7 — Broken | 0 | 0% |
| **Total catalogued** | **91** | |

Distribution by area:

| Area | Features | Fully | Partial | Other |
|---|---|---|---|---|
| Public & platform | 8 | 8 | 0 | — |
| Authentication | 3 | 2 | 1 | — |
| Student portal | 15 | 15 | 0 | — |
| Approver portal | 5 | 5 | 0 | — |
| Admin console | 21 | 19 | 1 | 1 backend-only |
| Gate verification & APIs | 10 | 10 | 0 | — |
| Cross-cutting / hidden | 29 | 18 | 2 | 3 frontend-only, 1 mock, 5 not implemented |

---

## 4. Public & platform

### PUB-01 · Landing page

| Field | Detail |
|---|---|
| Page / component | `app/page.tsx` |
| Roles | Anonymous + any authenticated role |
| Expected behaviour | Explain the service, the four-step flow, the four roles, and the security guarantees; route each visitor to sign in / register / verify. |
| Actual implementation | Server component rendering four static content arrays (`steps`, `roles`, `guarantees`, plus CTA block) with `AppHeader`/`AppFooter`, `Button` `render={<Link/>}` links to `/login`, `/register`, `/verify`. No data fetch, no session read. |
| Backend / API | None |
| Database | None |
| Loading / Success / Error / Empty | Loading: n/a (fully static RSC). Success: always renders. Error: none. Empty: n/a |
| Permission requirements | Public |
| Status | **1 — Fully implemented** (static by deliberate decision D-001; no live notices/stats feed) |

### PUB-02 · Global chrome (header, footer, skip link)

| Field | Detail |
|---|---|
| Page / component | `components/layout/app-header.tsx`, `components/layout/app-footer.tsx` |
| Roles | All |
| Expected behaviour | Consistent brand header with a right-hand action slot, footer, and a keyboard-reachable skip link to `#main-content`. |
| Actual implementation | `AppHeader` renders brand text + gold bar, an `sr-only focus:not-sr-only` "Skip to content" anchor targeting `#main-content`, and an optional `right` ReactNode slot. Every page supplies `id="main-content"` on `<main>`. Footer is static. |
| Backend / API | None |
| Database | None |
| Loading / Success / Error / Empty | Loading: n/a · Success: n/a · Error: n/a · Empty: n/a (static chrome only) |
| Permission requirements | Public |
| Status | **1 — Fully implemented** |

### PUB-03 · Global loading boundary

| Field | Detail |
|---|---|
| Page / component | `app/loading.tsx` |
| Roles | All |
| Expected behaviour | Show a stable, non-jarring skeleton while an RSC segment streams. |
| Actual implementation | Header + `aria-busy="true"` `aria-label="Loading page"` main with three `animate-pulse` blocks (title, subtitle, card). Single global boundary — no per-route skeletons. |
| Backend / API | None |
| Database | None |
| Loading / Success / Error / Empty | Loading: **is** the state (single global skeleton) · Success: n/a · Error: n/a · Empty: n/a |
| Permission requirements | Public |
| Status | **1 — Fully implemented** (global only; route-level granularity absent by design) |

### PUB-04 · Global error boundary

| Field | Detail |
|---|---|
| Page / component | `app/error.tsx` |
| Roles | All |
| Expected behaviour | Catch unhandled RSC/render errors, log server-side detail, offer retry and escape. |
| Actual implementation | Client component; `useEffect` logs `unhandled page error: <error>`; renders "Something went wrong" plus **Try again** (`reset()`) and **Go home**. Never prints the error message/digest to the user. |
| Backend / API | None (Next error boundary contract) |
| Database | None |
| Loading / Success / Error / Empty | Loading: n/a · Success: n/a · Error: fallback UI with reset + home actions · Empty: n/a |
| Permission requirements | Public |
| Status | **1 — Fully implemented** |

### PUB-05 · Not-found page

| Field | Detail |
|---|---|
| Page / component | `app/not-found.tsx` |
| Roles | All |
| Expected behaviour | Explain a 404 without leaking whether a resource exists; give a route back. |
| Actual implementation | Static 404 with intentionally ambiguous copy ("may have moved, or your account may not have access"), primary CTA **Go to dashboard** → `/student`, secondary **Home**. Staff hitting `/student` are bounced to their own portal by the student page's role guard. |
| Backend / API | None |
| Database | None |
| Loading / Success / Error / Empty | Loading: n/a · Success: n/a · Error: 404 page · Empty: is the page itself |
| Permission requirements | Public |
| Status | **1 — Fully implemented** |

### PUB-06 · Session middleware (refresh + coarse route gate)

| Field | Detail |
|---|---|
| Page / component | `middleware.ts` |
| Roles | All |
| Expected behaviour | Refresh the Supabase auth cookie pair on every request; require a session for `/student`, `/approver`, `/admin`; bounce authenticated users away from `/login` and `/register`. |
| Actual implementation | `createServerClient` with `getAll`/`setAll` cookie bridging; `protectedPrefixes = ["/student","/approver","/admin"]`; unauthenticated → `/login?next=<encoded path+search>`; authenticated on an auth route → `landingPathForRole(profile?.role)`. Matcher excludes `_next/static`, `_next/image`, `favicon.ico`, `icon.svg`, and static asset extensions. Role authorization is deliberately **not** here (SECURITY.md §1). |
| Backend / API | Supabase Auth `getUser()` + `profiles` select |
| Database | `profiles.role` |
| Loading / Success / Error / Empty | Loading: n/a. Success: pass-through with refreshed cookies. Error: profile fetch error logged, still redirects to the role landing (fallback). Empty: no user → redirect |
| Permission requirements | n/a (infrastructure) |
| Status | **1 — Fully implemented** |

### PUB-07 · Role-aware landing and admin guard

| Field | Detail |
|---|---|
| Page / component | `lib/auth/landing.ts`, `lib/auth/require-admin.ts`, `lib/auth/redirect.ts` |
| Roles | All |
| Expected behaviour | Send each role to its own home; block non-admins from the admin console; refuse off-site `next` redirects. |
| Actual implementation | `landingPathForRole` maps `student → /student`, `faculty|hod → /approver/requests`, `security → /verify`, `admin → /admin`, unknown → `/login`. `requireAdmin(returnTo)` gets the user, reads `profiles.role`, redirects to `/login?next=…` when anonymous or to `landingPathForRole` when not admin, and returns `{ supabase, user }`. `sanitizeRedirectPath` keeps only same-origin relative paths. |
| Backend / API | Supabase Auth + `profiles` |
| Database | `profiles.role` |
| Loading / Success / Error / Empty | Loading: n/a. Success: returns client. Error: fetch error logged and treated as non-admin. Empty: no profile → redirect |
| Permission requirements | Enforced server-side on every admin page |
| Status | **1 — Fully implemented** |

### PUB-08 · Sign out

| Field | Detail |
|---|---|
| Page / component | `app/student/actions.ts` (`signOutAction`), invoked from 6 headers |
| Roles | All authenticated |
| Expected behaviour | Clear the auth session and return to `/login`. |
| Actual implementation | Server action calls `supabase.auth.signOut()`, then `redirect("/login")`. Rendered as a `<form action={signOutAction}>` + submit button in student, approver, admin, verify, pass and request headers. |
| Backend / API | Supabase Auth `signOut` |
| Database | `auth.sessions` (GoTrue) |
| Loading / Success / Error / Empty | Loading: native form submit (no spinner). Success: redirect to `/login`. Error: **not surfaced** — a failed sign-out still redirects; no banner exists. Empty: n/a |
| Permission requirements | Authenticated session |
| Status | **1 — Fully implemented** (error path is silent — noted in §11) |

---

## 5. Authentication

### AUTH-01 · Sign in

| Field | Detail |
|---|---|
| Page / component | `app/(auth)/login/page.tsx`, `components/auth/login-form.tsx`, `app/(auth)/actions.ts::signIn` |
| Roles | Anonymous |
| Expected behaviour | Email + password sign-in; honour a safe `next` destination; land staff on their own portal; surface credential errors without leaking account existence. |
| Actual implementation | Page sanitises `next` via `sanitizeRedirectPath` before passing it to the client form. `useActionState` form with `noValidate`; Zod `signInSchema`; `supabase.auth.signInWithPassword`; on failure maps GoTrue messages through `friendlyAuthError` to a generic "Sign-in failed — check your credentials and try again." On success redirects to the sanitised `next` or `landingPathForRole`. |
| Backend / API | Supabase Auth `signInWithPassword` |
| Database | `auth.users`, `profiles.role` (for landing) |
| Loading / Success / Error / Empty | Loading: submit disabled + "Signing in…". Success: redirect. Error: `role="alert"` banner + per-field errors. Empty: n/a |
| Permission requirements | Anonymous only (authenticated users are bounced by middleware) |
| Status | **1 — Fully implemented** |

### AUTH-02 · Student self-registration

| Field | Detail |
|---|---|
| Page / component | `app/(auth)/register/page.tsx`, `components/auth/register-form.tsx`, `app/(auth)/actions.ts::signUpStudent` |
| Roles | Anonymous |
| Expected behaviour | Register with roll number, full name, email, password + confirmation; derive the department from the roll-number prefix; create the profile; handle duplicate roll numbers. |
| Actual implementation | Zod `signUpSchema` (roll-number pattern, email, password ≥ minimum, confirm match). Pre-checks duplicate roll number through the admin client ("This roll number is already registered"). Calls `auth.signUp` with `roll_number` + `full_name` metadata; the `handle_new_user` trigger creates the profile. Returns `needs-email-confirmation` when Supabase requires confirmation. |
| Backend / API | Supabase Auth `signUp`, admin client duplicate-roll lookup |
| Database | `auth.users`, `profiles`, trigger `handle_new_user` |
| Loading / Success / Error / Empty | Loading: submit disabled + "Creating account…". Success: banner "Account created — confirm the link in your email to sign in." Error: duplicate-roll message, generic creation failure, field errors. Empty: n/a |
| Permission requirements | Anonymous |
| Status | **2 — Partially implemented** — KI-001: the roll-number → department prefix map does not exist, so `profiles.department_id` stays `NULL` and `fn_submit_application` rejects the student until an admin assigns a department in `/admin/users`. |

### AUTH-03 · Safe post-auth redirect

| Field | Detail |
|---|---|
| Page / component | `lib/auth/redirect.ts` (`sanitizeRedirectPath`) |
| Roles | Anonymous → authenticated |
| Expected behaviour | Accept `?next=` only when it is a same-origin relative path; otherwise fall back to the role landing. |
| Actual implementation | Rejects absolute URLs, protocol-relative `//`, and backslash tricks; requires a leading `/`; returns `undefined` for anything else. Applied on the login page **and** re-validated inside the server action. |
| Backend / API | None |
| Database | None |
| Loading / Success / Error / Empty | Loading: n/a · Success: redirect to role landing · Error: n/a · Empty: n/a (pure function) |
| Permission requirements | n/a |
| Status | **1 — Fully implemented** (covered by `tests/validation.test.ts`) |

---

## 6. Student portal

### STU-01 · Student dashboard

| Field | Detail |
|---|---|
| Page / component | `app/student/page.tsx` |
| Roles | `student` (other roles are redirected to their own landing) |
| Expected behaviour | Show account identity, the five most recent applications with live status, notification preview, and actions to apply / view passes / view history. |
| Actual implementation | RSC: `auth.getUser()` → `/login?next=/student` if absent; `profiles` with embedded `departments(id,name)`; role guard redirects staff; parallel-ish queries for last 5 `gate_pass_applications`, last 5 `notifications`, exact unread `count`. Renders Account card, application list with `StatusBadge`, three `Button` links, Notifications card. Reads `?submitted=` and `?notifications=` banners. |
| Backend / API | Supabase PostgREST under RLS |
| Database | `profiles`, `departments`, `gate_pass_applications`, `notifications` |
| Loading / Success / Error / Empty | Loading: global `app/loading.tsx` skeleton. Success: `role="status"` banners for submit success / notifications marked read. Error: per-card inline alerts ("Profile unavailable", "…could not be loaded — try again shortly"). Empty: "No applications yet" style copy + CTA; "Notifications about your applications will appear here." |
| Permission requirements | Session + `student` role; RLS (`auth.uid() = student_id`) |
| Status | **1 — Fully implemented** |

### STU-02 · Dashboard live status polling

| Field | Detail |
|---|---|
| Page / component | `components/student/dashboard-poll.tsx` (mounted in `app/student/page.tsx`) |
| Roles | `student` |
| Expected behaviour | Keep status fresh without a Realtime socket. |
| Actual implementation | Client island with `setInterval(() => router.refresh(), 15000)`, cleaned up on unmount; interval is a prop with a default. |
| Backend / API | Next `router.refresh()` re-runs the RSC |
| Database | Indirect (re-reads RLS-filtered rows) |
| Loading / Success / Error / Empty | Loading: silent (no indicator). Success: updated data. Error: a failed refresh is invisible to the user. Empty: n/a |
| Permission requirements | Inherits the page's session |
| Status | **1 — Fully implemented** (no `prefers-reduced-motion`/visibility-pause handling; notified in §11) |

### STU-03 · Notifications panel

| Field | Detail |
|---|---|
| Page / component | `app/student/page.tsx` (Notifications card) |
| Roles | `student` |
| Expected behaviour | Show unread count, the five latest notifications, an unread dot, and deep-link into the related application. |
| Actual implementation | Reads `notifications` (`id,title,body,read_at,created_at,application_id`) ordered desc, limit 5; separate exact count of `read_at IS NULL`; unread rows get a `bg-primary` dot with `aria-label="Unread"` and a medium-weight title; rows with `application_id` wrap in a `Link` to `/student/requests/{id}`. |
| Backend / API | PostgREST + RLS (own rows only) |
| Database | `notifications` (written by DB triggers on workflow transitions) |
| Loading / Success / Error / Empty | Loading: global skeleton. Success: list + count (`n unread` / "Nothing unread."). Error: inline destructive text. Empty: guidance copy. |
| Permission requirements | Own rows via RLS |
| Status | **1 — Fully implemented** (in-app only; email delivery is KI-003 and **not implemented**) |

### STU-04 · Mark all notifications read

| Field | Detail |
|---|---|
| Page / component | `app/student/actions.ts::markNotificationsReadAction` |
| Roles | `student` |
| Expected behaviour | Flip every unread notification of the caller to read, with feedback. |
| Actual implementation | Plain RLS-covered `update({ read_at: now }).eq("user_id", user.id).is("read_at", null)` — no definer function, because column-level `GRANT UPDATE (read_at)` + own-row policy is the whole authority. Redirects to `/student?notifications=read` or `?notifications=error`. Button renders only when `unreadCount > 0`. |
| Backend / API | PostgREST update |
| Database | `notifications.read_at` + column grant + RLS |
| Loading / Success / Error / Empty | Loading: native submit (no pending state — form is a plain server-action form). Success: status banner. Error: `?notifications=error` banner + server log. Empty: button hidden |
| Permission requirements | Own unread rows only |
| Status | **1 — Fully implemented** |

### STU-05 · Gate-pass application form

| Field | Detail |
|---|---|
| Page / component | `app/student/apply/page.tsx`, `components/student/application-form.tsx` |
| Roles | `student` |
| Expected behaviour | Choose a reason, departure and expected-return datetimes, an explanation, and (when the rule requires it) a medical document. Emergency requests go straight to HOD. |
| Actual implementation | RSC guards role + loads `fn_student_rules()` into a `documentRequiredByReason` map. Client form (`useActionState`) renders reason `Select` (six `GATE_REASON_OPTIONS`), two `datetime-local` inputs converted to ISO in-browser before submit, `Textarea` explanation with counter/limits, conditional file input driven by the selected reason, inline field errors, pending button state. `noValidate` — server is authoritative. |
| Backend / API | Server action `submitApplicationAction`; `fn_student_rules` RPC for requirement flags |
| Database | `approval_rules`, `approval_chain` resolution inside `fn_submit_application` |
| Loading / Success / Error / Empty | Loading: submit disabled + "Submitting…". Success: redirect to `/student?submitted=1`. Error: `role="alert"` summary + per-field messages; DB `P0001` messages mapped through an allow-list, everything else replaced with generic copy and logged. Empty: rule lookup failure logs and hides the document field requirement |
| Permission requirements | `student` role; `fn_submit_application` re-checks role, department, future departure, document presence |
| Status | **1 — Fully implemented** |

### STU-06 · Conditional medical-document upload

| Field | Detail |
|---|---|
| Page / component | `components/student/application-form.tsx`, `lib/documents/magic.ts`, `lib/validation/application.ts` |
| Roles | `student` |
| Expected behaviour | Require an upload only for reasons the admin configured; accept only real PDF/JPEG/PNG; cap size. |
| Actual implementation | `documentFileSchema` enforces size and MIME; `sniffDocumentMime` verifies **magic bytes** (not the browser-declared type) against PDF/JPEG/PNG signatures; `DOCUMENT_EXTENSIONS` maps to a safe extension; the storage path uses an opaque UUID (no names/PII). Field appears only when `documentRequiredByReason[reason] === true`. |
| Backend / API | `submitApplicationAction` uploads to private `medical-documents` bucket via the service-role client |
| Database | `medical_documents` row + `storage.objects` |
| Loading / Success / Error / Empty | Loading: part of the submit pending state. Success: file listed on the request detail. Error: file-specific field error ("Choose a PDF, JPG, or PNG under 5 MB" class of copy) plus server-side cleanup on failure. Empty: field hidden when not required |
| Permission requirements | Student owns the application; bucket is private; reads only via audited signed URL |
| Status | **1 — Fully implemented** |

### STU-07 · Submit application (server action + compensation)

| Field | Detail |
|---|---|
| Page / component | `app/student/actions.ts::submitApplicationAction` |
| Roles | `student` |
| Expected behaviour | Validate → upload document (if any) → create application via DB function → revalidate dashboard → redirect. Never leave an orphan file or a half-created row. |
| Actual implementation | Zod parse of all fields; `sniffDocumentMime`; upload to `medical-documents/<uuid>` with the admin client; `fn_submit_application` RPC; on RPC failure removes the just-uploaded object (compensation) before returning the error. `revalidatePath` then `redirect("/student?submitted=1")`. |
| Backend / API | `fn_submit_application` (SECURITY DEFINER) |
| Database | `gate_pass_applications`, `approval_steps`, `medical_documents`, `audit_logs` |
| Loading / Success / Error / Empty | Loading: submit button disabled + "Submitting…" · Success: redirect to `/student?submitted=1` · Error: allow-listed copy, raw Postgres message logged · Empty: document field hidden when `fn_student_rules` fails |
| Permission requirements | Function re-checks actor role, department, reason validity, departure-in-future, document requirement |
| Status | **1 — Fully implemented** |

### STU-08 · Request history list

| Field | Detail |
|---|---|
| Page / component | `app/student/requests/page.tsx` |
| Roles | `student` |
| Expected behaviour | Chronological list of every application the student submitted, with reason, status, dates, and a link to detail. |
| Actual implementation | Selects own applications (RLS) ordered by `submitted_at desc`; renders a table/card list with `REASON_LABELS` + `StatusBadge`; empty state offers **Apply now**. |
| Backend / API | PostgREST under RLS |
| Database | `gate_pass_applications` |
| Loading / Success / Error / Empty | Loading: global skeleton. Success: list. Error: inline "history could not be loaded" message + server log. Empty: "No applications yet" + CTA |
| Permission requirements | Own rows only |
| Status | **1 — Fully implemented** (no filter/sort/pagination control — the dataset is per-student) |

### STU-09 · Request detail (timeline + documents)

| Field | Detail |
|---|---|
| Page / component | `app/student/requests/[id]/page.tsx` |
| Roles | `student` (owner only) |
| Expected behaviour | Show full request context, the approval chain with per-step state, the activity/remarks log, and attached documents. |
| Actual implementation | UUID-shape guard before query; single nested select of application + `medical_documents` + `approval_steps(step_order, approver_role, status, decided_at)` + `approval_actions(action, remarks, created_at, actor:profiles(full_name))`; `notFound()` when RLS returns nothing (no existence leak). Four cards: Details, Approval chain, Activity & remarks, Documents. |
| Backend / API | PostgREST under RLS |
| Database | `gate_pass_applications`, `approval_steps`, `approval_actions`, `profiles`, `medical_documents` |
| Loading / Success / Error / Empty | Loading: global skeleton. Success: four populated cards. Error: `notFound()` for missing/foreign rows. Empty: "No documents attached."; empty remarks state |
| Permission requirements | Owner-only RLS; route guard + UUID guard |
| Status | **1 — Fully implemented** |

### STU-10 · Provide additional information

| Field | Detail |
|---|---|
| Page / component | `components/student/provide-info-form.tsx`, `app/student/requests/[id]/page.tsx`, `app/student/requests/[id]/actions.ts::answerAdditionalInfoAction` |
| Roles | `student` (owner) |
| Expected behaviour | When an approver requests information, let the student answer and resume the chain. |
| Actual implementation | Form rendered only when `status === "additional_info_required"`; hidden `applicationId` + `Textarea`; Zod-validated; calls `fn_provide_info` under the session. The definer function re-checks ownership and that the state accepts an answer. `useActionState` shows pending + errors. |
| Backend / API | `fn_provide_info` RPC |
| Database | `gate_pass_applications`, `approval_steps` (resumes `info_requested → pending`), `approval_actions`, `notifications`, `audit_logs` |
| Loading / Success / Error / Empty | Loading: "Sending…" disabled button. Success: revalidated page shows the new state. Error: `role="alert"` banner. Empty: form absent when not applicable |
| Permission requirements | Owner + state-machine check inside the definer function |
| Status | **1 — Fully implemented** |

### STU-11 · Document preview link

| Field | Detail |
|---|---|
| Page / component | `app/student/requests/[id]/page.tsx` → `/api/documents/[id]`, `app/api/documents/[id]/route.ts` |
| Roles | `student` (owner), `faculty`/`hod` (in-scope application), `admin` |
| Expected behaviour | Open the uploaded medical document through a short-lived signed URL, audited, without exposing a permanent link. |
| Actual implementation | Link opens the route; route authenticates, resolves the document, checks scope (owner, department approver on that application, admin), writes an `audit_logs` row (`document.view` class), mints a signed URL with a ≤5-minute TTL and `307`s to it. Unknown IDs and out-of-scope reads return **404/403 without distinguishing existence**. |
| Backend / API | Supabase Storage `createSignedUrl` + PostgREST |
| Database | `medical_documents`, `audit_logs`, `storage.objects` |
| Loading / Success / Error / Empty | Loading: browser navigation to a 307 (no in-page spinner). Success: file opens. Error: 404/403 (no HTML page). Empty: n/a |
| Permission requirements | Per-request authorization, audited on every read |
| Status | **1 — Fully implemented** |

### STU-12 · Issued passes list

| Field | Detail |
|---|---|
| Page / component | `app/student/passes/page.tsx` |
| Roles | `student` |
| Expected behaviour | List every gate pass issued to the student, newest first, with validity and status. |
| Actual implementation | Selects own `gate_passes` with embedded application/reason, ordered `issued_at desc`; each row links to `/student/passes/[id]`; empty state explains a pass appears after final approval. |
| Backend / API | PostgREST under RLS |
| Database | `gate_passes`, `gate_pass_applications` |
| Loading / Success / Error / Empty | Loading: global skeleton. Success: list. Error: inline failure copy + log. Empty: explanatory empty state |
| Permission requirements | Own passes only |
| Status | **1 — Fully implemented** |

### STU-13 · Pass detail + QR credential

| Field | Detail |
|---|---|
| Page / component | `app/student/passes/[id]/page.tsx`, `components/student/qr-pass-card.tsx` |
| Roles | `student` (owner) |
| Expected behaviour | Show the pass code, validity window, usability state (valid / expired / revoked / already used), and the scannable QR. |
| Actual implementation | UUID guard; fetch pass + application under RLS with `notFound()` on miss. Derives a **usability** state distinct from the application status (revoked / checked-out / returned / expired / valid) and renders explanatory copy per state. `QrPassCard` renders a plain `<img src="/api/passes/{id}/qr">` (deliberately not `next/image`, to preserve `no-store`) with an alt text carrying the pass code and a "do not share" caption. |
| Backend / API | `GET /api/passes/[id]/qr` |
| Database | `gate_passes` + derived state |
| Loading / Success / Error / Empty | Loading: global skeleton. Success: QR + window. Error: `notFound()`. Empty: n/a |
| Permission requirements | Owner-only; the QR route re-authenticates and re-checks ownership |
| Status | **1 — Fully implemented** |

### STU-14 · Print / download pass (secondary actions)

| Field | Detail |
|---|---|
| Page / component | `components/student/qr-pass-card.tsx` (+ `app/api/passes/[id]/qr/route.ts`) |
| Roles | `student` |
| Expected behaviour | Print the pass or save the QR as PNG/SVG with a sensible filename. |
| Actual implementation | Three `Button`s in a `.no-print` row: **Print pass** → `window.print()`; **Download PNG** → `<a href="…?format=png&download=1" download="mpgi-xxxx.png">`; **Download SVG** → `<a href="…?download=1" download="mpgi-xxxx.svg">`. The route honours `format=png|download=1`, sets `Content-Disposition`, encodes the verify URL, and always sends `Cache-Control: no-store`. Filenames derive from the pass code, falling back to `mpgi-pass`. |
| Backend / API | QR route |
| Database | `gate_passes` (for the token/URL) |
| Loading / Success / Error / Empty | Loading: browser download (no in-page state). Success: file saved. Error: a failed route yields a broken download with no UI feedback. Empty: n/a |
| Permission requirements | Owner-only (route re-checks) |
| Status | **1 — Fully implemented** |

### STU-15 · Status badge vocabulary

| Field | Detail |
|---|---|
| Page / component | `components/student/status-badge.tsx` |
| Roles | Shared by student + approver surfaces |
| Expected behaviour | One canonical label/variant per application status and per reason, so state reads identically everywhere. |
| Actual implementation | Exports `REASON_LABELS`, `STEP_ROLE_LABELS`, `AppStatus`, and `StatusBadge` mapping each status to a human label + `Badge` variant (destructive/secondary/outline/…). Used by dashboard, history, detail, approver queue and approver detail. |
| Backend / API | None |
| Database | Mirrors the `application_status` enum |
| Loading / Success / Error / Empty | Loading: n/a · Success: n/a · Error: n/a · Empty: n/a (presentational) |
| Permission requirements | n/a |
| Status | **1 — Fully implemented** |

---

## 7. Approver portal (faculty / HOD)

### APP-01 · Review queue

| Field | Detail |
|---|---|
| Page / component | `app/approver/requests/page.tsx` |
| Roles | `faculty`, `hod` (all other roles redirected to their landing) |
| Expected behaviour | Show only applications whose chain has **reached** the viewer's step, newest first, with reason, student, roll number, step and status. |
| Actual implementation | Reads `approval_steps` where `status = "pending"` with an embedded application + student; RLS scopes rows to "assigned to me, or unassigned in my department". Reduces to the **minimum** pending step per application (so a later step cannot be acted on early), then filters to `approverRole === profile.role`, sorts by `submittedAt desc`. Applications waiting on the student (`additional_info_required`) correctly disappear until resumed. |
| Backend / API | PostgREST under RLS |
| Database | `approval_steps`, `gate_pass_applications`, `profiles`, `departments` |
| Loading / Success / Error / Empty | Loading: global skeleton. Success: ordered `<ol>` of links. Error: "The queue could not be loaded — try again shortly." Empty: "Nothing waiting on you right now." |
| Permission requirements | `faculty`/`hod` + department-scoped RLS |
| Status | **1 — Fully implemented** |

### APP-02 · Approver request detail

| Field | Detail |
|---|---|
| Page / component | `app/approver/requests/[id]/page.tsx` |
| Roles | `faculty`, `hod` (in-scope only) |
| Expected behaviour | Full context for a decision: reason, explanation, dates, documents, chain position, prior remarks. |
| Actual implementation | UUID guard, role guard, scoped fetch with `notFound()` on out-of-scope; renders request facts, document preview links, the chain, and the decision panel. |
| Backend / API | PostgREST + `/api/documents/[id]` |
| Database | `gate_pass_applications`, `approval_steps`, `approval_actions`, `medical_documents` |
| Loading / Success / Error / Empty | Loading: global skeleton. Success: full detail. Error: `notFound()` for foreign IDs. Empty: "No documents attached." where relevant |
| Permission requirements | Department/chain-scoped RLS + route guard |
| Status | **1 — Fully implemented** |

### APP-03 · Decision panel (approve / reject / request info)

| Field | Detail |
|---|---|
| Page / component | `components/approver/decision-panel.tsx`, `app/approver/actions.ts::decideApplicationAction`, `lib/validation/decision.ts` |
| Roles | `faculty`, `hod` |
| Expected behaviour | Three actions with remarks; remarks mandatory for reject and request-info; record the decision and advance/terminate the chain atomically. |
| Actual implementation | Three submit buttons in one form (`decision` hidden value), `Textarea` remarks, `useActionState` pending + error. Zod schema conditional on `decision`. Action calls `fn_decide_application` (definer): checks actor role/department/step ownership/state, then approve advances, reject cancels **every unreached step** (migration 0018) and notifies, request-info flips the step to `info_requested`. |
| Backend / API | `fn_decide_application` RPC |
| Database | `approval_steps`, `gate_pass_applications`, `approval_actions`, `notifications`, `audit_logs` |
| Loading / Success / Error / Empty | Loading: all buttons disabled with action-specific verb. Success: `revalidatePath` + refreshed detail. Error: `role="alert"` banner; stale state → re-sync message. Empty: panel hidden when no pending step for the viewer |
| Permission requirements | Definer function re-checks role, department, step, and status |
| Status | **1 — Fully implemented** (covered by `scripts/dev/decision-smoke.mjs`) |

### APP-04 · Stale-decision recovery

| Field | Detail |
|---|---|
| Page / component | `components/approver/decision-panel.tsx` |
| Roles | `faculty`, `hod` |
| Expected behaviour | If two approvers act at once (or the page is stale), the second submit must fail safely and tell the viewer the record already moved. |
| Actual implementation | The action maps the DB state-conflict `P0001` to an explicit "This request has already been decided / moved on — reload to see the current state" message; the detail page re-renders current state after `revalidatePath`. No optimistic UI, no client-side state authority. |
| Backend / API | Same RPC |
| Database | `approval_steps.status` transition guard |
| Loading / Success / Error / Empty | Loading: n/a · Success: page reload re-syncs to current state · Error: explicit resync banner · Empty: as APP-03 |
| Permission requirements | Same |
| Status | **1 — Fully implemented** |

### APP-05 · Approver history

| Field | Detail |
|---|---|
| Page / component | `app/approver/history/page.tsx` |
| Roles | `faculty`, `hod` |
| Expected behaviour | Show the viewer's own past decisions with remarks and timestamps. |
| Actual implementation | Reads `approval_actions` joined to applications, filtered to the actor (RLS), ordered newest first; table/card list; empty state "no decisions recorded yet". |
| Backend / API | PostgREST under RLS |
| Database | `approval_actions` (append-only), `gate_pass_applications` |
| Loading / Success / Error / Empty | Loading: global skeleton. Success: list. Error: inline failure copy + log. Empty: explanatory empty state |
| Permission requirements | Own actions only |
| Status | **1 — Fully implemented** |

---

## 8. Admin console

All admin pages call `requireAdmin(returnTo)` **inside the page**, not the layout (documented staleness rationale in `app/admin/layout.tsx`) and all mutations are audited in Postgres.

### ADM-01 · Admin shell and section navigation

| Field | Detail |
|---|---|
| Page / component | `app/admin/layout.tsx`, `components/admin/admin-nav.tsx` |
| Roles | `admin` (chrome only; each page guards) |
| Expected behaviour | Persistent header, section switcher, footer; highlight the current section; list only real routes. |
| Actual implementation | Layout renders `AppHeader` (with sign-out), `<AdminNav/>`, `main#main-content` max-w-5xl, `AppFooter`. `AdminNav` is a client island using `usePathname()`; five items (Departments, Users, Rules, Analytics, Audit); active = exact or `startsWith(href + "/")`; sets `aria-current="page"`; `aria-label="Admin sections"`. |
| Backend / API | None |
| Database | None |
| Loading / Success / Error / Empty | Loading: n/a · Success: n/a · Error: n/a · Empty: n/a (navigation) |
| Permission requirements | None in layout — every page calls `requireAdmin` |
| Status | **1 — Fully implemented** |

### ADM-02 · Admin index redirect

| Field | Detail |
|---|---|
| Page / component | `app/admin/page.tsx` |
| Roles | `admin` |
| Expected behaviour | `/admin` lands somewhere useful. |
| Actual implementation | `await requireAdmin("/admin")` then `redirect("/admin/departments")`. |
| Backend / API | None |
| Database | `profiles.role` |
| Loading / Success / Error / Empty | Loading: redirect · Success: redirect to `/admin/analytics` · Error: non-admin redirected before any render · Empty: n/a |
| Permission requirements | `admin` |
| Status | **1 — Fully implemented** |

### ADM-03 · Departments list

| Field | Detail |
|---|---|
| Page / component | `app/admin/departments/page.tsx` |
| Roles | `admin` |
| Expected behaviour | List departments with code, name, and per-row edit; allow creating a new one; show a confirmation banner after deletion. |
| Actual implementation | `requireAdmin`, `departments` select ordered by name, `DepartmentForm` create card, table with edit links, `?notice=deleted` banner mapping. |
| Backend / API | PostgREST; create via `createDepartmentAction` |
| Database | `departments` (+ `audit_logs` on create) |
| Loading / Success / Error / Empty | Loading: global skeleton. Success: list + notice banner. Error: fetch failure alert. Empty: "No departments yet" + create prompt |
| Permission requirements | `admin` (page guard) + definer-function check |
| Status | **1 — Fully implemented** |

### ADM-04 · Create department

| Field | Detail |
|---|---|
| Page / component | `components/admin/department-form.tsx`, `app/admin/departments/actions.ts::createDepartmentAction` |
| Roles | `admin` |
| Expected behaviour | Add a department with a unique short code and a name; audit the change. |
| Actual implementation | `useActionState` form; Zod (`code` uppercase pattern, `name` length); `fn_admin_create_department` (definer) inserts and audits with actor id; duplicate code surfaces as a friendly conflict message. |
| Backend / API | `fn_admin_create_department` |
| Database | `departments`, `audit_logs` |
| Loading / Success / Error / Empty | Loading: "Creating…" disabled. Success: `AdminFormMessage` `role="status"` + revalidated list. Error: `role="alert"`, field errors. Empty: n/a |
| Permission requirements | `admin` re-checked inside the function |
| Status | **1 — Fully implemented** |

### ADM-05 · Edit department

| Field | Detail |
|---|---|
| Page / component | `app/admin/departments/[id]/page.tsx`, `components/admin/department-form.tsx` (edit mode), `updateDepartmentAction` |
| Roles | `admin` |
| Expected behaviour | Rename / re-code an existing department without touching history. |
| Actual implementation | Detail page fetches the department (404 if missing), renders the same form pre-filled; action validates and calls `fn_admin_update_department`; audits old→new. |
| Backend / API | `fn_admin_update_department` |
| Database | `departments`, `audit_logs` |
| Loading / Success / Error / Empty | Loading: "Saving…". Success: status banner. Error: alert + field errors. Empty: n/a |
| Permission requirements | `admin` |
| Status | **1 — Fully implemented** |

### ADM-06 · Delete department

| Field | Detail |
|---|---|
| Page / component | `components/admin/department-delete.tsx`, `deleteDepartmentAction` |
| Roles | `admin` |
| Expected behaviour | Remove a department only when nothing references it; never cascade. |
| Actual implementation | Destructive confirm card on the detail page; hidden id; action calls `fn_admin_delete_department`, which raises "Only an unreferenced department can be deleted"/"Department not found"; DB FK + explicit guard mean no cascade path exists. Success redirects to `?notice=deleted`. |
| Backend / API | `fn_admin_delete_department` |
| Database | `departments`, FK constraints from `profiles`/`approval_rules`, `audit_logs` |
| Loading / Success / Error / Empty | Loading: "Deleting…" disabled. Success: list with notice banner. Error: destructive alert with the DB copy. Empty: n/a |
| Permission requirements | `admin` |
| Status | **1 — Fully implemented** |

### ADM-07 · Users list

| Field | Detail |
|---|---|
| Page / component | `app/admin/users/page.tsx` |
| Roles | `admin` |
| Expected behaviour | Show every account with role, roll number, department, created date, active flag, and an edit link; support search and role filtering. |
| Actual implementation | `userSearchSchema.parse(searchParams)` → `fn_admin_list_users(p_search, p_role)` + `departments` fetch in parallel; total from `total_count`; table with "Deactivated" marker; each row links to `/admin/users/{id}`. |
| Backend / API | `fn_admin_list_users` |
| Database | `profiles` + `auth.users` join, `departments` |
| Loading / Success / Error / Empty | Loading: global skeleton. Success: table + `${total} accounts` description. Error: "Users could not be loaded…" alert. Empty: "No users match this search." |
| Permission requirements | `admin` (function re-checks `is_admin()`) |
| Status | **2 — Partially implemented** — the function has a hard `limit 100` with **no pagination**; the UI only hints "showing the first N — refine the search". Correct for an institute of ~100 staff but scales badly. |

### ADM-08 · User search

| Field | Detail |
|---|---|
| Page / component | `app/admin/users/page.tsx` (`<form method="get">`) |
| Roles | `admin` |
| Expected behaviour | Search by name, roll number, or email; preserve the active role filter; offer Clear. |
| Actual implementation | Native GET form (`name="q"`, `aria-label="Search users"`, placeholder naming all three fields); a hidden `role` input preserves the filter; `position(lower(q) in lower(col))` matching server-side; **Clear** ghost button appears only when `q || role`. |
| Backend / API | Same RPC (`p_search`) |
| Database | `profiles.full_name`, `profiles.roll_number`, `auth.users.email` |
| Loading / Success / Error / Empty | Loading: full navigation. Success: filtered table. Error: same alert. Empty: "No users match this search." |
| Permission requirements | `admin` |
| Status | **1 — Fully implemented** (substring match only — no fuzzy/typo tolerance, no debounce) |

### ADM-09 · Role filter pills

| Field | Detail |
|---|---|
| Page / component | `app/admin/users/page.tsx` |
| Roles | `admin` |
| Expected behaviour | One-click filter to All / Student / Faculty / HOD / Security / Admin without losing the search term. |
| Actual implementation | `ROLE_FILTERS` derived from `USER_ROLE_OPTIONS`; each pill is a `Link` carrying the existing `q`, `aria-current="page"` when active, active styling via `cn` (background + ring). |
| Backend / API | RPC `p_role` |
| Database | `profiles.role` enum |
| Loading / Success / Error / Empty | Loading: navigation. Success: filtered list. Error: alert. Empty: "No users match this search." |
| Permission requirements | `admin` |
| Status | **1 — Fully implemented** |

### ADM-10 · Create user (staff/student provisioning)

| Field | Detail |
|---|---|
| Page / component | `components/admin/user-create-form.tsx`, `components/admin/user-fields.tsx`, `createUserAction` |
| Roles | `admin` |
| Expected behaviour | Provision an account with role, department, roll number (students), designation (staff), generating a one-time password shown exactly once. |
| Actual implementation | Controlled role/department `Select`s (mirrored into hidden inputs so the native form posts them), dependent fields appear per role, email/full-name inputs, Zod validation, `fn_admin_create_user`/Auth admin `createUser` with a generated 16-char password from `lib/admin/password.ts` (ambiguous glyphs omitted). The generated password renders in `GeneratedPassword`. Department list failure disables the form with an explicit alert; zero departments shows an "Add a department" link instead of a broken form. |
| Backend / API | Supabase Auth admin `createUser` + `fn_admin_create_user` |
| Database | `auth.users`, `profiles`, `audit_logs` |
| Loading / Success / Error / Empty | Loading: "Creating…" disabled. Success: green `role="status"` + one-time password panel. Error: alert (duplicate email, missing department, validation). Empty: no-departments guidance |
| Permission requirements | `admin`; students/staff can never self-provision staff roles |
| Status | **1 — Fully implemented** |

### ADM-11 · Edit user profile/role

| Field | Detail |
|---|---|
| Page / component | `app/admin/users/[id]/page.tsx`, `components/admin/user-edit-form.tsx`, `updateUserAction` |
| Roles | `admin` |
| Expected behaviour | Change name, role, department, roll number, designation; audit the diff; never allow deleting an account. |
| Actual implementation | Detail fetch via `fn_admin_list_users(p_user_id)`; form pre-filled, same dependent-field logic; action validates and calls `fn_admin_update_user`, which writes an audit row with the changed fields and refuses to demote the last active admin. |
| Backend / API | `fn_admin_update_user` |
| Database | `profiles`, `audit_logs` |
| Loading / Success / Error / Empty | Loading: "Saving…". Success: status banner + revalidated header. Error: alert + field errors (including last-admin protection). Empty: `notFound()` for unknown id |
| Permission requirements | `admin` + last-active-admin invariant |
| Status | **1 — Fully implemented** |

### ADM-12 · Password reset + one-time reveal

| Field | Detail |
|---|---|
| Page / component | `components/admin/user-password-reset.tsx`, `components/admin/generated-password.tsx`, `resetUserPasswordAction` |
| Roles | `admin` |
| Expected behaviour | Issue a new random password, revoke the user's existing sessions, show the credential once with copy-to-clipboard, and audit. |
| Actual implementation | Refuses to reset a **deactivated** account ("activate it before resetting the password"). Then: `fn_admin_revoke_sessions` **first** (so a failure leaves the old password valid — no half-done reset), then the Auth admin password update, then `fn_admin_record_password_reset` for the audit. The result carries `generatedPassword` + `accountEmail`, held only in the form state (never persisted/logged). `GeneratedPassword` is an amber panel with a `select-all` `<code>` block and a **Copy** button using `navigator.clipboard.writeText` with `idle → copied → failed` states. An audit failure still returns the new password **with an explicit warning** rather than locking the user out silently. Success copy states that all existing sessions were revoked and the credential is shown once. |
| Backend / API | Auth admin `updateUserById`, session revoke, `fn_admin_audit` |
| Database | `auth.users`, `auth.sessions`, `audit_logs` |
| Loading / Success / Error / Empty | Loading: "Resetting…" disabled. Success: status + credential panel. Error: alert; clipboard failure downgrades to "select and copy manually". Empty: panel hidden while pending |
| Permission requirements | `admin` |
| Status | **1 — Fully implemented** |

### ADM-13 · Activate / deactivate account

| Field | Detail |
|---|---|
| Page / component | `components/admin/user-activation-form.tsx`, `setUserActiveAction` |
| Roles | `admin` |
| Expected behaviour | Departure is a deactivation, never a delete; block sign-in and flag the profile; protect the last active admin; never let an admin lock themselves out. |
| Actual implementation | Hidden `active` field carries the **opposite** of current state so the label always describes the outcome. Refuses self-deactivation ("You cannot deactivate your own account."). Order is deliberate: GoTrue ban/unban **first** (100-year ban), then `fn_admin_set_user_active`; if the profile write fails, the GoTrue state is rolled back so console and auth agree — and if the rollback also fails the message says so explicitly. The RPC re-checks the last-active-admin rule in Postgres. |
| Backend / API | Auth admin ban + `fn_admin_set_user_active` |
| Database | `auth.users` (banned_until), `profiles.is_active`, `audit_logs` |
| Loading / Success / Error / Empty | Loading: "Deactivating…"/"Reactivating…". Success: status + updated badge. Error: alert (including last-admin refusal). Empty: n/a |
| Permission requirements | `admin` + last-active-admin invariant |
| Status | **1 — Fully implemented** |

### ADM-14 · Approval rules list (global + per-department overrides)

| Field | Detail |
|---|---|
| Page / component | `app/admin/rules/page.tsx`, `lib/admin/rules.ts` |
| Roles | `admin` |
| Expected behaviour | Show the global default chain per reason and any department override, with medical-document flags and an edit/delete affordance. |
| Actual implementation | Fetches `approval_rules` + `departments`; `parseRuleChain`/`ruleChainLabel`/`gateReasonLabel` normalise the JSON chain for display; two tables (global defaults, department overrides) via a shared `RuleRows`; `?notice=deleted` banner; create form inline. |
| Backend / API | PostgREST |
| Database | `approval_rules` (unique `(department_id, reason)`), `departments` |
| Loading / Success / Error / Empty | Loading: global skeleton. Success: two tables + labels. Error: "Rules could not be loaded…" alert + logs. Empty: "no overrides configured" state per table |
| Permission requirements | `admin` (RLS + function checks) |
| Status | **1 — Fully implemented** |

### ADM-15 · Create / edit approval rule

| Field | Detail |
|---|---|
| Page / component | `components/admin/rule-form.tsx`, `app/admin/rules/[id]/page.tsx`, `createRuleAction` / `updateRuleAction` |
| Roles | `admin` |
| Expected behaviour | Configure, per reason (and optionally per department), the approval chain and whether a medical document is required. |
| Actual implementation | One form for create and edit; reason + department `Select`s (read-only on edit because the `(department, reason)` key is immutable); chain editor built from `RULE_CHAIN_OPTIONS`; a "requires medical document" toggle; Zod validation (`ruleChainSchema`); the action re-reads the stored key from Postgres instead of trusting the client. |
| Backend / API | `fn_admin_create_rule` / `fn_admin_update_rule` |
| Database | `approval_rules`, `audit_logs` |
| Loading / Success / Error / Empty | Loading: "Saving…". Success: status + revalidated table. Error: alert + field errors (duplicate key on create). Empty: n/a |
| Permission requirements | `admin` |
| Status | **1 — Fully implemented** |

### ADM-16 · Delete rule override

| Field | Detail |
|---|---|
| Page / component | `components/admin/rule-delete.tsx`, `deleteRuleAction` |
| Roles | `admin` |
| Expected behaviour | Delete a department override so that department falls back to the global default. Global rules must not be deletable this way. |
| Actual implementation | Destructive form with hidden rule id; action refuses a global row and audits the removal; success redirects with the "that department now uses the global default" notice. |
| Backend / API | `fn_admin_delete_rule` |
| Database | `approval_rules`, `audit_logs` |
| Loading / Success / Error / Empty | Loading: "Deleting…". Success: table + notice. Error: destructive alert. Empty: n/a |
| Permission requirements | `admin` |
| Status | **1 — Fully implemented** |

### ADM-17 · Analytics dashboard

| Field | Detail |
|---|---|
| Page / component | `app/admin/analytics/page.tsx` |
| Roles | `admin` |
| Expected behaviour | KPIs (totals, approval rate, average processing time), breakdowns by reason and department, and an overdue-return watchlist. |
| Actual implementation | `Promise.all` of `fn_admin_analytics`, `fn_admin_analytics_breakdown`, and a direct `gate_pass_applications` query for pending-but-overdue rows (`expected_return_at < now`, limited, ordered ascending). Partitions the breakdown rows into `reason` vs `department` dimensions and renders KPI cards + tables. |
| Backend / API | `fn_admin_analytics`, `fn_admin_analytics_breakdown` + PostgREST |
| Database | `gate_pass_applications`, `gate_passes`, `departments`, `profiles` |
| Loading / Success / Error / Empty | Loading: global skeleton. Success: cards + breakdowns + overdue list. Error: each failing query logs and degrades to zero/empty with a visible notice. Empty: zero-state copy for each panel; "no overdue returns" state |
| Permission requirements | `admin` |
| Status | **1 — Fully implemented** (no date-range selector — lifetime aggregates only) |

### ADM-18 · Audit log

| Field | Detail |
|---|---|
| Page / component | `app/admin/audit/page.tsx` |
| Roles | `admin` |
| Expected behaviour | Read-only, newest-first record of every mutation and document access; nobody can edit or delete it. |
| Actual implementation | `fn_admin_list_audit` (filters + `total_count`), actor list fetch, `AUDIT_PAGE_SIZE` paging via `?page=`; table of actor/action/target/time; explicit copy stating append-only. Append-only is enforced in Postgres (no UPDATE/DELETE policies). |
| Backend / API | `fn_admin_list_audit` |
| Database | `audit_logs` (append-only), `profiles` |
| Loading / Success / Error / Empty | Loading: global skeleton. Success: paged table + `total`. Error: "could not be loaded" alert + logs. Empty: "No audit entries match these filters." |
| Permission requirements | `admin` only; no write path exists |
| Status | **1 — Fully implemented** |

### ADM-19 · Audit filters + pagination (secondary)

| Field | Detail |
|---|---|
| Page / component | `app/admin/audit/page.tsx` |
| Roles | `admin` |
| Expected behaviour | Filter by actor, action prefix, and an IST date range; page through results; clear all filters. |
| Actual implementation | Native GET form with an actor `Select`, an action text input (documented as **literal prefix** match), `date` inputs interpreted in IST, hidden filter preservation across page links, previous/next pagination derived from `total`/`AUDIT_PAGE_SIZE`, and a "Clear filters" link when `filtered` is true. |
| Backend / API | `fn_admin_list_audit(p_actor, p_action, p_from, p_to, p_page)` |
| Database | `audit_logs`, `profiles` |
| Loading / Success / Error / Empty | Loading: navigation. Success: narrowed, paged table. Error: alert. Empty: no-match copy |
| Permission requirements | `admin` |
| Status | **1 — Fully implemented** |

### ADM-20 · Shared admin form messaging

| Field | Detail |
|---|---|
| Page / component | `components/admin/form-message.tsx`, `lib/admin/form-state.ts` |
| Roles | `admin` |
| Expected behaviour | One consistent success/error banner with correct ARIA role and no stale copy. |
| Actual implementation | Returns `null` for `idle`; success → `role="status"` + emerald styling, error → `role="alert"` + destructive styling. State type carries optional `message`, `fieldErrors`, `generatedPassword`, `accountEmail`. |
| Backend / API | None |
| Database | None |
| Loading / Success / Error / Empty | Loading: n/a (buttons own pending) · Success: `role="status"` panel · Error: `role="alert"` panel + per-field messages · Empty: not rendered |
| Permission requirements | n/a |
| Status | **1 — Fully implemented** |

### ADM-21 · Server-side audit trail for admin mutations

| Field | Detail |
|---|---|
| Page / component | `supabase/migrations/0012`–`0019` (`fn_admin_*` definer functions) |
| Roles | `admin` (indirect) |
| Expected behaviour | Every create/update/delete/reset/deactivate writes an audit row with actor, action, target and a diff summary. |
| Actual implementation | Each `fn_admin_*` function inserts into `audit_logs` inside the same transaction as the mutation; `audit_logs` has no UPDATE/DELETE policies for any role. |
| Backend / API | DB functions |
| Database | `audit_logs` |
| Loading / Success / Error / Empty | Loading: n/a · Success: append-only row written · Error: surfaced to the calling action · Empty: n/a (no direct UI) |
| Permission requirements | `admin` only via definer |
| Status | **4 — Backend only** (no user-facing surface of its own; consumed by ADM-18) |

---

## 9. Gate verification & API surfaces

### GATE-01 · Verify page (anonymous QR link)

| Field | Detail |
|---|---|
| Page / component | `app/verify/page.tsx` |
| Roles | Anonymous (link holder), `security`, `admin` (extra powers) |
| Expected behaviour | Opening a pass's QR link shows **only** holder name, pass code, and validity window — never the reason, documents, or health data — plus a clear allow/deny verdict. |
| Actual implementation | Reads `?token=` / `?code=`, Zod-validates, and calls `verifyGatePass` server-side. Renders a result card from `RESULT_UI` (valid, not_yet_valid, expired, revoked, already_exited, already_returned, invalid_token, staff_rejected) with title, label, detail, and badge variant. The PII-safe projection is enforced in `lib/gate/verify.ts`, not in the view. |
| Backend / API | `lib/gate/verify.ts` → `fn_verify_gate_pass` |
| Database | `gate_passes`, `gate_pass_applications`, `profiles` (holder name/code only) |
| Loading / Success / Error / Empty | Loading: RSC (global skeleton). Success: verdict card. Error: "Verification is temporarily unavailable — try again." + log. Empty: no probe → "Scan a pass" instructions |
| Permission requirements | Anonymous with a valid token; pass **codes** are refused for anonymous callers (D-018) |
| Status | **1 — Fully implemented** |

### GATE-02 · Pass-code entry (staff only)

| Field | Detail |
|---|---|
| Page / component | `app/verify/page.tsx` |
| Roles | `security`, `admin` |
| Expected behaviour | Gate staff can type `MPGI-XXXXXX` when a camera isn't usable; everyone else is told to use the QR link. |
| Actual implementation | `isGateStaff = role === "security" || role === "admin"` gates a GET form posting `token=`; non-staff see either "Only gate security or administrators can verify by pass code." (signed in) or a prompt to sign in. `autoComplete="off"`, `spellCheck={false}`, `required`. |
| Backend / API | Same page + verifier |
| Database | `profiles.role` |
| Loading / Success / Error / Empty | Loading: navigation. Success: verdict. Error: inline probe-validation message ("That pass reference is not valid."). Empty: instructions when no probe |
| Permission requirements | Session + `security`/`admin` for codes |
| Status | **1 — Fully implemented** |

### GATE-03 · Verification result vocabulary

| Field | Detail |
|---|---|
| Page / component | `lib/gate/results.ts`, `lib/gate/verify.ts`, `app/verify/page.tsx` |
| Roles | Anonymous + staff |
| Expected behaviour | Deterministic, unambiguous verdicts that tell a guard what to do next. |
| Actual implementation | `isGateResult` type guard over the seven results; `RESULT_UI` supplies title/label/detail/variant per result (e.g. "Exit already recorded → record the return when the student comes back", "Revoked → do not allow exit"). Unknown strings are discarded rather than trusted from the URL. |
| Backend / API | DB enum of results |
| Database | Derived from `gate_passes` state |
| Loading / Success / Error / Empty | Loading: n/a · Success: mapped pass summary · Error: mapped failure copy · Empty: n/a (pure mapping) |
| Permission requirements | n/a |
| Status | **1 — Fully implemented** |

### GATE-04 · Record exit / return / reject at the gate

| Field | Detail |
|---|---|
| Page / component | `app/verify/page.tsx` (action forms), `app/verify/actions.ts::recordGateEventAction`, `lib/gate/record.ts` |
| Roles | `security`, `admin` |
| Expected behaviour | Record the actual exit, the return, or a gate rejection; each action only offered when the state allows it. |
| Actual implementation | Affordance matrix computed server-side: exit only when `result === "valid" && exitState === "not_exited"`; return only when `exitState === "exited"` and not revoked; rejection when not already returned. Each submits to a server action that re-validates the event enum + token and calls `fn_record_gate_event`; success redirects with `?recorded=<event>:<result>`; failure redirects with `?error=record_failed`. |
| Backend / API | `fn_record_gate_event` |
| Database | `gate_passes` (exit/return timestamps), `gate_verification_logs` (append-only), `gate_pass_applications` (`completed` on return), `audit_logs` |
| Loading / Success / Error / Empty | Loading: native submit. Success: `role="status"` recorded banner describing what happened. Error: `role="alert"` "The gate event could not be recorded — try again or contact the administration office." Empty: no action buttons when none apply ("No further gate action is available for this pass.") |
| Permission requirements | Definer function re-checks `security`/`admin` and state |
| Status | **1 — Fully implemented** |

### GATE-05 · Recorded / error banner plumbing

| Field | Detail |
|---|---|
| Page / component | `app/verify/page.tsx` (`recordedBanner`, `ERROR_COPY`) |
| Roles | Staff |
| Expected behaviour | After a redirect, confirm exactly which event landed on which pass, and explain failures in human terms. |
| Actual implementation | Parses `?recorded=<event>:<result>` with a Zod enum guard and `isGateResult`; `recordedBanner` composes event-specific copy; `ERROR_COPY` maps `record_failed`/related keys to guard-readable sentences. Unrecognised values render nothing. |
| Backend / API | None (URL contract) |
| Database | None |
| Loading / Success / Error / Empty | Loading: n/a · Success: success banner · Error: error banner · Empty: no banner |
| Permission requirements | n/a |
| Status | **1 — Fully implemented** |

### GATE-06 · `POST /api/gate/verify`

| Field | Detail |
|---|---|
| Page / component | `app/api/gate/verify/route.ts`, `lib/validation/gate.ts`, `lib/api/json-error.ts` |
| Roles | Anonymous (token) / staff (code) |
| Expected behaviour | Machine-callable verification returning the PII-safe pass summary or a typed error. |
| Actual implementation | POST only; Zod-validated body; rejects anonymous pass-code attempts; delegates to the same `verifyGatePass` as the page; errors go through `jsonError` for a consistent JSON envelope; no caching of credentials. |
| Backend / API | `fn_verify_gate_pass` |
| Database | `gate_passes` |
| Loading / Success / Error / Empty | Loading: n/a (HTTP). Success: 200 JSON. Error: 400/401/403 typed JSON. Empty: invalid token result |
| Permission requirements | Token possession; role for codes |
| Status | **1 — Fully implemented** |

### GATE-07 · `POST /api/gate/record`

| Field | Detail |
|---|---|
| Page / component | `app/api/gate/record/route.ts` |
| Roles | `security`, `admin` |
| Expected behaviour | Record a gate event programmatically with the same authority rules as the UI. |
| Implementation | Session + role check, Zod-validated event, calls `fn_record_gate_event`; typed JSON errors. No UI invokes it (the page uses the server action) — it is an integration surface. |
| Backend / API | Same RPC |
| Database | `gate_passes`, `gate_verification_logs` |
| Loading / Success / Error / Empty | Loading: n/a · Success: 200 JSON · Error: 4xx/5xx JSON · Empty: n/a (HTTP semantics) |
| Permission requirements | `security`/`admin` session |
| Status | **1 — Fully implemented** (no first-party consumer — see §10) |

### GATE-08 · `GET /api/passes/[id]/qr`

| Field | Detail |
|---|---|
| Page / component | `app/api/passes/[id]/qr/route.ts` |
| Roles | Pass owner (student), plus whoever the owner shares it with (by design) |
| Expected behaviour | Return a scannable QR encoding the `/verify?token=…` URL, as SVG by default and PNG on request, with correct filename and `no-store`. |
| Actual implementation | Authenticates, loads the pass under RLS (404 when absent/foreign), builds the verify URL with the **raw token** (hash stays in DB per D-016), renders with `qrcode` (`toString` SVG / `toBuffer` PNG at 220px), sets `Content-Type`, `Content-Disposition` (`mpgi-<code>.svg|png`), and `Cache-Control: no-store` on both branches. `format=png` and `download=1` are the only query flags honoured. |
| Backend / API | `qrcode` library + RLS read |
| Database | `gate_passes` |
| Loading / Success / Error / Empty | Loading: n/a · Success: 307 to short-lived signed URL · Error: 404/401 · Empty: n/a |
| Permission requirements | Owner-only |
| Status | **1 — Fully implemented** |

### GATE-09 · `GET /api/documents/[id]`

| Field | Detail |
|---|---|
| Page / component | `app/api/documents/[id]/route.ts` |
| Roles | Student owner, in-scope faculty/HOD, admin |
| Expected behaviour | Audited, short-lived access to a private medical document; indistinguishable 404 for unknown vs forbidden. |
| Actual implementation | Auth → load document + application → authorize (owner / department approver of that application / admin) → append audit row → `createSignedUrl` with ≤300 s TTL → `307` redirect. |
| Backend / API | Supabase Storage |
| Database | `medical_documents`, `audit_logs` |
| Loading / Success / Error / Empty | Loading: n/a · Success: 307 to signed URL + audit row · Error: 404/403 without existence leak · Empty: n/a |
| Permission requirements | Per-document authorization; every access audited |
| Status | **1 — Fully implemented** |

### GATE-10 · Gate domain library

| Field | Detail |
|---|---|
| Page / component | `lib/gate/verify.ts`, `lib/gate/record.ts`, `lib/gate/results.ts`, `lib/validation/gate.ts` |
| Roles | Internal |
| Expected behaviour | One authoritative implementation of "what does this pass mean" and "what may be recorded", shared by page, action, and API. |
| Actual implementation | `verifyGatePass` normalises token/code input, calls the RPC, and projects a whitelisted pass summary (holder name, code, window, exit state) — the guarantee that medical data can never leak into the verify UI. `recordGateEvent` validates the allowed transition before calling the RPC. Schemas reject unknown fields. |
| Backend / API | RPCs |
| Database | `gate_passes` |
| Loading / Success / Error / Empty | Loading: n/a · Success: projected result · Error: thrown and handled by callers · Empty: n/a |
| Permission requirements | Callers enforce auth |
| Status | **1 — Fully implemented** |

---

## 10. Cross-cutting, hidden and secondary functionality

These are the behaviours a screen-by-screen walkthrough misses. Each is real and user-reachable unless marked otherwise.

| ID | Behaviour | Where | Status | Notes |
|---|---|---|---|---|
| X-01 | **Skip-to-content link** | `components/layout/app-header.tsx` | 1 | `sr-only` until focused; every page exposes `#main-content`. |
| X-02 | **Section nav active state** | `components/admin/admin-nav.tsx` | 1 | Prefix match + `aria-current="page"`; only implemented routes listed. |
| X-03 | **Role filter as links (no JS)** | `app/admin/users/page.tsx` | 1 | Preserves `q`; active pill carries `aria-current`. |
| X-04 | **Search form state preservation** | `app/admin/users/page.tsx` | 1 | Hidden `role` input keeps the filter across searches; Clear appears conditionally. |
| X-05 | **Audit page preservation + paging** | `app/admin/audit/page.tsx` | 1 | Page links rebuild the query string from active filters; `Clear filters` only when filtered. |
| X-06 | **Contextual action gating at the gate** | `app/verify/page.tsx` | 1 | Exit/return/reject buttons appear only in legal states; "No further gate action" otherwise. |
| X-07 | **Stale-action re-sync** | `components/approver/decision-panel.tsx` | 1 | Concurrent decision surfaces as an explicit reload message, not a silent failure. |
| X-08 | **Live status polling** | `components/student/dashboard-poll.tsx` | 1 | 15 s `router.refresh()`; no socket; no pause on hidden tab (see §11). |
| X-09 | **One-time credential copy** | `components/admin/generated-password.tsx` | 1 | Clipboard API with `idle/copied/failed`; failure tells the admin to copy by hand; value never persisted. |
| X-10 | **Print stylesheet** | `app/globals.css`, `components/student/qr-pass-card.tsx` | 1 | Print hides header/footer and `.no-print`; the QR itself stays visible on paper. |
| X-11 | **Conditional document field** | `components/student/application-form.tsx` | 1 | Driven by `fn_student_rules`, not by client-side guessing. |
| X-12 | **Browser datetime → ISO** | `components/student/application-form.tsx` | 1 | `datetime-local` values converted in-browser so the server receives a real instant. |
| X-13 | **Pending/disabled submit states** | all `useActionState` forms | 1 | Every mutation button swaps copy and disables while pending. |
| X-14 | **ARIA status vs alert split** | `components/admin/form-message.tsx`, auth/application banners | 1 | Success uses `role="status"`, failure `role="alert"`. |
| X-15 | **Mobile table → card layout** | `app/globals.css` (`data-label` rules) | 1 | Tables restyle below the breakpoint instead of scrolling horizontally. |
| X-16 | **Touch target sizing** | `app/globals.css` (`@media (pointer: coarse)`) | 1 | 44 px minimum on coarse pointers. |
| X-17 | **Reduced-motion support** | `app/globals.css` | 1 | `prefers-reduced-motion` disables animations; the skeleton's pulse is covered. |
| X-18 | **In-app QR image handling** | `components/student/qr-pass-card.tsx` | 1 | Deliberately plain `<img>` with an explanatory lint suppression, preserving `no-store`. |
| X-19 | **Dialog primitive** | `components/ui/dialog.tsx` | **3** | Fully built Base UI wrapper with **zero importers** — no modal exists anywhere in the product. |
| X-20 | **Tabs primitive** | `components/ui/tabs.tsx` | **3** | Fully built, **zero importers** — no tabbed UI ships. |
| X-21 | **Browser Supabase client** | `lib/supabase/client.ts` | **3** | Present but unused: every read happens in RSCs/actions (consistent with the minimal-client-boundary decision). |
| X-22 | **Notification email delivery** | — | **6** | KI-003; only in-app notifications exist. No mail transport dependency in `package.json`. |
| X-23 | **In-app camera QR scanner** | — | **6** | Verification relies on the phone's own camera app opening the link; `jsqr` is a dev dependency used only by smoke scripts, not wired into `/verify`. |
| X-24 | **Approver queue filters/sorting** | — | **6** | `TASKS.md` T-08 says "list + filters"; the page has only chain-derived ordering and no filter controls. |
| X-25 | **Student dashboard statistics** | — | **6** | Dashboard shows recent rows, not aggregate counts; only admin analytics aggregates. |
| X-26 | **Global search / command palette** | — | **6** | Absent (no keybinding layer, no `cmdk`). |
| X-27 | **Per-page loading skeletons** | `app/loading.tsx` only | 2 | One generic skeleton for all 22 routes; no route-specific shape. |
| X-28 | **Error-path feedback on sign-out** | `app/student/actions.ts` | 2 | `signOut()` result is ignored; a failed sign-out still redirects as if it worked. |
| X-29 | **Seed/demo data** | `supabase/seed.sql`, `scripts/dev/*.mjs` | **5** | Synthetic MPGI-style demo accounts and applications for local smoke tests; not part of production flows. |

---

## 11. Doc vs code discrepancies

Recorded because this inventory is evidence-based, not doc-based. None of these are code changes.

| # | Document claim | Code reality | Impact |
|---|---|---|---|
| D1 | `TASKS.md` T-08: review queue has "list + **filters**" | No filter or sort controls; only "reachable step" reduction and newest-first ordering | Minor UX gap for large queues; listed as X-24 (status 6) |
| D2 | `TASKS.md` T-07: "dashboard cards, history, **notifications**" | Implemented, but notifications are in-app only; no email | Consistent with KI-003; onboarding copy must not promise email |
| D3 | `PRD.md` student registration implies automatic department resolution | `handle_new_user` leaves `department_id` NULL (no prefix map) | Hard-block for self-registered students until admin assigns (KI-001) → AUTH-02 is status 2 |
| D4 | `ARCHITECTURE.md` describes a `security` portal | `security` has **no portal of its own**; it lands on `/verify` and gets extra powers there | Not a defect (deliberate), but there is no "security dashboard" to test |
| D5 | Admin user management "manage users" | Accounts can never be deleted; only deactivated (KI-015) | Intentional; the UI says so explicitly |
| D6 | `TASKS.md` T-14 "loading/empty/error states per DESIGN_SYSTEM" | Loading/error boundaries are **global**, not per-route | Acceptable; noted as X-27 (status 2) |
| D7 | Implied "filter/sort" for long tables | Only the admin audit log paginates; the user list caps at 100 rows; student/approver lists are unpaginated | Scaling limitation, not a bug at current data volume |

---

## 12. Permission matrix (feature → required authority)

| Feature group | Anonymous | student | faculty | hod | security | admin |
|---|---|---|---|---|---|---|
| Landing / login / register | ✅ | ↪︎ bounce | ↪︎ bounce | ↪︎ bounce | ↪︎ bounce | ↪︎ bounce |
| `/verify` by QR token | ✅ (PII-safe) | ✅ | ✅ | ✅ | ✅ | ✅ |
| `/verify` by pass code | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ |
| Record gate event | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ |
| Student dashboard / apply / history / passes | ❌ | ✅ (own) | ❌ | ❌ | ❌ | ❌ |
| Answer info request | ❌ | ✅ (owner, state-gated) | ❌ | ❌ | ❌ | ❌ |
| Document preview | ❌ | ✅ (own) | ✅ (in-scope app) | ✅ (in-scope app) | ❌ | ✅ |
| Approver queue / detail / decision / history | ❌ | ❌ | ✅ (dept, chain step) | ✅ (dept, chain step) | ❌ | ❌ (redirected) |
| Admin console (all 8 routes) | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ |
| Audit log read | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ (read-only) |

`↪︎ bounce` = middleware or page-level `landingPathForRole` redirect. Every ✅ is additionally re-checked in Postgres (RLS policy or `SECURITY DEFINER` function); the UI gate is never the only control.

---

## 13. Evidence index

| Evidence | Path |
|---|---|
| Route/handler inventory | `app/**/page.tsx`, `app/**/route.ts`, `app/**/layout.tsx` |
| Server actions | `app/(auth)/actions.ts`, `app/student/actions.ts`, `app/student/requests/[id]/actions.ts`, `app/approver/actions.ts`, `app/admin/{departments,rules,users}/actions.ts`, `app/verify/actions.ts` |
| Auth/session | `middleware.ts`, `lib/auth/{landing,redirect,require-admin}.ts`, `lib/env.ts` |
| Validation | `lib/validation/{auth,application,decision,admin,gate,field-errors}.ts` |
| Gate domain | `lib/gate/{verify,record,results}.ts` |
| Documents | `lib/documents/magic.ts`, `app/api/documents/[id]/route.ts` |
| Admin helpers | `lib/admin/{rules,users,password,form-state}.ts` |
| Data layer | `supabase/migrations/0001`–`0020` (schema, RLS, definer functions, state machine) |
| UI primitives | `components/ui/*.tsx` (dialog + tabs unwired), `app/globals.css` |
| Automated evidence | `tests/{validation,rls,workflow,qr-verify,admin-user-security}.test.ts`, `scripts/dev/*-smoke.mjs` |
| Known limitations | `KNOWN_ISSUES.md` (KI-001…KI-020), `docs/DECISIONS.md` |

---

## 14. QA verdict

- **No feature is Broken (status 7).** Every interactive control that ships performs its stated function against a real backend.
- **Two genuine partials block production onboarding**, not the UI: self-registration cannot set a department (KI-001) and cloud credentials are still pending (KI-002). Both are inputs, not code defects.
- **The largest surface-area risk is breadth, not depth:** 91 features across 5 roles with authorization duplicated in UI + RLS + definer functions. The strongest mitigation already in place is that every mutation re-checks authority in Postgres, so UI drift cannot escalate privilege.
- **Wasted surface:** `components/ui/dialog.tsx`, `components/ui/tabs.tsx`, and `lib/supabase/client.ts` ship with zero importers. Harmless, but they inflate the component inventory and can mislead a reader into thinking modal/tab patterns exist.
- **Doc drift to fix at the next docs pass:** T-08's "filters" and T-14's "per-state" loading are aspirational, not implemented. This file records the difference rather than repeating the claim.

*End of inventory — 91 features catalogued; no code modified.*
