# PROJECT_UNDERSTANDING — PratapPass

**Document type:** UX discovery — product understanding (read-only; no code changed)
**Author role:** Senior UX Researcher / Product Designer
**Basis:** source inspection of the working tree (pages, components, server actions, validation,
migrations) plus `PRD.md`, `ARCHITECTURE.md`, `DESIGN_SYSTEM.md`, `FEATURE_INVENTORY.md`,
`KNOWN_ISSUES.md`, `TASKS.md`
**Date:** 2026-12-08

> This file records what the product **is**, as the code actually behaves — not what the docs wish it
> were. Where docs and code disagree, the code wins and the discrepancy is named. Research claims
> about real users are **not** made here; anything user-related is an assumption and is labelled as
> such.

---

## 1. The product in one paragraph

PratapPass is the digital replacement for the paper gate-pass and medical-leave process at Maharana
Pratap Group of Institutions (MPGI), Kanpur. A student (or a teaching-staff member filing for
themselves) submits a request to leave campus, attaches a medical document when the department's rule
requires one, and the request walks a configurable approval chain (normally Faculty → HOD, emergency
straight to HOD). Final approval mints a QR gate pass with a validity window. At the gate, security
opens the QR link, sees the holder's identity and window — never the reason or the medical detail —
and records exit and return. Return closes the request. Every transition, document access and gate
event is appended to an immutable log.

**What it is not:** it is not a general leave-management system, not a hostel-outing system
(hostellers are explicitly excluded), and not a messaging product. Notifications are one-way.

---

## 2. Who uses it

| Role | Who | Gets an account by | Lands on | Core job |
|---|---|---|---|---|
| `student` | Enrolled students who live **off** campus (day scholars) | Self-registration: roll number + email + password + declared residency | `/student` | Submit a pass request, answer reviewer questions, show the QR at the gate |
| `faculty` | Teaching staff | Admin-provisioned | `/approver/requests` | Decide step 1 of the chain; may also file their own passes |
| `hod` | Head of department | Admin-provisioned | `/approver/requests` | Decide the HOD step (sole step for emergencies); may also file their own passes |
| `security` | Gate staff | Admin-provisioned | `/verify` | Verify a QR, record exit / return / rejection |
| `admin` | Administration office | Admin-provisioned (first one bootstrapped) | `/admin` → `/admin/departments` | Departments, staff accounts, approval rules, analytics, audit, document retention |

**Eligibility is not the same as role.** `lib/auth/applicant.ts` decides who may *apply*:
`faculty`/`hod` always, `student` only with `residency = day_scholar`. Hostellers, students with no
residency on file, security and admin cannot apply. The database re-checks this
(`fn_submit_application`, `0032`/`0033`), and an admin correcting residency retroactively revokes
unused passes and closes in-flight applications (KI-030, T-26).

> **Owner correction — 2026-12-08.** The product owner states that **hostellers may leave campus and
> need either warden or HOD approval**, so they are legitimate users of the product. The shipped
> exclusion of hostellers is therefore **wrong policy**, not a deliberate boundary. The app has no
> warden role today, so the approval path for hostellers is unresolved (Q2d in `UX_QUESTIONS.md`).
> Every statement below about hostellers being "blocked by design" should be read as "blocked by the
> current, incorrect implementation". This correction supersedes the earlier reading.

**Two uncomfortable facts about the current state (both documented, both UX-relevant):**

1. A newly self-registered student has **no department** until an admin assigns one (KI-001), so the
   default first-run experience for every student is "registered, cannot submit".
2. Residency is **self-declared** and only an admin can correct it (KI-030). The student has no path
   to fix their own mistake.

---

## 3. The core object and its lifecycle

One entity carries the whole product: `gate_pass_applications`.

```
submitted ──► under_review ──► approved ──► (QR pass issued)
    │              │              └────────► completed   (security records return)
    │              ├──► additional_info_required ──► under_review (student answers)
    │              └──► rejected  (terminal; later steps become "cancelled" / "Not reviewed")
    └── emergency ──────► HOD directly (chain skipped)
```

Derived objects: `approval_steps` (one row per chain position), `approval_actions` (append-only
decision log), `medical_documents` (private bucket, signed-URL access only), `gate_passes`
(hash-only QR token, validity window, `revoked_at`, exit state), `gate_verification_logs`
(append-only), `audit_logs`, `notifications` + `email_outbox`.

**UI vocabulary** (`components/student/status-badge.tsx`): Submitted, Under review, Additional
information required, Approved, Rejected, Completed; step states Pending, Approved, Rejected,
Info requested, Not reviewed. Reason labels: Medical, Personal, Emergency.

---

## 4. Screen inventory (everything that exists)

