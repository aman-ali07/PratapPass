-- 0052_withdrawn_decided_state.sql ----------------------------------------------
-- 0046 added `withdrawn` to `app_status`, but the integrity constraint from
-- 0024 was never widened: it asserts that every status outside the three
-- in-flight states carries a `decided_at`. `withdrawn` belongs to neither
-- branch, so the first real withdrawal failed its own UPDATE with
-- `gate_pass_applications_decided_state_check` — the transition never worked.
--
-- A withdrawal is terminal and timestamped, exactly like a rejection, so it
-- joins the "decided" branch rather than the "in-flight" one.

alter table public.gate_pass_applications
  drop constraint gate_pass_applications_decided_state_check;

alter table public.gate_pass_applications
  add constraint gate_pass_applications_decided_state_check check (
    (status in ('submitted', 'under_review', 'additional_info_required')
       and decided_at is null)
    or (status in ('approved', 'rejected', 'completed', 'withdrawn')
       and decided_at is not null)
  );
