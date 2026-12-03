-- 0017_step_status_cancelled.sql -------------------------------------------------
-- KI-019: a rejected application must not leave later approval steps `pending`.
-- A chain that stops early needs a terminal state that is not a decision —
-- `cancelled` says "this step was never reached", distinct from `rejected`
-- ("this approver said no"). Decided_by/decided_at stay NULL for cancelled rows.
--
-- Its own migration because Postgres cannot use a new enum value in the same
-- transaction that adds it; 0018 sets and backfills the value.
alter type public.step_status add value if not exists 'cancelled';
