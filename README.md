# PratapPass

**Digital gate-pass and medical-document approval system for Maharana Pratap Group of Institutions
(MPGI), Kanpur.**

![Next.js](https://img.shields.io/badge/Next.js-15.5-black?logo=nextdotjs)
![React](https://img.shields.io/badge/React-19-149ECA?logo=react)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript)
![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20Auth-3FCF8E?logo=supabase)
![CI](https://github.com/aman-ali07/PratapPass/actions/workflows/ci.yml/badge.svg?branch=main)

> **Status: feature-complete MVP, verified locally, not yet deployed.**
> Tasks T-01 → T-26 are implemented with evidence in [`TASKS.md`](TASKS.md); T-19 (go-live) is the
> one open task. CI replays every migration into an empty database, then runs typecheck, lint, the
> database-backed suite and the production build. Cloud deployment waits on institutional Supabase
> credentials ([`KNOWN_ISSUES.md`](KNOWN_ISSUES.md) KI-002). The public landing page is implemented —
> use `/login` with a demo account to explore the app.

PratapPass replaces the paper gate-pass process: students apply online, attach medical documents
when required, and track approvals in real time. Faculty and HODs decide through a configurable
chain, security staff verify a QR pass at the gate, and administrators get approval rules, analytics,
and an append-only audit trail.

The interesting part is the security model: **authorization lives in Postgres** — row-level
security plus `SECURITY DEFINER` workflow functions — not in client code. The browser never receives
a storage credential, and medical files are only reachable through short-lived, audited signed URLs.

---

## Screenshots

All images use the local synthetic demo database — no real student data. The application detail and
the faculty review show the same seeded medical request from each side. The demo pass window had
already elapsed when the pass screenshot was taken, so that page shows its expiry state (and
`/verify` refuses it, correctly).

| Student dashboard | Application detail (student view) |
|---|---|
| ![Student dashboard](docs/screenshots/student-dashboard.png) | ![Application detail](docs/screenshots/application-detail.png) |

| Faculty review (same request) | Admin analytics |
|---|---|
| ![Faculty review](docs/screenshots/approver-review.png) | ![Admin analytics](docs/screenshots/admin-analytics.png) |

| Approval rules | Append-only audit log |
|---|---|
| ![Approval rules](docs/screenshots/admin-rules.png) | ![Audit log](docs/screenshots/admin-audit.png) |

| QR gate pass (mobile) |
|---|
| <img src="docs/screenshots/gate-pass-mobile.png" alt="QR gate pass on mobile" width="360"> |

## What is implemented

- **Public landing page** — MPGI-branded hero, the four-step request flow, role and security
  overviews, and sign-in / student-registration calls to action.
- **Student workflow** — register with roll number, department, email and password; submit a gate-pass
  request (medical / personal / emergency), upload a PDF/JPG/PNG medical document (≤ 4 MiB,
  magic-byte checked), track status in one line plus the full timeline, answer information requests,
  and view issued passes from a persistent Dashboard · Applications · Passes nav.
- **Approval workflow** — department-scoped review queue, document preview through audited
  short-lived signed URLs, approve / reject / request-info with remarks, and an immutable decision
  history. Emergency requests route straight to the HOD; a hosteller's ordinary request goes to the
  campus warden (or their HOD — either approval is enough).
- **Configurable rules** — global defaults plus per-department overrides control the approval chain,
  whether a medical document is required, and pass validity (1–720 hours).
- **QR gate pass** — a pass is issued automatically on final approval. The QR encodes a verification
  URL with a deterministic HMAC token; only the token's hash is stored. The verification page exposes
  holder, department, validity window, and exit state — never the reason or medical details.
- **Gate operations** — security/admin staff record exit, return, or rejection; a return completes
  the application. Every recorded gate event is appended to `gate_verification_logs`.
- **Admin console** — a setup checklist driven by live counts, paged user directory with
  search/role/department filters and students-only bulk department assignment, staff provisioning
  with one-time passwords, role/department changes, approval rules, analytics (counts, approval rate,
  processing time, overdue), and an append-only audit viewer with filters and pagination.
- **Accessibility & responsive layout** — server-rendered pages, keyboard focus states, skip links,
  ≥ 44 px touch targets, and tables that become labelled cards below 768 px.

## Try it locally

### Prerequisites

- Node.js 20.12+ and npm
- Docker (for the Supabase CLI local stack)
- `psql` only if you want to run the database tests

### 1. Start the stack

```bash
git clone https://github.com/aman-ali07/PratapPass.git
cd PratapPass
npm install

./node_modules/.bin/supabase start
./node_modules/.bin/supabase db reset      # migrations + synthetic demo seed
./node_modules/.bin/supabase status -o env # prints local keys
```

### 2. Configure `.env.local`

Create `.env.local` with the values printed by `supabase status -o env`:

```dotenv
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_ANON_KEY=<ANON_KEY from status>
SUPABASE_SERVICE_ROLE_KEY=<SERVICE_ROLE_KEY from status>
NEXT_PUBLIC_SITE_URL=http://localhost:3000
```

The service-role key bypasses RLS and is imported only by server-only modules. Never expose it with
a `NEXT_PUBLIC_*` name or commit `.env.local`. All variables are documented in
[`.env.example`](.env.example).

### 3. Run

```bash
npm run dev
```

Open <http://localhost:3000>. The landing page links to sign-in; the app starts at `/login`.

### Demo accounts (local seed only)

Password for every account: `DemoPassw0rd!`

| Role | Email | Scope | Open after login |
|---|---|---|---|
| Student (day scholar) | `aarav.demo@pratappass.test` | CSE, roll `24FAKE0001` | `/student` |
| Student (day scholar) | `isha.demo@pratappass.test` | ECE, roll `24FAKE0002` | `/student` |
| Student (hosteller) | `hosteller.demo@pratappass.test` | CSE, roll `24FAKE0003` — warden-or-HOD review | `/student` |
| Faculty | `faculty.demo@pratappass.test` | CSE review queue, and may apply | `/approver/requests` |
| HOD | `hod.demo@pratappass.test` | CSE final approval, and may apply | `/approver/requests` |
| Warden | `warden.demo@pratappass.test` | Campus-wide hostel review, no department | `/approver/requests` |
| Security | `security.demo@pratappass.test` | Gate verification + recording | `/verify` |
| Admin | `admin.demo@pratappass.test` | Full console | `/admin` |

Students of either residency and teaching staff can submit a gate-pass application. A day scholar's
request follows Faculty → HOD; a hosteller's request is decided by **either** the warden or the HOD.
Residency is chosen at student registration and can be corrected by an admin on `/admin/users/[id]`.

There is no cross-portal navigation bar yet, so staff should open their portal URL directly.

These identities exist **only** in `supabase/seed.sql`, which `supabase db push` never applies to a
cloud project. They are intentionally synthetic.

## How a request flows

```mermaid
flowchart LR
  A[Student submits<br/>+ optional document] --> B[Faculty review]
  B -->|request info| A
  B -->|approve| C{Chain has HOD?}
  C -->|yes| D[HOD review]
  C -->|no| E[Pass issued]
  D -->|approve| E
  B -->|reject| R[Rejected]
  D -->|reject| R
  E --> F[Security scans QR]
  F --> G[Record exit]
  G --> H[Record return]
  H --> I[Application completed]
```

Emergency requests use an expedited single-step chain directly to the HOD; the medical default is
faculty → HOD, while the personal default is HOD only. Every transition is performed by a Postgres
function that re-checks the actor's role, department, chain position, and application state. There is
no client-side status update path.

## Architecture at a glance

```mermaid
flowchart TB
  subgraph Browser
    UI[Next.js React UI<br/>server components by default]
  end
  subgraph Vercel
    APP[Next.js App Router<br/>server actions + route handlers]
  end
  subgraph Supabase
    AUTH[Auth<br/>email + password]
    DB[(Postgres<br/>RLS + SECURITY DEFINER)]
    STORE[(Private storage<br/>medical documents)]
  end
  UI --> APP
  APP --> AUTH
  APP --> DB
  APP -->|signed URLs only| STORE
```

- **Next.js 15 App Router + React 19 + Tailwind CSS 4 + shadcn/ui.**
- **Supabase** provides Postgres, Auth, and a private Storage bucket.
- **Reads** go through the anon-key client and are filtered by RLS.
- **Writes** go through validated server actions or the gate-record API → `SECURITY DEFINER`
  functions; the other route handlers are read-only (QR image, document redirect, gate verify).
- **Tests** run against real local Postgres, not mocks.

A deeper, plain-language walkthrough of every module and function is in
[`docs/PROJECT_GUIDE.md`](docs/PROJECT_GUIDE.md).

## Repository tour

| Path | What lives there |
|---|---|
| `app/` | Routes, layouts, server actions, and API route handlers |
| `app/student/`, `app/approver/`, `app/admin/` | Role portals |
| `app/verify/` | Public QR verification + security recording |
| `app/api/` | QR image, document signed-URL redirect, gate verify/record JSON APIs |
| `components/` | UI components: layout, auth, student, approver, admin, shadcn primitives |
| `lib/` | Supabase clients, Zod schemas, document sniffing, gate helpers, formatting |
| `supabase/migrations/` | 36 versioned SQL migrations (schema, RLS, workflow functions, admin RPCs, ops hardening) |
| `supabase/seed.sql` | Synthetic demo identities and sample applications |
| `tests/` | Vitest suites + transactional SQL fixtures |
| `scripts/test.sh` | Local CI-equivalent gate: typecheck + lint + tests |
| `scripts/dev/` | Opt-in browser/API smoke scripts used as evidence during development |
| `docs/` | Decision log + the project guide |

## Testing

```bash
./node_modules/.bin/supabase start
./node_modules/.bin/supabase db reset   # local only
./scripts/test.sh                       # typecheck + lint + Vitest suite
npm run test:http                       # HTTP contract suite (needs the local stack + server)
npm run build                           # production build
```

The suite connects to the real local database (`postgresql://postgres:postgres@127.0.0.1:54322/postgres`,
override with `SUPABASE_DB_URL`). It simulates PostgREST sessions with `set local role` and
`request.jwt.claims`; every write fixture runs in a transaction that is rolled back.

| File | Proves |
|---|---|
| `tests/validation.test.ts` | Magic-byte document checks, size/type limits, Zod request boundaries |
| `tests/rls.test.ts` | Five roles × eleven tables see exactly their scope; direct writes and role escalation are denied |
| `tests/workflow.test.ts` | Submit → info request → answer → faculty → HOD → pass → exit → return → completed, plus denial probes |
| `tests/qr-verify.test.ts` | Token derivation is owner/admin-only; anonymous verification never exposes medical data |
| `tests/api-contract.test.ts` + `tests/api-handlers.test.ts` | Every route's wire schema, the eleven failure classes, ordering and leak guards |
| `tests/rate-limit.integration.test.ts` | The real Postgres rate-limit counter: boundary, isolation, hashed keys, prune |
| `tests/e2e/api-contract.spec.ts` | The same routes over real HTTP (`npm run test:http`) |

CI is intentionally not configured. The same commands can run in any pipeline later.

## Documentation

| Document | Purpose |
|---|---|
| [`docs/PROJECT_GUIDE.md`](docs/PROJECT_GUIDE.md) | Plain-language module/function reference with diagrams |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | System design, routes, data flows, folder layout |
| [`DATABASE.md`](DATABASE.md) | Schema, RLS matrix, state machine, migrations, functions |
| [`API.md`](API.md) | Server action and route-handler contracts |
| [`API_CONTRACT.md`](API_CONTRACT.md) | Machine-checkable HTTP contract: every endpoint's 11 attributes, consumer comparison, failure matrix |
| [`SECURITY.md`](SECURITY.md) | Threat model, authorization, document privacy |
| [`PRD.md`](PRD.md) | Product requirements and user stories |
| [`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md) | Brand tokens, components, accessibility |
| [`TECH_STACK.md`](TECH_STACK.md) | Pinned versions and dependency rationale |
| [`TASKS.md`](TASKS.md) | Task history with acceptance evidence |
| [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md) | Confirmed limitations and open questions |
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | Architecture decision log (D-001 → D-024) |
| [`docs/GO_LIVE.md`](docs/GO_LIVE.md) | Cloud deployment runbook (KI-002) — exact order of operations |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Local setup, conventions, PR checklist |

## Known limitations

- **Not deployed yet.** A cloud Supabase project (URL + keys + production `qr_token_secret`) is
  still required (KI-002).
- **Landing page content is static.** `/` shows the product overview with sign-in and registration
  links, but there is no institutional notices or statistics feed yet (D-001 target).
- **Email delivery is optional.** Resend is wired through `email_outbox`; without `RESEND_API_KEY`
  notifications stay in-app and mail rows stay `pending` until a key is set (KI-003). On the Vercel
  Hobby plan the outbox drains daily, not every five minutes — see `docs/GO_LIVE.md` Phase 5.5.
- **Host is a decision, not a default.** Vercel Hobby is non-commercial by its terms; the
  recommended free pilot host is Netlify (300-credit monthly cap), with the college's own server
  preferred if IT can run it (D-026, `docs/GO_LIVE.md` Phase 5.6).
- **Password-reset revocation is refresh-capability, not an instant cut-off.** Stored sessions are
  deleted before the new password applies, but a stateless access token already issued stays valid
  until its short TTL (KI-016, documented on the reset card).
- **Rate limiting exists server-side** (Postgres fixed windows: auth, reset, sign-up, gate/verify).
  Edge bot protection and per-user mutation buckets are optional hardening, not a missing feature
  (KI-009).

## Contributing

Issues and pull requests are welcome. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) first; it covers the
local setup, coding conventions, the database-test requirement, and the PR checklist. This project
also has [`AGENTS.md`](AGENTS.md) for AI-assisted contributions.

## License

No open-source license has been granted. The repository is public for review and demonstration;
copyright remains with the author. If you want to reuse it, open an issue to discuss.
