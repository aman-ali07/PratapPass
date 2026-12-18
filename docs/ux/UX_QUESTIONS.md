# UX_QUESTIONS — PratapPass

**Document type:** UX discovery — interview log
**Purpose:** record every question asked, the answer given, the decision it unlocked, its impact on the
design, and what uncertainty remains. Nothing here is invented: an unanswered question stays
`unanswered`, and an assumption that was never confirmed stays `unresolved`.
**Date opened:** 2026-12-08

## Status key

| Status | Meaning |
|---|---|
| `unanswered` | Asked, no reply yet. |
| `answered` | The user gave a direct answer. |
| `partially answered` | A reply narrowed it but left a material gap. |
| `unresolved` | The reply was a belief/estimate, not a confirmed fact. Carry forward as a risk. |
| `deferred` | Consciously postponed; will not block the current decision. |
| `dropped` | No longer relevant because another answer made it moot. |

---

# Round 1 — Ground truth, priority, and scope of change

**Why this round exists:** the audit found two *structurally blocked* journeys (hosteller loop
UX-003, no-department submit UX-004) and one *repeated-cost* surface (the reviewer queue UX-006).
Whether those are the right things to fix first depends on facts only the product owner has. These
four questions decide sequencing and how far the strategy may reach.

---

## Q1 — How does a self-registered student actually get a department today?

**Asked:** 2026-12-08
**Why it matters:** `handle_new_user` leaves `department_id` NULL for every self-registered student
(KI-001). `fn_submit_application` then refuses the submission. `app/student/apply/page.tsx` does not
check for it, so the student fills the whole form (+ possibly uploads a document) before failing.
If manual assignment is a short-term bridge, this is a **UI patch** (block the form early, explain
the wait). If it is the operating model for a term or more, it is a **first-run design problem** —
the product's first minute is "registered, cannot do the one thing the app is for".

**Possible answers**
- (a) Manual, one student at a time, and it will stay that way for a while.
- (b) Manual now, automated roll-number mapping is coming soon.
- (c) It is already handled outside the app (spreadsheet / bulk SQL) and students rarely hit the gap.
- (d) Other — describe.

**Answer:** `answered` (2026-12-08) — *"Student can select the department at the time of registration,
whether it's B.Tech CSE / AI / Data Science or BCA or MCA — but along with it the admin also has the
power to change and assign the department."*
**Decision:** Department selection at registration is **required product behaviour**, with an admin
override retained.
**Impact:** reframes UX-004 from "explain the wait" to "ask the question at signup". If department is
captured at registration, the default first-run state stops being "registered, cannot submit", and
the admin's manual assignment becomes an exception rather than the norm.
**Remaining uncertainty (important):** the current build **does not do this**. The registration screen
asks full name, roll number, residency, email, password — no department — and the database leaves
`department_id` empty for every self-registered student (KI-001). So the answer describes the
intended behaviour, not the shipped behaviour. Confirm in Q1b whether this is a change to be built.
Also unknown: whether department selection should be a free list of programmes or tied to the
existing departments table, and who maintains that list.

---

## Q2 — Have you actually seen the hosteller loop or the "ineligible applicant" bounce happen?

**Asked:** 2026-12-08
**Why it matters:** `/student/requests` offers *New application* unconditionally, while `/student`
correctly hides it for hostellers and residency-null students. Tapping it redirects to the dashboard
with no message (UX-003). If hostellers never reach this page, it is a correctness bug with low
exposure. If they do, it is the most confusing moment in the product: a button that looks operable
and silently returns you where you started.

**Possible answers**
- (a) Yes — reported by students or the administration office.
- (b) No reports, but hostellers do sign in and browse.
- (c) Hostellers essentially never sign in; the account is created and abandoned.
- (d) Other — describe.

**Answer:** `partially answered` (2026-12-08) — the user did not understand the question and asked for
a plain-language explanation: *"I did not understand that, make me understand in simple words, I'm a
non-technical person (do not close it)."* Re-asked as Q2b.
**Decision:** pending Q2b.
**Impact:** still determines severity of UX-003; the question is open by the user's request.
**Remaining uncertainty:** whether any hosteller has actually met the silent bounce.

---

## Q3 — Which surface hurts most right now: student submitting, approver deciding, or gate verifying?

