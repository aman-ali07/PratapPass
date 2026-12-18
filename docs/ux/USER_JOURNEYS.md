# USER_JOURNEYS — PratapPass

**Document type:** UX discovery — end-to-end journeys as the code actually routes them
**Method:** traced against the real routes, server actions, guards and SQL transitions
**Date:** 2026-12-08

> Every step below is what the code does. Anything about how a person *feels* or *chooses* is an
> assumption and is deferred to `UX_QUESTIONS.md`. Friction markers map to issue IDs in `UX_AUDIT.md`.

**Legend:** → next step · ⚠ friction (cited) · ⛔ journey cannot continue · ⏸ needs someone else

---

## J-1 · The primary student journey (day scholar, happy path)

The journey the product exists for. Assume the admin has already assigned a department and rules
exist for Medical and Personal (the realistic steady state).

| # | User action | System response | Notes |
|---|---|---|---|
| 1 | Opens the site on a phone | `/` landing: hero, 4-step explainer, 4 roles, security guarantees, *Create account* / *Sign in* | Public; no portal entry for signed-in users on this page |
| 2 | *Create account* | `/register` — full name, roll number, residency, email, password | ⚠ UX-012 residency is consequential and self-uncorrectable |
| 3 | Picks *Day scholar*, submits | If email confirmation is on: "needs-email-confirmation" state, instructs to sign in later | Local config mirrors production (min 8 chars, confirmations on) |
| 4 | Confirms email, signs in | `action` → `landingPathForRole` → `/student` | ⏸ admin must have assigned department, or step 8 fails (KI-001) |
| 5 | Reads dashboard | Account card, "Gate-pass applications" card (5 recent), notifications (5 + unread count), CTA row, live poll | ⚠ UX-001 no persistent nav; ⚠ UX-002 if staff; ⚠ UX-008 notification cap |
| 6 | *New application* | `/student/apply` — reason, departure, expected return, explanation, optional/required document | ⚠ UX-004 no department check; ⚠ UX-010 no time constraints; ⚠ UX-005 unavailable reason still selectable |
| 7 | Fills form, attaches a medical PDF, submits | Zod validates → server action → `fn_submit_application` creates application + steps → redirect to `/student/requests/[id]` | Failure keeps every field (KI-032) except file/password |
| 8 | Waits | Dashboard poll refreshes; notification arrives on decision | Typical wait: hours; reviewer-dependent |
| 9 | Reviewer approves step 1 | Status → `under_review`; next step pending | Student sees the same detail page with a new badge |
| 10 | HOD approves final step | Status → `approved`; `gate_passes` row minted with window; notification | |
| 11 | Opens *My passes* → the pass | `/student/passes/[id]`: QR image, pass code, validity window, holder identity, print/PNG/SVG | ⚠ UX-P04 "download PNG" is not framed as "save to photos" |
| 12 | Walks to the gate, shows the QR | Guard opens the URL → `/verify` → verdict `valid` → records exit | `/verify` shows identity + window only |
| 13 | Returns | Guard rescans, records return → application `completed` | Dashboard shows completed |

**Friction count on the happy path:** 5 verified ⚠ and 2 potential. None of them *stop* the journey
today — but UX-004 stops it for every student who has not yet been assigned a department, which is
the default after self-registration.

---

## J-2 · The hosteller journey (a journey the product refuses)

> **Status update — 2026-12-08.** The owner confirms hostellers may leave campus and need warden or
> HOD approval. This journey is therefore **not a rule the product should keep** — it is a rule the
> product has wrong. The journey below documents today's behaviour; the target journey is
> hosteller → (warden or HOD) → pass, pending Q2d.

| # | User action | System response |
|---|---|---|
| 1 | Registers, chooses *Hosteller* | Allowed; account created as `student` |
| 2 | Signs in | `/student` dashboard renders, with a static note: hostellers arrange outings with their warden |
| 3 | Headers *New application* is **absent** on the dashboard | Correct — the dashboard gates on `canRequestGatePass` |
| 4 | Opens *Applications* | ⚠ **UX-003**: empty state offers *New application* unconditionally |
| 5 | Taps it | `/student/apply` → ineligible → `redirect(landingPathForRole)` → `/student`, **no message** |
| 6 | Tries again | Same loop |

This is the clearest example in the product of a control that cannot complete but looks operable.
The dashboard is right; the history page was not updated when eligibility was introduced.

---

## J-3 · The newly registered student who was never assigned a department

| # | User action | System response |
|---|---|---|
| 1 | Registers as day scholar | Account + profile created; `department_id = NULL` (KI-001) |
| 2 | Dashboard | Renders normally; *New application* is **shown** (eligibility check ignores department) |
| 3 | Fills the whole form, attaches a document | Form is fully operable |
| 4 | Submits | ⛔ `fn_submit_application` raises; `friendlySubmitError` shows "Your profile is missing a department assignment — contact the administration" |
| 5 | Asks the administration office | ⏸ admin assigns department in `/admin/users/[id]` |
| 6 | Retries | Succeeds |

**UX-004.** The failure is knowable before the form is drawn, and the user has already done the work
(including an upload). This is the *default* first-run experience, not an edge case.

---

## J-4 · The reviewer journey (faculty)

