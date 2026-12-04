-- 0027_retention_purge_explicit_ids.sql -------------------------------------------
-- Backend audit (2026-12-03) — remove the preview/purge set drift in KI-008.
--
-- `lib/documents/retention.ts` lists the expired documents, deletes their
-- storage objects, then asks this function to delete "the expired rows" again.
-- The two reads are separate transactions, so a document that crosses the
-- retention boundary between them has its row deleted while its storage object
-- is never removed — medical data (PHI) outlives the retention window with no
-- row pointing at it.
--
-- The caller now passes the ids it actually removed from Storage. The function
-- still applies the retention predicate, so a caller cannot use ids to delete a
-- document that has not expired; it only narrows the set. `p_document_ids`
-- defaults to null, which keeps the previous "purge everything expired"
-- behaviour for callers that do not preview.

drop function if exists public.fn_purge_expired_medical_documents(int, boolean);

create function public.fn_purge_expired_medical_documents(
  p_retention_days int default 365,
  p_dry_run boolean default true,
  p_document_ids uuid[] default null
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
         and (p_document_ids is null or d.id = any (p_document_ids))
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
         and (p_document_ids is null or d.id = any (p_document_ids))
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

revoke all on function public.fn_purge_expired_medical_documents(int, boolean, uuid[]) from public;
grant execute on function public.fn_purge_expired_medical_documents(int, boolean, uuid[]) to authenticated, service_role;
