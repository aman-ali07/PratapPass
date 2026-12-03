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
./node_modules/.bin/supabase db push --dry-run   # review 0001…0020
./node_modules/.bin/supabase db push
```

Applies all 20 migrations. It does **not** apply `seed.sql`. The `private` schema and
`private.app_secrets` table are created by 0005.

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

## Phase 6 — deploy to Vercel

1. Import the repo; framework preset Next.js.
2. Set the same four env vars in Vercel (Production + Preview). `SUPABASE_SERVICE_ROLE_KEY` must
   stay server-side (not `NEXT_PUBLIC_*`).
3. Add the Vercel domain to Supabase Auth → URL Configuration (Site URL + redirect URLs).
4. Deploy, then run the live smoke in Phase 5 against the public URL.

## Phase 7 — post-deploy checks

- [ ] Anonymous REST reads of `gate_pass_applications` / `approval_steps` return empty (RLS).
- [ ] Student registration sends a confirmation email and the confirmed account can log in.
- [ ] Submit → faculty approve → HOD approve → QR renders → `/verify` shows valid, exit/return logs.
- [ ] Reject at step 1 leaves the later step `cancelled` (T-18 regression behavior).
- [ ] `qr_token_secret` is the production value (a QR issued before Phase 3 would not verify).
- [ ] No secret appears in the deployed bundle (`grep -r "eyJ" .next/static` returns nothing).
- [ ] Update `KNOWN_ISSUES.md` KI-002 → resolved and `TASKS.md` T-19 → done with real evidence.

## Known differences from local

- Local `[analytics] enabled = false` (KI-010) is a host-specific Docker logging issue, not a
  cloud setting.
- Local email confirmations are off; cloud is on — the register flow handles both
  (`needs-email-confirmation` path).
- Rate limiting (KI-009) should be enabled at Vercel/Supabase before public exposure.
