-- 0035_add_not_yet_valid_result.sql ------------------------------------------------
-- SM-03 / QA §34.6: a scan before `gate_passes.valid_from` was classified as
-- `expired` by both gate functions. Denying an early scan is correct — the
-- departure window has not opened — but `expired` claims the pass is dead when
-- it is merely early, and the wrong classification reaches the API consumer.
--
-- Add a distinct `not_yet_valid` classification. Additive enum change: every
-- existing row/consumer keeps its meaning; only the early-window branch changes
-- (0036 rewrites the two functions).
--
-- Postgres 17 lets `ALTER TYPE ... ADD VALUE` run inside a transaction, but the
-- new value cannot be *used* until commit. It therefore gets its own migration:
-- 0036 declares the function bodies that emit it.

alter type public.verification_result add value if not exists 'not_yet_valid';
