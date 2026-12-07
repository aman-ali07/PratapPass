# GO_LIVE — PratapPass cloud deployment runbook (KI-002)

Status: **awaiting cloud project credentials.** Local-first (D-013) is complete and verified;
only the cloud target remains. This runbook is the order of operations — it does not replace the
area docs (`DATABASE.md`, `SECURITY.md`, `TECH_STACK.md`).

## Decisions to make before pushing

1. **Region** — pick the closest to Kanpur: `ap-south-1` (Mumbai).
2. **Seed strategy** — `supabase/seed.sql` is **synthetic demo data** (fake students, known
   passwords, a dev QR secret). Two options:
   - **A. Seed for verification** — push the seed, exercise every flow with demo accounts, then
     treat the project as a staging instance. There is no purge script, so do not reuse it as the
     real production database.
   - **B. Clean production** — push schema only, then bootstrap one real admin (Phase 4). No demo
     rows ever exist. Recommended for the actual institutional deployment.
3. **Auth parity** — cloud project must set:
   - minimum password length **8** (dashboard default is 6),
   - email confirmations **on** (cloud default is on; local `config.toml` is off),
   - Site URL + redirect URLs pointing at the real domain.

## What only you can do (no agent access)

- Create the Supabase project and copy **Project URL**, **anon key**, **service-role key**.
- Set the auth settings above in Dashboard → Authentication.
- Run `supabase login` (browser) or set `SUPABASE_ACCESS_TOKEN`.
- Put the four app values into `.env.local` yourself — **never paste secrets into chat, never
  commit them**. `.env.local` is gitignored; `lib/env.ts` validates them at boot.
- Create the Vercel project and its environment variables.

## Phase 0 — local preflight (agent can run)

```bash
./node_modules/.bin/supabase --version      # expected 2.121.0
npm run typecheck && npm run lint            # already green on the current tree
```

## Phase 1 — link the cloud project

```bash
./node_modules/.bin/supabase login
./node_modules/.bin/supabase link --project-ref <PROJECT_REF>
# prompts for the database password set when the project was created
```

`supabase link` writes the ref to `supabase/.temp/` (gitignored). Verify with:

```bash
./node_modules/.bin/supabase projects list
```

## Phase 2 — push schema (migrations only)

```bash
./node_modules/.bin/supabase db push --dry-run   # review the pending migrations
./node_modules/.bin/supabase db push
```

Applies all 36 migrations (`0001`–`0033` and `0035`–`0037`; `0034` was dropped before release as
superseded). It does **not** apply `seed.sql`. The `private` schema and `private.app_secrets` table
are created by 0005.

**Executed 2026-12-04.** The cloud project `qmghbvrbruohbpcvcoah` was already provisioned,
so `supabase link` was not needed. `db push --db-url <URI>` connects directly, which also
avoids requiring a CLI access token. Two details of the supplied connection URI had to be
corrected first:

- the pooler hostname must be `aws-1-ap-southeast-1.pooler.supabase.com` (the record in
  `.env` omitted the `aws-1-` prefix and did not resolve, and the `aws-0-` cluster does not
  host this tenant);
- the password contains `@`, so it must be percent-encoded (`%40`) before the URI is
  parsed — otherwise the host is misread.

The dry run showed all 28 then-existing migrations pending (a clean database) and no destructive SQL.
`db push` then applied 0001–0028 in order; a second `--dry-run` reported
`{"upToDate":true,"migrations":[]}`. No seed data was applied.

> **The cloud project is at `0028`, not at the tip.** Migrations `0029`–`0033` and `0035`–`0037`
> were written after that run and have never been pushed, so the cloud schema is missing the
> least-privilege grants, the residency eligibility work, the `not_yet_valid` result and the
> deactivation-denied authorization. Re-run `db push --dry-run` immediately before go-live and
> expect it to list exactly those files; anything else means the repository has moved again.
> `0035` only adds an enum value (`not_yet_valid`) and `0036` consumes it in a separate migration
> for that reason, so the pair applies cleanly in order.

## Phase 3 — provision the production QR secret (required)

Token issuance raises without it (`fn_issue_pass`), so this is not optional.

```bash
openssl rand -hex 32    # copy the output; never commit it
```

Run in Dashboard → SQL Editor (executes as `postgres`, which may touch `private`):

```sql
insert into private.app_secrets (name, value)
values ('qr_token_secret', '<paste the 32-byte hex>')
on conflict (name) do update set value = excluded.value;
```