**Asked:** 2026-12-08
**Why it matters:** the three surfaces have very different fix economics.
- **Student** fixes are mostly presentational (nav, eligibility, time hints) and carry low risk.
- **Approver** fixes touch a scanning surface used many times a day; the queue has no
  search/filter/sort and emergencies are visually identical to routine requests (UX-006). This is
  where repeated time is lost.
- **Gate** fixes (relative expiry, in-app scanner) carry device/field constraints I cannot see from
  the code.

Committing to one first is better than a shallow pass over all three.

**Possible answers**
- (a) Student — most complaints and the loudest stakeholder.
- (b) Approver — faculty/HOD time and emergency latency.
- (c) Gate — queues at the gate, guard confusion.
- (d) All three roughly equally.
- (e) Other — describe.

**Answer:** `partially answered` (2026-12-08) — same request: plain-language explanation needed before
answering. Re-asked as Q3b.
**Decision:** pending Q3b.
**Impact:** sequencing of the strategy; what Phase 7's "must-fix" set contains.
**Remaining uncertainty:** whether "hurts" means complaints, measured delay, or political pressure.

---

## Q4 — Do faculty and HOD actually file their own gate passes?

**Asked:** 2026-12-08
**Why it matters:** `lib/auth/applicant.ts` admits faculty and HOD, so the *Request a gate pass*
button in `/approver/requests` sends them into the student portal. From there the only header action
is *Sign out*; there is no link back to the queue (UX-002). Two readings:
- If staff genuinely use it, they are dual-role users and deserve one coherent shell (role switcher
  or a shared nav), not two disconnected portals.
- If it is an accidental consequence of shared applicant code, the honest fix is to remove the entry
  point rather than build navigation for a journey nobody takes.

**Possible answers**
- (a) Yes, routinely — staff need their own out-passes.
- (b) Occasionally, at most.
- (c) No — it was inherited from the shared applicant logic and should probably not exist.
- (d) Not sure.
- (e) Other — describe.

**Answer:** `answered` (2026-12-08) — *"Only Faculty will file their own gate passes, not HOD or some
head — maybe TnP Head."*
**Decision:** Faculty keep the entry point and therefore need a way back to the review queue. HOD does
not file in practice, so the same entry point on the HOD queue is misleading and should be removed or
restricted.
**Impact:** UX-002 becomes a targeted fix, not a whole navigation redesign: one conditional return
link for faculty, and hiding the action for HOD. No role switcher or unified shell is justified.
**Remaining uncertainty:** the TnP Head — is that a staff account, which role would it hold, and does
it file for itself or only approve? Not covered by the current five roles.

---

## Q1b — Confirm: should department be asked at registration? (plain language)

**Asked:** 2026-12-08
**Why it matters (in simple words):** today's registration screen asks only five things — full name,
roll number, hostel-or-day-scholar, email, password. It does **not** ask for a department. That is
exactly why a new student can finish signing up and then find they cannot submit anything. If the
department question is added to registration, the problem disappears at the root. Your answer
described how it *should* work; this question checks whether you want it built now.

**Possible answers**
- (a) Yes — add the department choice (B.Tech CSE / AI / Data Science, BCA, MCA) to registration, with
  the admin still able to change it later.
- (b) It already works somewhere and I have seen it — then I need to know where, because the code I
  read does not have it.
- (c) Not now — keep the current model where the admin assigns the department.

**Answer:** `unanswered`
**Decision:** —
**Impact:** if (a), UX-004 is fixed at source and the admin's manual assignment becomes an exception.
If (c), the strategy must design the waiting state instead.
**Remaining uncertainty:** who maintains the programme list, and whether "department" in the database
and "programme" (B.Tech CSE vs BCA) are the same thing or two levels.

---

## Q2b — Re-asked in plain language: has a hosteller ever got stuck on "New application"?

**Asked:** 2026-12-08
**The question in simple words:** there are two kinds of students. **Day scholars** live off campus and
are allowed to ask for a gate pass. **Hostellers** live in the hostel and are *not* — for them the app
is not the right route; they arrange outings with their warden. The home screen already knows this and
hides the "New application" button for hostellers. But the **Applications** (history) page still shows
that button to everyone. If a hosteller taps it, the system simply puts them back on the home screen
without a word — like a door that opens and then quietly closes behind you. I only know this from
reading the code. **My question: has this actually happened to a real hosteller and confused them, or
is it only something I found on paper?**

