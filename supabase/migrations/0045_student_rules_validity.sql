-- 0045_student_rules_validity.sql -----------------------------------------------
-- UX S-05: the request form must state its own rules.
--
-- `fn_student_rules` already told the form whether a document is required, but
-- the pass window — the fact that decides whether a trip is even possible — was
-- only visible after approval. It now also returns the effective rule's
-- `pass_validity_hours`, so the form can show "your pass will be valid until …"
-- and bound the return input without a second round trip.
--
-- Changing a return type cannot use CREATE OR REPLACE, so the function is
-- dropped and recreated with the same name and argument list; callers see one
-- extra column and no signature change.

drop function if exists public.fn_student_rules();

create function public.fn_student_rules()
returns table (
  reason                    public.gate_reason,
  requires_medical_document boolean,
  pass_validity_hours       integer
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
    r.requires_medical_document,
    r.pass_validity_hours
  from public.approval_rules r
  where r.department_id = v_dept or r.department_id is null
  order by r.reason, r.department_id nulls last;   -- department row wins
end;
$$;

revoke execute on function public.fn_student_rules() from anon, public;
grant execute on function public.fn_student_rules() to authenticated;
