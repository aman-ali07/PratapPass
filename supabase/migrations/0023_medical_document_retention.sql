-- 0023_medical_document_retention.sql -------------------------------------------
-- T-21: one-year retention for medical documents (KI-008).
--
-- The retention clock starts when the application reaches a terminal state
-- (approved / rejected / completed). `fn_purge_expired_medical_documents`
-- returns the storage paths so the server action can delete the private bucket
-- objects with the service role, then removes the rows and writes one audit
-- entry per document.
--
-- A dry run returns the same rows without deleting anything, so an admin can
-- inspect the batch first.

create or replace function public.fn_purge_expired_medical_documents(
  p_retention_days int default 365,
  p_dry_run boolean default true
) returns table (document_id uuid, storage_path text)
language plpgsql
security definer
set search_path = public
as $$
begin
  -- `is_admin()` is NULL (not false) for an anonymous caller, and `NOT NULL`
  -- is NULL — an `if not (...)` guard would silently allow the purge. Compare
  -- explicitly against true and default the role to ''.
  if coalesce(public.is_admin(), false) is not true
     and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only administrators may purge medical documents' using errcode = '42501';
  end if;
  if p_retention_days < 30 then
    raise exception 'Retention window must be at least 30 days' using errcode = '22023';
  end if;

  if p_dry_run then
    return query
      select d.id, d.storage_path
        from public.medical_documents d
        join public.gate_pass_applications a on a.id = d.application_id
       where a.status in ('approved', 'rejected', 'completed')
         and coalesce(a.decided_at, a.updated_at) < now() - make_interval(days => p_retention_days)
       order by d.uploaded_at;
    return;
  end if;

  -- One statement so the delete, the per-document audit rows, and the returned
  -- path list see exactly the same set (a concurrent purge cannot double-log).
  return query
    with expired as (
      select d.id, d.storage_path
        from public.medical_documents d
        join public.gate_pass_applications a on a.id = d.application_id
       where a.status in ('approved', 'rejected', 'completed')
         and coalesce(a.decided_at, a.updated_at) < now() - make_interval(days => p_retention_days)
    ),
    removed as (
      delete from public.medical_documents d
       using expired e
       where d.id = e.id
      returning d.id, d.storage_path
    ),
    logged as (
      insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
      select auth.uid(),
             'admin.medical_document_purged',
             'medical_document',
             r.id,
             jsonb_build_object('retention_days', p_retention_days)
        from removed r
      returning 1
    )
    select r.id, r.storage_path
      from removed r
     order by r.storage_path;
end;
$$;

revoke all on function public.fn_purge_expired_medical_documents(int, boolean) from public;
grant execute on function public.fn_purge_expired_medical_documents(int, boolean) to authenticated, service_role;
