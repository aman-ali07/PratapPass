# Manual rollback scripts

These files are **not migrations**. `supabase db push` and `supabase db reset` never
read this directory, and nothing here runs automatically.

The migration chain is forward-only (see `DATABASE.md` §7.1). This directory exists
so that the *object-level* part of a rollback is written down and has actually been
executed once, instead of being reconstructed under pressure.

## When a script exists here

Only for changes whose reverse is short, mechanical, and data-preserving:

- adding an index → `drop index`
- adding a constraint/trigger/function → `drop` or re-apply the previous body

There is **no** down script for a migration that drops or rewrites data. Those are
rolled back with point-in-time recovery, not with SQL in this folder.

## How to run one

```bash
psql "$SUPABASE_DB_URL" -X -v ON_ERROR_STOP=1 -f supabase/rollback/<file>_down.sql
```

Then confirm the forward state is gone (`\d table`, `pg_constraint`, `pg_indexes`)
before doing anything else. Running a down script against a database that never had
the forward migration is not supported — the scripts assume the migration was applied.

## Verified

- `0030_fk_coverage_indexes_down.sql` + re-apply: run on the disposable database
  `pp_audit_sandbox` on 2026-12-04; all nine indexes disappeared, re-applying
  `0030` restored them, and the full suite stayed green.
- `0031_account_deletion_guard_down.sql` + re-apply: same database/date; the guard
  trigger was removed (a history-bearing delete fell back to the raw FK error),
  re-applying restored the named error, suite green.