**Possible answers**
- (a) Yes — a hosteller (or the office) told us the button did nothing / sent them back.
- (b) No complaints, but hostellers do log in and click around.
- (c) Hostellers basically never log in; the account is created and forgotten.
- (d) I don't know — nobody has tracked it.

**Answer:** `partially answered` (2026-12-08) — *"If it exists, everyone has an equal right to use the
Application page, but I'm not certain what this page does — explain it and ask again."* Re-asked as
Q2c after a plain-language map of the screens.
**Decision:** pending Q2c.
**Impact:** this is not only a copy question. "Everyone has an equal right" may mean the rule itself
should change (hostellers allowed to apply), which is a policy decision, not a UI tweak. Q2c separates
the two.
**Remaining uncertainty:** whether the business rule "hostellers do not use this app" is fixed or
negotiable.

---

## Q3b — Re-asked in plain language: which group is in the most pain today?

**Asked:** 2026-12-08
**The question in simple words:** the app serves three groups doing three different jobs.
1. **Students** — filling in the request form and showing the pass at the gate.
2. **Teachers and HODs** — opening the list of requests and approving or rejecting them.
3. **Security guards** — checking the QR at the gate and marking exit and return.

I can do a really good job on one of these first, or a shallow job on all three. **Which group is
complaining the most right now?** For example: students saying "the form didn't work", teachers saying
"I can't find that student's request", or guards saying "the QR wouldn't open".

**Possible answers**
- (a) Students — the loudest complaints come from them.
- (b) Teachers / HODs — approving takes too long or the list is hard to use.
- (c) Security — queues or confusion at the gate.
- (d) All three roughly the same.
- (e) None yet — it hasn't gone live enough to know.

