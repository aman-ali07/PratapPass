# ARCHITECTURE — PratapPass

Status: **implemented and verified locally** (T-01 → T-26). Cloud deployment is pending (KI-002).
See `TASKS.md` for evidence and `docs/PROJECT_GUIDE.md` for the plain-language module tour.

---

## 1. System overview

```
┌───────────────────────────────────────────────────────────────┐
│  Client (browser / mobile)                                    │
│  Next.js App Router — React Server Components + shadcn/ui     │
└──────────────┬───────────────────────────────┬────────────────┘
               │ server data (RLS)             │ form mutations
               ▼                               ▼
┌───────────────────────────────────────────────────────────────┐
│  Next.js (Vercel)                                             │
│  • Server Components: data reads via anon-key client (+RLS)    │
│  • Server Actions: validated mutations (Zod + role checks)     │
│  • Route handlers: QR image, upload endpoints, gate verify     │
│  • server-only module holds SERVICE_ROLE_KEY (RLS-free ops)   │
└──────────────┬───────────────────────────────┬────────────────┘
               ▼                               ▼
┌───────────────────────┐        ┌─────────────────────────────┐
│  Supabase Auth        │        │  Supabase Postgres          │
│  email/password       │        │  11 tables + RLS policies   │
│  JWT carries app role │        │  SECURITY DEFINER functions │
└───────────────────────┘        │  enforce workflow states    │
                                 └──────────────┬──────────────┘
                                                ▼
                                 ┌─────────────────────────────┐
                                 │  Supabase Storage            │
                                 │  PRIVATE bucket:             │
                                 │  medical-documents/{app}/{id}│
                                 │  access = short-lived        │
                                 │  server-minted signed URLs   │
                                 └─────────────────────────────┘
```

**Core principle:** the browser only ever talks to Next.js. Authorization lives in Postgres RLS +
Postgres functions; the service-role key stays in a `server-only` module. No medical document is
ever served from a public URL.

## 2. Route map (implemented)

All routes below are live. `/student/profile` appeared in an earlier draft but was never built;
profile self-service is limited to name and phone.

| Route | Access | Purpose |
|---|---|---|
| `/` | Public | Landing page: MPGI hero, four-step flow, role and security overviews, sign-in and student-registration CTAs (no institutional notices/stats feed yet — D-001 target) |
| `/login`, `/register` | Public | Auth screens (roll-number student signup; staff login) |
| `/student` | student, faculty, hod | Applicant dashboard: my requests summary cards + live status (near-real-time: 15 s server-component re-read) + the five most recent notifications with a "View all" link; staff reach it for their own applications. Hostellers see the same dashboard — their requests route to the warden |
| `/student/notifications` | student, faculty, hod | Full notification archive with per-item read and mark-all-read (RLS own-row self-update); the nav carries the unread count |
| `/student/apply` | student, faculty, hod | Application form (conditional medical upload) that states its own rules: departure cannot be in the past, the back-by bound is `min(return, departure + validity)`, a reason with no configured rule is disabled with an explanation, and an all-unconfigured department sees an honest message instead of an empty form. A student with no recorded residency sees an eligibility notice instead; a hosteller's copy notes warden-or-HOD review |
| `/student/requests`, `/student/requests/[id]` | student, faculty, hod | History; detail + timeline + remarks + info-update flow, a confirm-guarded **Withdraw** for in-flight requests (`fn_withdraw_application`), and a one-tap "was this clear?" feedback widget |
| `/student/passes`, `/student/passes/[id]` | student, faculty, hod | Issued passes; QR card (no-store `/api/passes/[id]/qr`) with **Save pass to this phone** as the primary action (PNG + platform hint), Print/SVG secondary, the bearer-credential warning beside the actions — print styles cover only the pass block |
| `/approver/requests` | faculty, hod, warden | Decision queue for the actor's scope (reachable pending step only; assignment honored by RLS). URL-carried GET filters (search, reason, date) that work with no client JS, emergencies pinned and labelled first, and a 50-row visible cap that states "showing X of Y" so an 800-student queue cannot flood a phone |
| `/approver/requests/[id]` | faculty, hod, warden | Detail: application + documents preview (audited ≤5-min 307, `/api/documents/[id]`, states the lifetime and offers **Reload preview** to re-mint) + timeline + decision panel (rendered only when the reachable pending step matches the viewer; no action pre-selected, submit disabled until a choice is made, Reject confirms; actions route through `fn_decide_application`) |
| `/approver/history` | faculty, hod, warden | The actor's OWN recorded decisions (append-only rows, actor-scoped) with processing time from submission |
| `/admin` | admin | Console entry — redirects to `/admin/departments` (T-12a) |
| `/admin/departments` | admin | Department list + create (T-12a) |
| `/admin/departments/[id]` | admin | Edit + guarded delete; refused while referenced (T-12a) |
| `/admin/users` | admin | User list + create; server-side search, role filters, generated one-time password (T-12b) |
| `/admin/users/[id]` | admin | Edit role/department/roll/designation/residency + reset password; no delete surface (T-12b, T-25) |
| `/admin/rules` | admin | Approval & document rule matrix — global defaults + per-department overrides, override create (T-12c) |
| `/admin/rules/[id]` | admin | Edit chain/document/validity with the key read-only; delete card for overrides only (T-12c) |
| `/admin/analytics` | admin | KPI overview, by-request-type and by-department breakdowns, overdue list (T-13) |
| `/admin/audit` | admin | Append-only audit viewer with actor/action/date filters and pagination (T-13) |
| `/verify` | Public (recording: security/admin) | **Gate verification page** (token URL from QR) — holder/code/department/window/exit-state only, never reason/medical data; read-only `fn_gate_verify`; the headline is time left/overdue anchored to server time (a contradicting device clock shows a note, never a different verdict); security/admin get code entry + exit/return/rejection recording via `fn_gate_record`, their own last few verifications and a **Scan next pass** action |

