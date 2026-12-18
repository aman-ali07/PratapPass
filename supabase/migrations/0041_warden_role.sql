-- 0041_warden_role.sql --------------------------------------------------------
-- S-02 of docs/ux/UX_STRATEGY.md: hostellers become eligible and their request
-- is decided by a warden or the HOD.
--
-- `ALTER TYPE ... ADD VALUE` must be committed before any statement uses the new
-- label, so the label lives alone in this file. Everything that reads or writes
-- `'warden'` is in 0042.

alter type public.user_role add value if not exists 'warden';