| Route | Role | Purpose | States rendered in code |
|---|---|---|---|
| `/` | public | Landing: hero, 4-step flow, 4 roles, 3 security guarantees, closing CTA | static |
| `/login` | public | Sign in; `?next=` honored and sanitized | idle, field errors, form error, pending |
| `/register` | public | Student self-registration incl. residency select | idle, field errors, error, needs-email-confirmation |
| `/forgot-password`, `/reset-password` | public | Password recovery | idle, errors, success |
| `/student` | applicant | Dashboard: account, 5 recent applications, 5 recent notifications, unread count, CTA row, live poll | loading, error, empty, populated |
| `/student/apply` | applicant | Application form | ineligible notice, rules-load failure, form, field errors, submit error |
| `/student/requests` | applicant | Full application history | error, empty, populated |
| `/student/requests/[id]` | applicant | Timeline, chain, remarks, documents, answer-info form | not-found, info-requested banner, chain, actions |
| `/student/passes` | applicant | Issued passes list | error, empty, populated |
| `/student/passes/[id]` | applicant | QR + validity + print/download | valid, expired, revoked, not-found |
| `/approver/requests` | faculty, hod | Review queue (reachable step only) | error, empty, populated |
| `/approver/requests/[id]` | faculty, hod | Full application + document preview + decision panel | error, not-found, panel shown / withheld |
| `/approver/history` | faculty, hod | Own decision history with processing time | error, empty, populated |
| `/verify` | security, admin (+ anonymous read-only) | Gate verification and event recording | 8 verdicts, recorded banners, error codes, no-probe |
| `/admin/departments` `/[id]` | admin | Department CRUD | list, form, errors, delete-guard |
| `/admin/users` `/[id]` | admin | Staff/student accounts, search, role filter, create, edit, reset password, activate/deactivate | list, empty, form, errors, generated password |
| `/admin/rules` `/[id]` | admin | Approval rules per department × reason | list, create/edit, unsupported-chain notice |
| `/admin/analytics` | admin | Volume, decision-time, approval rate, breakdown, overdue | error, empty, populated |
| `/admin/audit` | admin | Append-only audit log with filters + pagination | error, empty, populated |
| `/admin/documents` | admin | Retention preview + purge | count, error, dry-run |
| `error.tsx`, `loading.tsx`, `not-found.tsx` | all | Global boundaries | — |

---

## 5. Navigation model — the single most important structural fact

There is **no global shell and no persistent per-role navigation**. `AppHeader` renders the brand
(link to `/`) and one `right` slot that each page fills independently. `AppFooter` is static.

- **Admin** is the only role with real navigation: `AdminNav`, six tabs, active state via
  `usePathname`, `aria-current`. Every other page navigates by buttons inside content.
- **Student**: no nav. `/student` header = *Sign out* only; the way forward is three buttons inside
  the "Gate-pass applications" card (*New application*, *My passes*, *Applications*).
- **Approver**: `/approver/requests` header = *Request a gate pass*, *History*, *Sign out*. No nav,
  no queue badge, no way to reach the student side contextually.
- **Security**: `/verify` is a single-purpose page; header = *Sign out* (or *Sign in* when
  anonymous). "Verify another pass" appears at the bottom.

Consequences are audited as UX-001 and UX-010 — this section is the evidence base for both.

---

## 6. Security architecture as a UX surface

The authorization model is not just backend plumbing; it directly shapes what users can and cannot
see, and several UX problems are really "the model surfacing at the wrong moment".

| Guarantee | UX consequence |
|---|---|
| Postgres RLS + `SECURITY DEFINER` is the authority | The UI *hides* what the DB would refuse. When hiding is imperfect, the user meets a server error instead of a disabled control (UX-003, UX-004). |
| `/verify` never shows reason, explanation or documents | Gate staff cannot judge "is this medical leave realistic" — deliberate; the guard's job is identity + window only. |
| QR token is hash-only; QR is a bearer credential | The pass page must warn "anyone holding it can leave under your name" — it does. |
| Signed URLs, audited, ≤5 min | Approver document preview is a deliberate extra click + new tab; students can preview their own uploads via the same route. |
| Append-only ledgers | Nothing can be undone. That is why UX-006 (no confirmation on terminal reject) and UX-008 (no student withdrawal) matter more than they would elsewhere. |
| Deactivation is the only removal path | Admin "delete user" fails for anyone with history; the UI must steer to deactivate. |
| Rate limiting on auth and gate routes | A guard who retries too fast can be throttled at the gate; not yet observed in the UI. |

---

## 7. Implementation status

| Area | Status | Evidence |
|---|---|---|
| Auth (sign in, register, reset, role landing, guards) | Implemented | T-02/T-20, `lib/auth/*`, `middleware.ts` |
| Student submit → track → answer → pass → print | Implemented | T-06/T-07/T-10, all `/student/*` |
| Approver queue/detail/decision/history | Implemented | T-08/T-09; **no filters/pagination** in code despite T-08 wording |
| Gate verify + record | Implemented | T-11, `0035`/`0036` (8 verdicts incl. `not_yet_valid`) |
| Admin departments/users/rules/analytics/audit/documents | Implemented | T-12a–T-12c, T-21 |
| Email delivery | Built, **not live** (no provider key) — in-app notifications are the source of truth | KI-003 |
| Cloud deployment | **Not live** — schema pushed, app awaiting keys/QR secret | KI-002, T-19 🟡 |
| Roll-number → department automation | **Not built** — admins assign departments manually | KI-001 |
| Auto camera QR scanning | **Deferred by decision** (D-005); URL flow on any phone works | KI-005 |
| Pass print template (institutional layout, logo, signature blocks) | Interim browser-print stylesheet only | KI-004 |