Middleware protects role prefixes and redirects unauthenticated/unauthorized access to `/login`.

Every data-bearing surface renders one shared `components/ui/load-error.tsx` on a read failure: the
existing `role="alert"` message plus a Retry bound to `router.refresh()`, so a transient error has a
way forward instead of a dead page.

## 3. Backend surfaces

Mutations use **Next.js Server Actions** (typed, Zod-validated); a minimal set of **route
handlers** exists for things Server Actions can't express (QR image route, `GET /verify`
token flow, programmatic gate-record endpoint). Contracts: `API.md`.

Workflow-critical writes (status transitions, approvals, pass issuance) go through Postgres
**SECURITY DEFINER functions** (`DATABASE.md` §5) that verify the acting role and chain order —
clients get no direct UPDATE grant on workflow tables.

## 4. Key data flows

### Submission (student)
```
student → /student/apply (client form)
→ Server Action: Zod validates fields + optional files (*MIME sniffed server-side)
→ storage.upload(private bucket, path=appId/uuid.ext, no public URL)
→ insert gate_pass_applications (status=submitted) + medical_documents rows
→ approval_steps router creates chain rows (rule lookup; emergency ⇒ expedited)
→ notify assigned approvers; audit_logs += submission
```

### Decision (approver)
```
approver → /approver/requests/[id] (read via RLS: dept-scope; a warden sees
   hosteller applications, which carry one warden step decidable by warden OR HOD)
   document preview: GET /api/documents/[id] → server checks role+scope →
   audit doc access → returns 5-min signed URL → browser fetch of bucket
→ Server Action decision { approve | reject | request_info, remarks }
→ Postgres function validates chain order + appends approval_actions
→ status advances (or the next step is HOD/warden) → notify student / next approver
→ final approval trigger creates gate_passes row (hashed token, expiry)
```

### Gate verification (security)
```
student shows QR  →  camera opens GET /verify?token=...
→ server: fn_gate_verify(probe) — anonymous token-only; hash lookup + classification
→ result page: pass valid? holder name, dept, validity window, exit/return state
→ security/admin: POST /api/gate/record {token, event: exit|return|rejection}
→ fn_gate_record → gate_verification_logs (one row per authenticated attempt)
→ return event completes application (status=completed) or flags rejection cases
```
The verify page never renders reason/medical wording/documents.

## 5. Folder structure

```text
app/
  (auth)/              login, register
  student/             dashboard, apply, requests/, passes/ + shared layout
  approver/            queue, requests/[id], history/
  admin/               page.tsx (setup checklist), departments/, users/, rules/, analytics/, audit/ + layout
  verify/              public verification + staff recording
  api/                 documents/[id]/, passes/[id]/qr/, gate/
  page.tsx             landing page (static sections + auth CTAs)
  layout.tsx           root shell
  error.tsx / loading.tsx / not-found.tsx
components/
  ui/                  shadcn primitives (generated)
  layout/              header, footer, applicant nav
  auth/                login/register forms
  student/             application form, status badges, QR pass, polling
  approver/            decision panel
  admin/               admin nav + CRUD forms
lib/
  supabase/            client helpers (browser / server / server-only admin) + generated types
  validation/          shared Zod schemas
  auth/                redirect sanitizer, admin gate, form state
  admin/               labels, rule parsing, password generation
  gate/                verify/record helpers + result vocabulary
  documents/           magic-byte sniffing
  application/         application form state
  format.ts / env.ts / utils.ts / api/
supabase/
  migrations/          0001…0044 (DATABASE.md is the source of truth)
  seed.sql             synthetic demo data
tests/                 DB-backed suites + transactional fixtures
scripts/               test gate + opt-in dev smoke scripts
docs/                  decision log, project guide, screenshots
```

## 6. Technical constraints & notes

- **Vercel functions**: no long-running processes; signed URLs (max ~5 min TTL) replace any
  proxy-download of medical files; QR is generated server-side per request (cheap, no cache of
  tokens).
- **Storage**: private bucket; user-metadata mime claims are re-verified server-side at access
  time from stored content type.
- **Time handling**: all timestamps `timestamptz`; "departure window" comparisons run in
  Asia/Kolkata institutional context (config).
- **Notifications**: in-app rows (DB). Email is a later, swappable integration (`KNOWN_ISSUES.md`).
- **Secrets**: `NEXT_PUBLIC_*` only for URL/anon key; `SUPABASE_SERVICE_ROLE_KEY` allocated to a
  `server-only` module — enforced by import convention + review.
- See `SECURITY.md` for the threat model, `DATABASE.md` for schema/RLS/state machine.
