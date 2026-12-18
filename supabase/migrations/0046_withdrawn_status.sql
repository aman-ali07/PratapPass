-- 0046_withdrawn_status.sql -----------------------------------------------------
-- UX S-08: a student must be able to withdraw a request that has not been
-- approved yet. That is a new terminal status, not a reuse of `rejected`:
-- "rejected" means a reviewer said no, and both the student's history and the
-- audit trail must keep those two facts apart.
--
-- The value is added in its own migration because Postgres will not let one
-- transaction add an enum value and then store it. 0047 (the function that
-- writes it) is a separate transaction and can use it.

alter type public.app_status add value if not exists 'withdrawn';