**One doc-vs-code discrepancy worth carrying into design work:** T-08's acceptance criteria claim the
queue has "list + filters"; `app/approver/requests/page.tsx` implements neither.

---

## 8. Design constraints already committed

These are decisions, not preferences — UX proposals must respect them or argue explicitly.

- **Brand:** MPGI navy `#003366` primary, gold `#F7AF2F` accent, Poppins only, light-mode only
  (D-012, D-027). Tokens live in `app/globals.css`.
- **shadcn-style primitives** (`Button`, `Card`, `Input`, `Select`, `Table`, …) with
  `render={<Link/>}` composition; no second component vocabulary.
- **Mobile:** tables collapse to cards below `md`; interactive targets are 44 px on coarse pointers;
  header brand link is already `min-h-11`.
- **Print:** `@media print` A4 pass sheet; `.no-print` hides the action row.
- **Accessibility:** skip link, `main#main-content`, `aria-busy` loading boundary, `role="alert"` on
  all 12 load-failure branches, `role="status"` live regions on `/verify` verdicts and the poll,
  pausable auto-refresh for WCAG 2.2.2. An axe/QA pass has already been run (KI-031/034).
- **Copy tone:** institutional, plain, second person; error copy is actionable and never leaks
  Postgres internals (`friendlySubmitError` allowlist).
- **No placeholder affordances:** a control that cannot complete must not look operable (AGENTS.md).

---

## 9. Confirmed by the product owner (2026-12-08)

These are answers, not assumptions. They supersede any conflicting reading earlier in this document.

| # | Confirmed fact | Consequence |
|---|---|---|
| C-1 | Students should choose their department at registration (B.Tech CSE / AI / Data Science, BCA, MCA); admins may also change it. | The signup screen must gain a department field. The current five-field form is the root cause of the "signed up, cannot submit" state. |
| C-2 | Hostellers **may** leave campus and need either warden or HOD approval. | The shipped exclusion of hostellers is wrong policy. Eligibility, chain, copy and the hosteller journey all change. |
| C-3 | Either the warden or the HOD may approve a hosteller's request — one approval is enough. | Needs an "any one of two approvers" step, which the fixed chain cannot currently express. |
| C-4 | Warden is a **new account type**, provisioned by the admin. | Sixth role: schema, RLS, functions, admin screens, routing, queue, notifications, audit labels. |
| C-5 | Only **faculty** file their own gate passes; HOD does not. A TnP Head may exist. | UX-002 becomes a targeted fix (return path for faculty, hide the action for HOD), not a shell redesign. |
| C-6 | Reviewers use laptop and phone equally. | Reviewer screens need parity, not mobile-as-afterthought. |
| C-7 | The target is **full rollout**, with 800+ students plus staff. | Scale issues are launch blockers, not polish. Adoption, training and migration are in scope. |

**Still unknown after Round 2:** requests per day (only the population was given), wardens per hostel,
who the TnP Head is as an account, whether a pass should be capped per student ("as many as they
wish" was stated, which may or may not be intended policy), and the timeline.



## 10. Assumptions I am making (not verified)

These are explicit so they can be corrected rather than silently believed.

| # | Assumption | Why it matters | How to test |
|---|---|---|---|
| A-1 | Most students use a phone, often on campus Wi-Fi, sometimes on low bandwidth | Drives mobile-first form and nav decisions | Ask; check analytics once live |
| A-2 | Faculty review in short bursts between classes, not in a scheduled block | Drives queue scanning density and "decide now" ergonomics | Ask; observe |
| A-3 | Gate staff are standing, hurried, one-handed, sometimes in sunlight | Drives `/verify` legibility and tap size | Observe at a gate |
| A-4 | Students mostly file medical reasons, not personal | Drives default reason and form emphasis | Ask the office for last year's paper mix |
| A-5 | The administration office is the de-facto help desk (no student-facing support channel) | Explains why every dead end currently says "contact the administration" | Ask |
| A-6 | Approval chains are almost always Faculty → HOD; the other three presets are rare | Drives how much chain-configuration UI effort is justified | Ask; check `approval_rules` data |
| A-7 | A student typically applies a few times per semester, not weekly | Drives whether memorability or efficiency matters more | Ask |
| A-8 | Peak load is morning (departures) and evening (returns) | Drives gate-screen performance expectations | Ask security |

**No user interview, usability test, support-ticket review or analytics read has been performed.**
Every user-behaviour statement in this document and in `UX_AUDIT.md` is either code-derived or an
assumption above.
