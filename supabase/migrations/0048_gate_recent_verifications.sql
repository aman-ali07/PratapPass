-- 0048_gate_recent_verifications.sql ---------------------------------------------
-- UX S-13: after a verdict the gate device offers "Scan next" and a short list
-- of what this guard just verified, so a mis-scan is caught immediately.
--
-- `gate_verification_logs` is admin-read-only by policy (0004) and that stays
-- true: gate staff read only their OWN last events through this definer
-- function, which mirrors the column set the gate page already shows and never
-- exposes the applicant, reason or documents.

create or replace function public.fn_gate_recent_verifications(p_limit integer default 5)
returns table (
  pass_code   text,
  event       public.verification_event,
  result      public.verification_result,
  occurred_at timestamptz
)
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_role public.user_role := public.get_user_role((select auth.uid()));
begin
  if v_role is null or v_role not in ('security', 'admin') then
    raise exception 'Only gate security or administrators may list recent verifications'
      using errcode = 'P0001';
  end if;

  return query
  select gp.pass_code, l.event, l.result, l.occurred_at
  from public.gate_verification_logs l
  join public.gate_passes gp on gp.id = l.pass_id
  where l.gate_user_id = (select auth.uid())
  order by l.occurred_at desc
  limit greatest(1, least(coalesce(p_limit, 5), 20));
end;
$$;

revoke execute on function public.fn_gate_recent_verifications(integer) from anon, public;
grant execute on function public.fn_gate_recent_verifications(integer) to authenticated;
