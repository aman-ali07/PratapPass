-- 0054_overdue_applications.sql -------------------------------------------------
-- "Pending requests must terminate at the expected return date."
--
-- Three pieces, because a time-based rule has three audiences:
--   1) the state check learns `expired`, so the sweep can close a request;
--   2) `private.block_overdue_approval` stops the one dangerous transition —
--      approving a request whose return time has already passed, which would
--      mint a pass for a trip that cannot happen. Rejection, withdrawal and the
--      sweep itself stay allowed, so cancellation paths never get stuck;
--   3) `fn_expire_stale_applications` does the closing: cancel the open steps,
--      mark the request `expired`, tell the student, and write the audit row.
--      It is cron-owned (service_role) and safe to re-run.
--
-- The sweep is a scheduled job rather than a side effect of reading, because a
-- read must not write. The review queue hides overdue rows in the meantime, and
-- the guard above means a stale tab cannot approve one.

-- 1) Closed states now include `expired` ---------------------------------------
alter table public.gate_pass_applications
  drop constraint gate_pass_applications_decided_state_check;

alter table public.gate_pass_applications
  add constraint gate_pass_applications_decided_state_check check (
    (status in ('submitted', 'under_review', 'additional_info_required')
       and decided_at is null)
    or (status in ('approved', 'rejected', 'completed', 'withdrawn', 'expired')
       and decided_at is not null)
  );

-- 2) Never approve an overdue request -----------------------------------------
-- Deliberately narrow: only the approval transition is refused. Rejection,
-- withdrawal, residency cancellation (0033) and the expiry sweep all remain
-- legal, so no cancellation path can be blocked by this rule.
create or replace function private.block_overdue_approval()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status = 'approved'
     and old.status is distinct from 'approved'
     and old.expected_return_at <= now() then
    raise exception
      'This request passed its expected return time and can no longer be approved'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists gate_pass_applications_block_overdue_approval
  on public.gate_pass_applications;

create trigger gate_pass_applications_block_overdue_approval
  before update of status on public.gate_pass_applications
  for each row execute function private.block_overdue_approval();

-- 3) The sweep ----------------------------------------------------------------
create or replace function public.fn_expire_stale_applications(p_limit int default 500)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 500), 1), 2000);
  v_app   public.gate_pass_applications;
  v_count int := 0;
begin
  for v_app in
    select * from public.gate_pass_applications
     where status in ('submitted', 'under_review', 'additional_info_required')
       and expected_return_at <= now()
     order by expected_return_at
     limit v_limit
     for update skip locked
  loop
    -- A paused info_requested step carries decision columns; a cancelled step
    -- must not (0024 decision-state check).
    update public.approval_steps
       set status = 'cancelled', decided_by = null, decided_at = null
     where application_id = v_app.id
       and status in ('pending', 'info_requested');

    update public.gate_pass_applications
       set status = 'expired', decided_at = now()
     where id = v_app.id;

    insert into public.notifications (user_id, type, title, body, application_id)
    values (
      v_app.student_id, 'application_closed', 'Application expired',
      'Your gate-pass application expired because its expected return time passed before it was approved. Submit a new request if you still need one.',
      v_app.id
    );

    insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
    values (
      null, 'application.cancelled', 'gate_pass_applications', v_app.id,
      jsonb_build_object('reason', 'expected_return_passed')
    );

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

-- Cron-owned: the sweep writes on behalf of no signed-in user, so only the
-- service role may call it.
revoke all on function public.fn_expire_stale_applications(int) from public, anon, authenticated;
grant execute on function public.fn_expire_stale_applications(int) to service_role;