## Phase 4 — data

**Decision A (demo verification):**

```bash
./node_modules/.bin/supabase db push --include-seed --linked
```

The seed inserts a dev secret with `on conflict do nothing`, so **run Phase 3 after seeding** to
guarantee the production value wins (or re-run the upsert).

**Decision B (clean production):** create the first admin in Dashboard → Authentication → Users
(invite/add), then in SQL Editor:

```sql
-- 1) make that user the bootstrap admin
update public.profiles set role = 'admin', department_id = null
where id = '<that user uuid>';

-- 2) real departments (codes drive the roll-prefix map — see KI-001)
insert into public.departments (name, code) values
  ('Computer Science & Engineering','CSE'),
  ('Electronics & Communication','ECE'),
  ('Mechanical Engineering','ME');

-- 3) global fallback approval rules (the admin UI can override per department)
insert into public.approval_rules
  (department_id, reason, chain, requires_medical_document, pass_validity_hours) values
  (null,'medical',  '["faculty","hod"]'::jsonb, true,  12),
  (null,'personal', '["hod"]'::jsonb,           false, 12),
  (null,'emergency','["hod"]'::jsonb,           false, 12);
```

Staff accounts are provisioned by that admin; no self-registration for staff.

> **Student onboarding needs a department (KI-001).** `handle_new_user` sets role, name and roll
> only — a self-registered student has `department_id = NULL`, and `fn_submit_application` raises
> "Your profile is missing a department assignment" until a department is set. For now the admin
> assigns it in `/admin/users` (`fn_admin_update_user` requires a department for students). The
> automated roll-prefix → department map is the KI-001 follow-up; until it lands, onboarding is
> manual.

## Phase 5 — swap app config to cloud

Edit `.env.local` (you):

```
NEXT_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon>
SUPABASE_SERVICE_ROLE_KEY=<service-role>
NEXT_PUBLIC_SITE_URL=https://<your-domain>     # no trailing slash
```

Then verify locally against the cloud target:

```bash
npm run build && npm run start -- -p 3100
# register a student (expect a confirmation email), confirm, log in,
# have the admin assign that student a department in /admin/users,
# then submit a request, approve, open the QR, hit /verify
```

## Phase 5.5 — auth email templates, notifications, crons

Supabase sends the confirmation and recovery mails from its own templates; the app only
receives the result. Two templates must be adjusted so the links land on our callback instead of
the raw Supabase verifier:

**Authentication → Email Templates → Reset Password** (required for cross-device recovery —
a laptop request can be opened on a phone, where no PKCE verifier cookie exists):

```html
<a href="{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=recovery&next=/reset-password">
  Reset your PratapPass password
</a>
```

`/auth/callback` verifies the hash with `verifyOtp({ type: "recovery" })`, creates a short-lived
session and sends the user to `/reset-password`. Only `type=recovery` is honoured for token hashes;
anything else is redirected to `/forgot-password?error=link`.

**Confirm signup** — the app handles the default `{{ .ConfirmationURL }}` template: GoTrue confirms
the address and redirects to the Site URL; the student then signs in with the same credentials. Do
not point this template at `/auth/callback` — that endpoint only exchanges recovery credentials.

**Notification mail** (decisions, gate reminders) does not use Supabase: `0022` mirrors every
`notifications` insert into `email_outbox`, and `/api/cron/email-outbox` drains it through Resend.
Add these to the deployment environment:

```
RESEND_API_KEY=re_...                 # server-only
EMAIL_FROM="PratapPass <no-reply@<your-domain>>"   # must be a verified Resend domain
CRON_SECRET=<openssl rand -hex 32>    # shared with the cron invocations
```

`vercel.json` schedules two crons — outbox drain daily at 02:00 UTC, retention purge on the 1st at
03:00 UTC — because the Vercel **Hobby** plan rejects any expression that runs more than once a
day (`*/5 * * * *` would fail the deployment). Vercel Cron calls them with
`Authorization: Bearer $CRON_SECRET`; without `CRON_SECRET` every call returns `401`, and without
`RESEND_API_KEY` the outbox route returns `503` (in-app notifications still work). Enable the cron
jobs in the Vercel project settings; the purge path stays disabled for real data until the
institution signs off on deleting records (the period is decided: **365 days**, KI-008). On Vercel
Pro, restore `*/5 * * * *`.

### Sending mail without buying a domain

