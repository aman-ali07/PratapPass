-- 0020_rule_for_reason.sql -----------------------------------------------------
-- KI-013: the apply form was reason-driven (only `medical` showed a document
-- input) while the database is rule-driven (`approval_rules.requires_medical_
-- document`, admin-editable). The two could disagree in both directions.
--
-- `approval_rules` is admin-only under RLS, so students cannot read the rule
-- that actually applies to them. These SECURITY DEFINER helpers expose exactly
-- the two fields the form needs for the CALLER's department, preferring the
-- department override over the global default — the same lookup `fn_submit_
-- application` performs. They grant no write access and never reveal chains.

-- fn_rule_for_reason: the effective rule for one reason (0 rows if unconfigured)
create or replace function public.fn_rule_for_reason(p_reason public.gate_reason)
returns table (
  requires_medical_document boolean,
  pass_validity_hours      integer
)
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_dept uuid;
begin
  if v_uid is null then
    raise exception 'Sign in to read application rules' using errcode = 'P0001';
  end if;

  v_dept := (select department_id from public.profiles where id = v_uid);

  return query
  select r.requires_medical_document, r.pass_validity_hours
  from public.approval_rules r
  where r.reason = p_reason
    and (r.department_id = v_dept or r.department_id is null)
  order by r.department_id nulls last
  limit 1;
end;
$$;

revoke execute on function public.fn_rule_for_reason(public.gate_reason) from anon, public;
grant execute on function public.fn_rule_for_reason(public.gate_reason) to authenticated;

-- fn_student_rules: every effective rule for the caller, for the form render
create or replace function public.fn_student_rules()
returns table (
  reason                    public.gate_reason,
  requires_medical_document boolean
)
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_dept uuid;
begin
  if v_uid is null then
    raise exception 'Sign in to read application rules' using errcode = 'P0001';
  end if;

  v_dept := (select department_id from public.profiles where id = v_uid);

  return query
  select distinct on (r.reason)
    r.reason,
    r.requires_medical_document
  from public.approval_rules r
  where r.department_id = v_dept or r.department_id is null
  order by r.reason, r.department_id nulls last;
end;
$$;

revoke execute on function public.fn_student_rules() from anon, public;
grant execute on function public.fn_student_rules() to authenticated;
