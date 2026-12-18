-- 0039: let a provide-info answer reach the append-only ledger.
--
-- `fn_provide_info` (application contract, lib/validation/application.ts) accepts
-- an answer of 1–2000 characters and stores it in `gate_pass_applications.
-- additional_info`. It also records the same text in `approval_actions.remarks`,
-- whose table CHECK capped remarks at 1000 characters (0003_schema_applications).
-- An answer of 1001–2000 characters therefore failed *inside* the function after
-- the app had validated it, surfacing a raw `approval_actions_remarks_check`
-- violation to the browser (23514) and making a valid answer impossible.
--
-- Widen the ledger's capacity to the documented answer length. Decision remarks
-- are unaffected: `fn_decide_application` still rejects >1000 characters with
-- 'Remarks must fit in 1000 characters', so approve/reject/request_info notes
-- keep their original limit. Clients cannot insert into `approval_actions`
-- directly (append-only: no INSERT policy, no grants), so this only widens the
-- ceiling for the function that is allowed to write there.
alter table public.approval_actions
  drop constraint approval_actions_remarks_check;

alter table public.approval_actions
  add constraint approval_actions_remarks_check
  check (remarks is null or char_length(remarks) <= 2000);