Resend requires a **verified sending domain**; it will not deliver from a free-mail address. Free
accounts get 3,000 emails/month and **100 emails/day** (UTC calendar day), up to 3 verified domains
— enough for a pilot because in-app notifications are the source of truth. Pick one:

| Option | What it needs | Caveat |
|---|---|---|
| **A. Subdomain of the college domain (recommended)** | MPGI IT adds Resend's SPF, DKIM and MX records for `mail.mpgi.ac.in`. The zone exists — `_dmarc.mpgi.ac.in` currently answers `v=DMARC1; p=none` — so nothing has to be bought | One IT ticket; the code does not change |
| **B. Brevo free + one verified sender** | A mailbox you control (a dedicated Gmail is fine); Brevo mails it a verification link | `gmail.com` publishes no DKIM key for third-party senders, so mail claiming to be from `@gmail.com` but sent via Brevo fails DMARC alignment and often lands in spam (Gmail's own policy is `p=none; sp=quarantine`). Swap `lib/email/resend.ts` for `POST https://api.brevo.com/v3/smtp/email` with the `api-key` header; read the real daily cap from `GET /v3/account` (`credits`) |
| **C. Leave email unconfigured** | nothing | The outbox route returns `503` before any database access, rows stay `pending`, and in-app notifications work completely |

**Throughput ceiling — configure the scheduler or mail stalls.** A single drain handles 20 rows
(`BATCH_SIZE` in the route), and one application can queue several notifications (submitted, each
approval step, final decision — 16 notification insert sites across the workflow functions). A
once-a-day cron therefore delivers at most 20 emails/day and the backlog grows without bound.
Point a **5-minute** scheduler (cron-job.org, a GitHub Actions schedule, or an uptime service that
can send headers) at `GET /api/cron/email-outbox` with `Authorization: Bearer $CRON_SECRET` and
keep the platform cron as the daily backstop. Above that, Resend's 100/day quota is the next
ceiling; rows exhaust `MAX_ATTEMPTS` (5) and stop at `failed` rather than retrying forever.

**Supabase free-tier limits** that shape this deployment:

- **Inactivity pause.** A Free project with too little database activity over 7 days can be
  paused. The daily outbox cron queries Postgres **once `RESEND_API_KEY` is configured**; without it
  the route returns `503` before touching the database, so it is not a keep-alive on its own. Point
  a daily uptime monitor at `/api/health` (which runs `fn_health()`) for an idle demo. Restore a
  paused project from the Supabase dashboard.
- **No automated backups.** Free projects have none. Take a baseline `supabase db dump` (or a
  dashboard export) before go-live and keep periodic dumps off-site; this is the only restore path
  short of a paid plan.
- **Storage and database caps** are visible in Dashboard → Usage. Medical documents are capped at
  4 MiB per file and purged by `0023`/`0027`; watch the storage meter until the retention period
  (KI-008) is agreed.

**Readiness probe** — point the platform health check (or uptime monitor) at `GET /api/health`:
`200 {"status":"ok"}` only when the database answers `fn_health()`, otherwise `503`. The probe
exposes no counts, versions or identifiers.


## Phase 5.6 — choose the free host

Vercel is the preset in this runbook, but its **Hobby** plan is licensed for personal,
non-commercial use only, and the same terms let Vercel use Hobby content for model training. For
an institutional app that is a legal gray area, so the host is a decision, not a default:

| Host | Free allowance (read from provider pages 2026-12-04) | Fit for this repo | Blocker |
|---|---|---|---|
| **Netlify Free** | 300 credit limit per month. Rates: 15 credits/production deploy, 2/10k web requests, 20/GB bandwidth, 10/GB-hour compute. Reaching the limit pauses the project until the next cycle (warnings at 50/75/90/100%) | Next.js 13.5+ through the Next.js adapter v5; this repo's 15.5.28 qualifies. No application-code change. "We don't train AI models on your code, ever, unless you say so." | 300 credits ≈ 20 production deploys **or** ~1.5M requests, whichever mix you use — fine for a pilot, tight if you deploy on every push |
| **Vercel Hobby** | 300 s max function duration, 100 deployments/day, 1M invocations | Zero-config for this repo | Terms §4: "only ... personal or non-commercial use"; §3: Vercel may use Hobby content to train AI/ML models; projects removable at Vercel's discretion |
| **Cloudflare Workers Free** | 100k requests/day, cron triggers included | Cheapest compute if it fits | 10 ms CPU per invocation on Free (network wait excluded) — too tight for Next.js SSR plus Supabase auth; needs Workers Paid ($5/month) |
| **College server / VM** | existing hardware | No vendor terms; data stays on campus | IT owns patching, TLS and backups |

**Recommendation for the pilot: Netlify Free** — it avoids Vercel's non-commercial clause, states
explicitly that it does not train on your code, and needs no application-code change. Two Netlify
specifics to plan for:

- **Cron.** Netlify ignores `vercel.json`. A scheduled function (standard 5-field cron, 30 s
  execution limit, runs only on published deploys, cannot be called by URL) can wrap the existing
  outbox route in `netlify.toml`, or use the external 5-minute scheduler from Phase 5.5. Either
  way the route and its `CRON_SECRET` stay unchanged.
- **Deploy budget.** At 15 credits per production deploy, a 300-credit month is ~20 deploys. Set
  the site to deploy on `main` only and use Deploy Previews sparingly.

If the college can host the app on its own server, that is better still: the vendor terms stop
mattering and the data never leaves campus. Use Vercel Hobby only for a demo of the deployed app.

Facts above were read from the providers' own pages on 2026-12-04 (`netlify.com/pricing`,
`docs.netlify.com` billing FAQ and scheduled-functions page, `vercel.com/legal/terms`,
Cloudflare Workers limits). Netlify's **commercial-use** terms were not retrieved — the legal
pages return 404 to a plain fetcher — so confirm that clause before launch; the credit cap is the
binding limit either way. Plan allowances and terms change often — re-read the chosen host's
current terms before launch.

