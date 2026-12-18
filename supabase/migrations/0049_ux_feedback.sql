-- 0049_ux_feedback.sql -----------------------------------------------------------
-- UX S-17(c): a one-tap "was this clear?" on the student's request page, so the
-- next round of fixes is prioritised on evidence instead of opinion.
--
-- Deliberately tiny: one row per (student, application, surface), so a student
-- can revise their answer but cannot stuff the table. Students write and read
-- only their own row; admins read all of it. Nothing here is joinable to a
-- medical document, and the comment is free text the student chose to write.

create table public.ux_feedback (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.profiles (id) on delete cascade,
  application_id uuid references public.gate_pass_applications (id) on delete set null,
  surface        text not null check (surface in ('request_detail')),
  helpful        boolean not null,
  comment        text check (comment is null or char_length(comment) <= 1000),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (user_id, application_id, surface)
);

create index ux_feedback_created_idx on public.ux_feedback (created_at desc);

alter table public.ux_feedback enable row level security;

create policy ux_feedback_select_own
  on public.ux_feedback for select to authenticated
  using (user_id = (select auth.uid()) or public.is_admin());

-- Every mutation flows through a SECURITY DEFINER function (0003), so clients
-- get SELECT only; Supabase's bootstrap ACL would otherwise leave table-wide
-- INSERT/UPDATE/DELETE granted (0029, guarded by tests/least-privilege.test.ts).
revoke insert, update, delete on public.ux_feedback from anon, authenticated;

-- One answer per (student, application, surface): re-answering updates in place.
create or replace function public.fn_submit_ux_feedback(
  p_application_id uuid,
  p_helpful boolean,
  p_comment text default null
)
returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := (select auth.uid());
  v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
begin
  if v_uid is null then
    raise exception 'Sign in to leave feedback' using errcode = 'P0001';
  end if;

  if p_application_id is not null and not exists (
    select 1 from public.gate_pass_applications
    where id = p_application_id and student_id = v_uid
  ) then
    raise exception 'Application not found' using errcode = 'P0001';
  end if;

  if v_comment is not null and char_length(v_comment) > 1000 then
    raise exception 'Keep feedback under 1000 characters' using errcode = 'P0001';
  end if;

  insert into public.ux_feedback (user_id, application_id, surface, helpful, comment)
  values (v_uid, p_application_id, 'request_detail', p_helpful, v_comment)
  on conflict (user_id, application_id, surface) do update
    set helpful = excluded.helpful,
        comment = excluded.comment,
        updated_at = now();

  return jsonb_build_object('ok', true);
end;
$$;

revoke execute on function public.fn_submit_ux_feedback(uuid, boolean, text)
  from anon, public;
grant execute on function public.fn_submit_ux_feedback(uuid, boolean, text)
  to authenticated;
