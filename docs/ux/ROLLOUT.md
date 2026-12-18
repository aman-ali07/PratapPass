# Rollout pack

Three things that are not screens but decide whether the launch works: a guide
students can keep, a short script for the people who approve, and the feedback
loop that tells us what to fix next.

Everything below describes what the system actually does today (local build,
December 2026). Do not add promises here that the code does not keep.

---

## 1. Student guide (one page, printable)

**PratapPass — your gate pass, on your phone**

**Before you apply**

- You need your roll number, your college email, and your department on your
  profile. If your department is missing, the office must add it — you cannot
  fix that yourself.
- Hostellers also need their residency recorded as "hostel". Day scholars are
  recorded as "day".

**Applying**

1. Sign in at the PratapPass address with your college email and password.
2. Tap **Apply for a pass**.
3. Choose why you are leaving: **Medical**, **Emergency**, **Personal**, or
   **Other**. If a reason is greyed out, the office has not set a rule for it
   yet — use the office route for that case.
4. Set when you leave and when you expect to be back. The form will not accept a
   departure in the past, and it tells you the latest return time your pass
   allows. If your return is later than that, the form warns you before you
   submit.
5. For a medical reason, attach a photo or PDF of the certificate. A clear photo
   from your phone is enough; the file must be 4 MB or smaller.
6. Write one or two sentences explaining the request, then submit.

**While it waits**

- Your dashboard shows one sentence: who has it now, or what it is waiting for.
- If a reviewer asks a question, the request page shows their exact words and a
  box to answer. Answer there — do not file a second request.
- Changed your mind? On the request page tap **Withdraw request**, confirm, and
  the request ends. No pass is issued.

**When it is approved**

- A gate pass appears under **Passes** with a QR code.
- Tap **Save pass to this phone** before you leave. It saves an image that works
  without a network connection. On Android it goes to Downloads; on an iPhone,
  tap Share then Save Image.
- At the gate, show the QR (or read out the pass code) to security. They scan it
  and record your exit. Show it again when you come back.
- Do not share the QR or the code. Anyone holding it can leave under your name.

**If something looks wrong**

- A cancelled pass says "Cancelled by the office" and cannot be used.
- An expired pass says "Expired" with the time.
- The request page has a one-tap **Was this page clear?** question. Use it — it
  is read when the next round of fixes is planned.

---

## 2. Training script (faculty, HOD, warden) — 20 minutes

Run this once per group, on a laptop and a phone, against the demo data.

**Minute 0–3 — what changed and why**

PratapPass replaces paper gate passes and phone calls. Students file; you decide;
security scans. Your queue shows only your department (wardens see hostel
requests).

**Minute 3–8 — the review queue**

1. Open **Review queue**. Point out the filters: student name or roll number,
   reason, and "submitted on or after". They are plain page links — they work on
   a phone with no app.
2. Open the oldest **Emergency** request. Read the student's explanation and the
   requested window.
3. If a medical document is attached, tap **Preview**. It opens a private,
   five-minute link. If you leave it open too long the page says the preview
   expired and offers **Reload preview** — you do not have to start over.

**Minute 8–14 — deciding**

1. Nothing is preselected. Choose **Approve**, **Request info**, or **Reject**.
2. **Request info** needs remarks saying exactly what the student must provide;
   the request pauses until they answer.
3. **Reject** asks you to tick a confirmation, because it ends the request and
   the student cannot reopen it.
4. Approving the final step issues the pass automatically — there is no separate
   "issue pass" button.

**Minute 14–18 — the warden case**

Hostel requests carry a warden step. Either the warden **or** the HOD can
approve it; one approval moves the request on. A warden may open the medical
document on a request that is waiting on them, and nothing else.

**Minute 18–20 — questions to ask back**

- Which filter would you use first on a Monday morning?
- What wording in the queue made you hesitate?
- Where would you look for a request that is not in your queue?

Write the answers down; they go into the next UX round, not into a drawer.

---

## 3. Feedback loop (S-17c)

**What students see.** A "Was this page clear?" box at the bottom of their own
request page: two buttons (yes / not really), an optional note up to 1000
characters. Answering again replaces their earlier answer; there is one row per
student per request.

**Where it lands.** `public.ux_feedback` — `helpful`, `comment`, `surface`,
`updated_at`. Students can read only their own row; admins can read all rows.
Reviewers cannot read it at all, so a student's note never colours a decision.

**How to read it (admin, read-only):**

```sql
select
  surface,
  count(*) as answers,
  count(*) filter (where helpful) as clear,
  round(100.0 * count(*) filter (where helpful) / count(*), 1) as percent_clear
from public.ux_feedback
group by surface;

select comment, updated_at
from public.ux_feedback
where not helpful and comment is not null
order by updated_at desc
limit 20;
```

**Rule for the next round.** A change is justified by a count or by a repeated
comment, not by one loud message. Keep the table small: it is a signal, not a
survey, and nothing in it is joinable to a medical document.

---

## 4. Accessibility checks that back this pack

- `scripts/dev/a11y-audit.mjs` runs axe-core against every surface this
  workstream touched (sign-in, student pages, reviewer pages, gate form, admin
  pages) at WCAG 2.0/2.1/2.2 A+AA and fails on serious or critical findings.
  It needs a running app (`npm run dev` or a production start) and a local
  Supabase stack.
- Mobile parity is checked by `scripts/dev/ux-smoke.mjs` (no horizontal
  overflow, 44 px touch targets, tables collapsing to cards).
- The gold brand accent is only ever a fill with dark text; it is never used as
  small-text colour on white, because it does not meet contrast there.