## Phase 6 — deploy to Vercel

> Vercel-specific steps. On Netlify, import the same repo, set the same environment variables, and
> replace the Vercel cron steps with a Netlify scheduled function or the external scheduler
> (Phase 5.5/5.6).

1. Import the repo; framework preset Next.js.
2. Set the same environment variables as local in Vercel (Production + Preview): the Supabase URL
   and anon key, `NEXT_PUBLIC_SITE_URL`, the server-only service-role key, plus the Phase 5.5
   Resend and cron values. `SUPABASE_SERVICE_ROLE_KEY` must stay server-side (not `NEXT_PUBLIC_*`).
3. Add the Vercel domain to Supabase Auth → URL Configuration (Site URL + redirect URLs).
4. Deploy, then run the live smoke in Phase 5 against the public URL.

## Phase 7 — post-deploy checks

- [ ] Anonymous REST reads of `gate_pass_applications` / `approval_steps` return empty (RLS).
- [ ] Student registration sends a confirmation email and the confirmed account can log in.
- [ ] Submit → faculty approve → HOD approve → QR renders → `/verify` shows valid, exit/return logs.
- [ ] Reject at step 1 leaves the later step `cancelled` (T-18 regression behavior).
- [ ] `qr_token_secret` is the production value (a QR issued before Phase 3 would not verify).
- [ ] `GET /api/health` returns `200 {"status":"ok"}`; `GET /api/cron/email-outbox` without the
      bearer secret returns `401`.
- [ ] The deployment accepted both cron expressions (Hobby rejects anything more than once a day).
- [ ] On the first scheduled drain, `email_outbox` rows produced by a decision reach `sent`.
- [ ] Free plan: take a baseline `supabase db dump` and keep it off-site (no automated backups);
      the project stays unpaused after a quiet week (a daily monitor on `/api/health`, since the
      outbox cron skips the database when Resend is unconfigured).
- [ ] A "Forgot password?" request from one device opens on another and reaches `/reset-password`
      (proves the `{{ .TokenHash }}` template above).
- [ ] No secret appears in the deployed bundle (`grep -r "eyJ" .next/static` returns nothing).
- [ ] Update `KNOWN_ISSUES.md` KI-002 → resolved and `TASKS.md` T-19 → done with real evidence.

## Known differences from local

- Local `[analytics] enabled = false` (KI-010) is a host-specific Docker logging issue, not a
  cloud setting.
- Local email confirmations are off; cloud is on — the register flow handles both
  (`needs-email-confirmation` path) and the Phase 5.5 template keeps the link on our callback.
- Rate limiting is implemented in Postgres (`0021`) and covers sign-in, reset, sign-up and both gate
  routes; no Vercel/Supabase setting is needed for it. Edge bot protection at the platform level
  remains optional hardening, not a missing feature.