| # | User action | System response |
|---|---|---|
| 1 | Signs in | `landingPathForRole` → `/approver/requests` (there is no `/approver` dashboard) |
| 2 | Sees the queue | Pending steps reachable by their role, one row per application, newest first | ⚠ UX-006 no search/filter/sort/pagination; emergencies unmarked |
| 3 | Opens an application | Full detail: student, department, reason, explanation, timeline, chain, remarks, document preview (signed URL, 300 s) | ⚠ UX-P09 expired preview |
| 4 | Reads the document | New tab; must return to the original tab |
| 5 | Chooses a decision | Panel is **pre-set to Approve**; radio cards for Approve / Request info / Reject | ⚠ UX-007 default is permissive |
| 6 | Submits | Server function is the authority; stale double-submit re-syncs with a banner |
| 7 | Next application | Queue re-renders | |

**The dual-role trap:** if this faculty member wants to file their *own* pass, the header link takes
them to `/student/apply` → `/student` → *Sign out*. There is no link back to the queue (UX-002).
Their reviewer work is now three deliberate steps away.

---

## J-5 · The HOD journey, including emergencies

| # | User action | System response |
|---|---|---|
| 1 | Signs in | `/approver/requests` — same surface as faculty, filtered to the HOD step |
| 2 | Queue | Contains routine step-2 items **and** emergencies (which skip faculty) | ⚠ no visual difference; the highest-urgency item looks identical to the lowest |
| 3 | Opens an emergency | Reason label is "Emergency"; chain shows a single HOD step |
| 4 | Decides | Same decision panel, same approve-first default |
| 5 | Approves | Pass minted immediately; no faculty step to wait for |
| 6 | Also files their own pass | Same dual-role trap as J-4 |

---

## J-6 · The gate journey (security)

| # | User action | System response |
|---|---|---|
| 1 | Stands at the gate; student presents a QR | Guard opens the phone camera **outside** the app and follows the URL (no in-app scanner — D-005) | ⚠ UX-P03 per-scan cost, tab loss in a queue |
| 2 | `/verify` loads | If signed in as security: verdict card. If anonymous: read-only verdict with sign-in prompt to record |
| 3 | Reads the verdict | Eight states: valid, not yet valid, expired, revoked, checked out, returned, rejected, unknown code |
| 4 | Records exit | Buttons appear only for security/admin; confirmation banner; ledger append-only |
| 5 | Student returns | Rescan, record return → application `completed` |
| 6 | Next student | "Verify another pass" at the bottom | ⚠ UX-P02 absolute timestamps require mental arithmetic |

The gate page never shows the reason, explanation or document. That is a deliberate privacy decision
and should stay that way — but it means the verdict must be *instantly* legible, which is where
UX-P02 matters.

---

## J-7 · The admin bootstrap journey (first install)

| # | User action | System response |
|---|---|---|
| 1 | Signs in with the bootstrapped admin account | `/admin` → `/admin/departments` |
| 2 | Creates departments | CRUD with delete guard (departments with history cannot be deleted) |
| 3 | Must know to create rules next | ⚠ **UX-P06**: nothing in the UI says rules gate student submissions. If skipped, every student hits UX-005 |
| 4 | Creates approval rules | Department × reason → chain preset (5 options), validity hours, document-required toggle |
| 5 | Creates/imports users | `/admin/users`: search, role filter, create staff, edit student department + residency | ⚠ UX-014 100-row cap |
| 6 | Monitors | Analytics (volume, decision time, approval rate, breakdown, overdue) and Audit (filters + pagination) |
| 7 | Maintenance | Documents retention: count → dry run → purge |

The bootstrap order that makes the product work — departments → rules → users — lives in
`docs/GO_LIVE.md`, not in the product.

---

## J-8 · Recovery journeys (where users actually get stuck)

| Situation | Path available today | What is missing |
|---|---|---|
| Forgot password | `/forgot-password` → email → `/reset-password` | Fine, except email delivery is not live (KI-003) — locally, recovery relies on the CLI |
| Wrong residency declared | ⏸ admin edits `/admin/users/[id]`; unused passes revoked, in-flight apps closed (KI-030/T-26) | The student is never told this path exists (UX-012) |
| Application needs info | Reviewer chooses *Request info* → student sees banner + answer form → resubmits | Works; notification only visible in the 5-item window (UX-008) |
| Application rejected | Read remarks, stop | ⚠ UX-P07 no "what now" |
| Pass expired / revoked | Pass detail states it plainly | No guidance on re-applying |
| Document preview expired | Reopen from the application | ⚠ UX-P09 no in-page explanation |
| Load failed | Refresh the browser | ⚠ UX-013 no retry control |
| Signed-in user clicks the logo | Public landing page | ⚠ UX-011 two-hop recovery |

---

## Cross-journey observations

1. **The happy path is sound.** Steps 1–13 of J-1 complete without a dead end for a correctly set-up
   account. The friction is concentrated at the *edges*: first run (J-2, J-3), role switching (J-4),
   urgency (J-5), and recovery (J-8).
2. **Two journeys are structurally blocked, not merely awkward** — the hosteller loop (J-2) and the
   no-department submit (J-3). Both are UX-visible and both are fixable in the UI without a schema
   change.
3. **The reviewer surface is where time is spent repeatedly**, and it is the least instrumented: no
   filters, no urgency ordering, an approve-first default. This is the highest-leverage area after
   the two blockers.
4. **Navigation is re-invented per page**, so every journey's "go back" step is a different control.
   One shared applicant nav would collapse UX-001, UX-002 and part of UX-011 at once.
5. **Nothing in the product explains the system to the person inside it.** Rules, residency
   correction, department assignment and bootstrap order are all documented in markdown, not in the
   interface.
