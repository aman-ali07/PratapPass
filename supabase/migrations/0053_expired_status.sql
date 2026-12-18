-- 0053_expired_status.sql -------------------------------------------------------
-- A request that is still waiting on a reviewer when its expected return time
-- passes is dead: the trip it was asked for cannot happen, and the pass would
-- arrive already expired. That is a terminal state of its own — it is neither a
-- reviewer's "rejected" nor the student's "withdrawn", and collapsing it into
-- either would misreport what happened.
--
-- The value is added in its own migration because Postgres will not let one
-- transaction add an enum value and then store it. 0054 (the constraint, the
-- sweep and the approval guard that use it) is a separate transaction.

alter type public.app_status add value if not exists 'expired';