**Answer:** `answered` (2026-12-08) — *"All three equally."*
**Decision:** the strategy must be a balanced, cross-surface release rather than one deep fix in a
single area. The must-fix set spans student, approver and gate.
**Impact:** sequencing changes — instead of picking one surface, the plan groups fixes so that each
role gets a visible improvement in the same pass, which is also safer for adoption ("everyone sees
something better" beats "students only").
**Remaining uncertainty:** "equally" is a judgement, not a measurement. When it goes live, complaints
per role should be counted so the next round can be prioritised on evidence.

---

## Q2c — What should a hosteller see on the Applications page?

**Asked:** 2026-12-08
**What the page is, in simple words:** after a student signs in, the home screen has a button called
**Applications**. It opens a list of every gate-pass request that student has ever made — date,
reason, and current status ("submitted", "approved", "rejected"). It is a **history list**, not a
form. When the list is empty, the page shows a "New application" button so the student can start one.

**The conflict:** the rule today is that hostellers do not use this app at all — they arrange outings
with the warden. The home screen respects that rule and hides "New application" from them. The history
page does not, so a hosteller who opens it sees a button that cannot work. Your answer — *"everyone
has an equal right to use the Application page"* — fits two very different fixes:

**Possible answers**
- (a) **Keep the rule, be honest on the page** — hide the button for hostellers and say in place:
  "Your account is registered as a hosteller; gate passes are arranged with your warden."
- (b) **Keep the button, explain instead of bouncing** — let the tap lead to a clear message rather
  than silently returning to the home screen.
- (c) **Change the rule** — hostellers should be able to request gate passes too. This is a policy
  change, not a screen change: the database currently refuses them.
- (d) **Hide the history page** from hostellers — they have nothing to see there.

**Answer:** `answered` (2026-12-08) — *"Hostellers live in the hostel, so they need either warden or
HOD approval for a gate pass. Hostellers can also go outside of the campus."*
**Decision:** **option (c) — the rule changes.** Hostellers are legitimate users of the product and
must be able to request a gate pass. The current "hostellers are excluded" behaviour is wrong, not
merely badly explained.
**Impact:** large. This is no longer a button fix. It touches:
- the eligibility rule (`lib/auth/applicant.ts`, `fn_submit_application`, migrations 0032/0033);
- the approval chain — "warden **or** HOD" is a different path from Faculty → HOD, and there is no
  warden role in the product today (roles are student, faculty, hod, security, admin);
- the dashboard copy that currently tells hostellers to go to their warden instead of applying;
- the journey J-2 in `USER_JOURNEYS.md`, which is now a broken product rule rather than a broken
  screen.
**Remaining uncertainty (blocking):** who the "warden" is inside the system, and whether warden and
HOD are alternatives (either one suffices) or two sequential steps. Asked as Q2d.

---

## Q2d — What is the hosteller approval path inside the app?

**Asked:** 2026-12-08
**Why it matters (plain words):** the app knows five kinds of accounts — student, faculty, HOD,
security, admin. There is **no warden account**. So "warden or HOD approval" has to be translated into
one of a few concrete paths before anything can be designed. This decides whether the change is a
screen fix or a workflow change.

**Possible answers**
- (a) **HOD only** — the hosteller's request goes straight to the HOD; the warden's permission is
  handled on paper/WhatsApp, outside the app.
- (b) **Warden as a new role** — add a warden account type; the request goes hosteller → warden → HOD.
- (c) **Warden as a faculty account** — the warden is simply a staff member given the faculty role and
  sits at step 1, identical to the day-scholar chain.
- (d) **Either warden or HOD, whichever acts first** — one approval is enough.
- (e) Other — describe it.

**Answer:** `answered` (2026-12-08) — *"Either one approves."* A single approval from **either** the
warden **or** the HOD is sufficient; they are alternatives, not sequential steps.
**Decision:** a hosteller's request needs an "any one of two approvers" step. Day scholars keep the
existing Faculty → HOD chain unless told otherwise.
**Impact:** this cannot be expressed by the current fixed chain, where each step has exactly one
approver role in a fixed order. It needs a step that any member of a defined approver pool can
satisfy. It also means wardens must exist as approvers — and the product does not model them (Q13).
**Remaining uncertainty:** who a warden is as an account (Q13); whether the HOD and warden see the same
queue or separate ones; what happens if both act at once.

---

# Round 2 — The new hosteller flow, scale, and the definition of "done"

**Why this round exists:** Round 1 changed the product's scope — hostellers must be able to apply, and
either a warden or the HOD may approve. That cannot be designed until the warden exists as an account.
The rest of the round sizes the work: how many requests, on what device, and what this phase is
actually supposed to deliver.

---

## Q13 — Who is a "warden" inside the system?

**Asked:** 2026-12-08
**Why it matters (plain words):** the app currently has five account types and none of them is
"warden". If either a warden or the HOD can approve, the system has to know which accounts count as
wardens — otherwise it cannot show them the right requests.

**Possible answers**
- (a) A new account type called **warden**, created by the admin like faculty and HOD.
- (b) An existing **faculty** account marked as a warden (one extra tick-box on the account).
- (c) The **HOD** acts as the warden — no separate person.
- (d) Wardens are outside the app entirely; only the HOD approves inside it.
- (e) Other — describe.

**Answer:** `answered` (2026-12-08) — *"A new warden account type."*
**Decision:** add **warden** as a sixth role, provisioned by the admin like faculty and HOD.
**Impact:** schema role enum, RLS policies and SECURITY DEFINER functions, admin user form and list
filter, landing path, approver queue visibility, notification targeting, audit log actor labels.
**Remaining uncertainty:** one warden per hostel or one for all hostels; whether wardens may see the
medical document (they approve the leave, so presumably yes); whether wardens also approve day
scholars (no — day scholars keep Faculty → HOD).

---

## Q14 — How many gate-pass requests arrive on a normal day, and when?

**Asked:** 2026-12-08 (promoted from backlog Q6)
**Why it matters (plain words):** this decides whether the teacher's request list needs searching,
paging and urgency sorting, or whether a simple list is genuinely enough. It also tells us whether the
gate will see a queue at a particular hour.

**Possible answers**
- (a) Under 10 a day — a simple list is fine.
- (b) 10–50 a day — filters start to matter.
- (c) 50–200 a day — paging and search are essential.
- (d) More than 200 a day.
- (e) No idea yet.

**Answer:** `partially answered` (2026-12-08) — *"A single student or faculty can get as many passes as
they wish. There are more than 800+ students, excluding others."*
**Decision:** plan for the **full student body (800+ accounts, plus staff)**, not a single department.
**Impact:** at this population the reviewer queue cannot stay an unbounded flat list; the admin user
list's 100-row cap (UX-014) becomes a real blocker; gate-page performance matters; and "as many passes
as they wish" implies there is no per-user cap today, which is a policy question separate from UX.
**Remaining uncertainty:** requests **per day** was not answered — the 800+ figure is the population,
not the rate. Volume per day still needs a number (or will be measured after launch).

---

## Q15 — Do teachers approve on a laptop, or on a phone between classes?

**Asked:** 2026-12-08 (promoted from backlog Q7)
**Why it matters (plain words):** a queue designed for a wide laptop screen looks very different from
one designed for a thumb on a phone. Getting this wrong makes the most-used screen worse for the
people who use it most.

**Possible answers**
- (a) Mostly laptop, in an office.
- (b) Mostly phone, between classes.
- (c) Both, roughly equally.
- (d) Don't know.

**Answer:** `answered` (2026-12-08) — *"Both equally."*
**Decision:** reviewer screens must be designed for laptop **and** phone parity, not mobile-as-an-
afterthought.
**Impact:** the queue's primary layout must be a card list that reads well on both, with filters that
collapse to a bottom sheet on phone; no hover-only affordances; row actions reachable one-handed.
**Remaining uncertainty:** whether HODs differ from faculty in their device habit.

---

## Q16 — What is this phase supposed to deliver: a demo, a pilot, or full rollout?

**Asked:** 2026-12-08 (promoted from backlog Q12)
**Why it matters (plain words):** a demo needs the story to be convincing; a pilot needs the core
journey to work for real people with a fallback; full rollout needs everything, including the parts
that only matter at scale. The strategy should be sized to the real target, not to the biggest
possible one.

**Possible answers**
- (a) A demo for management / stakeholders.
- (b) A pilot with one department or one hostel.
- (c) Full rollout to the whole institution.
- (d) Not decided yet.

**Answer:** `answered` (2026-12-08) — *"Full rollout."*
**Decision:** the strategy is sized for **institution-wide rollout**, not a demo. Scale, adoption,
training, migration and support must be part of the plan.
**Impact:** demo-only shortcuts are out. The 100-row admin cap, unbounded reviewer queue, missing
department-at-signup and the hosteller exclusion all become go-live blockers rather than polish.
**Remaining uncertainty:** timeline; whether the paper process runs in parallel during rollout; who
trains wardens and faculty.

---

---

# Backlog — questions to ask in later rounds (not yet asked)

Kept visible so the interview stays coherent and never repeats itself. Each line names the evidence
that motivated it; none of these has been put to the user.

| ID | Round | Question | Motivated by | Why it is deferred |
|---|---|---|---|---|
| Q5 | 3 | What is the ratio of medical to personal to emergency requests in a normal month? | UX-P05, UX-005, form emphasis | Needs Q3 to know if the form is the priority |
| Q8 | 3 | Is "withdraw my request" something students ask for? | UX-009 (needs a backend transition) | Backend scope; must be approved deliberately |
| Q9 | 4 | Is the institutional navy/gold + shadcn look locked, or is restyling permitted? | `DESIGN_SYSTEM.md`, D-012/D-027 | Visual direction only matters after functional priorities |
| Q10 | 4 | Who is the single owner of this product after launch — a named person or an office? | UX-P06, KI-001 support load | Determines whether in-product guidance can replace a help desk |
| Q11 | 4 | Is there a paper/legacy process still running in parallel? | All journeys | Determines whether the app is authoritative or advisory |

> Q6, Q7 and Q12 were promoted into Round 2 as Q14, Q15 and Q16.

---

# Assumptions still standing

These were recorded in `PROJECT_UNDERSTANDING.md` §9 and none has been confirmed by a user. They are
reproduced here because the strategy will lean on them until Q1–Q4 and the backlog are answered.

| # | Assumption | Status |
|---|---|---|
| A-1 | Most students use a phone on campus Wi-Fi | `unresolved` |
| A-2 | Faculty review in short bursts between classes | `unresolved` |
| A-3 | Gate staff are hurried, one-handed, sometimes in sunlight | `unresolved` |
| A-4 | Medical is the dominant reason | `unresolved` |
| A-5 | The administration office is the de-facto help desk | `unresolved` |
| A-6 | Approval chains are almost always Faculty → HOD | `unresolved` |
| A-7 | A student applies a few times per semester | `unresolved` |
| A-8 | Peak gate load is morning and evening | `unresolved` |
