-- 0021_rate_limit_and_health.sql -----------------------------------------------
-- T-21: shared rate limiting (KI-009) and a readiness probe.
--
-- Vercel functions are stateless, so a per-process counter resets on every cold
-- start and deploy and is trivially bypassed by scaling out. The bucket table
-- lives in Postgres, which every instance shares. Buckets are keyed by
-- `<route>:<ip-or-user>`; the caller never sees another bucket's state.
--
-- Clients have no direct table access: the single entry point is a SECURITY
-- DEFINER function granted to anon/authenticated (login and the public verify
-- endpoint run before a session exists).

create table public.rate_limit_buckets (
  bucket       text        primary key,
  window_start timestamptz not null,
  hits         int         not null check (hits > 0),
  check (char_length(bucket) between 1 and 200)
);

alter table public.rate_limit_buckets enable row level security;
revoke all on public.rate_limit_buckets from anon, authenticated;
grant all on public.rate_limit_buckets to service_role;

comment on table public.rate_limit_buckets is
  'Fixed-window rate-limit counters (KI-009). Written only via fn_rate_limit_hit.';

/**
 * Record one hit for `p_bucket` and report whether the caller is still inside
 * the allowance. Atomic under concurrent requests: the ON CONFLICT update
 * serialises on the primary key row.
 */
create or replace function public.fn_rate_limit_hit(
  p_bucket text,
  p_limit int,
  p_window_seconds int
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_hits int;
begin
  if p_limit < 1 or p_window_seconds < 1 then
    raise exception 'Invalid rate limit configuration' using errcode = '22023';
  end if;
  -- A malformed key must never collapse every caller into one shared bucket.
  if p_bucket is null or char_length(p_bucket) < 3 or char_length(p_bucket) > 200 then
    raise exception 'Invalid rate limit bucket' using errcode = '22023';
  end if;

  insert into public.rate_limit_buckets as b (bucket, window_start, hits)
  values (p_bucket, v_now, 1)
  on conflict (bucket) do update
    set hits = case
                 when b.window_start <= v_now - make_interval(secs => p_window_seconds) then 1
                 else b.hits + 1
               end,
        window_start = case
                 when b.window_start <= v_now - make_interval(secs => p_window_seconds) then v_now
                 else b.window_start
               end
  returning hits into v_hits;

  return v_hits <= p_limit;
end;
$$;

revoke all on function public.fn_rate_limit_hit(text, int, int) from public;
grant execute on function public.fn_rate_limit_hit(text, int, int) to anon, authenticated, service_role;

/** Drop windows that ended long ago; called by the cron route, never by clients. */
create or replace function public.fn_rate_limit_prune(p_older_than_seconds int default 86400)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_removed int;
begin
  if p_older_than_seconds < 60 then
    raise exception 'Prune window must be at least 60 seconds' using errcode = '22023';
  end if;
  delete from public.rate_limit_buckets
   where window_start < now() - make_interval(secs => p_older_than_seconds);
  get diagnostics v_removed = row_count;
  return v_removed;
end;
$$;

revoke all on function public.fn_rate_limit_prune(int) from public;
grant execute on function public.fn_rate_limit_prune(int) to service_role;

/**
 * Readiness probe: proves the database answers. Deliberately free of counts or
 * identifiers so the unauthenticated health route leaks nothing operational.
 */
create or replace function public.fn_health()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('ok', true);
$$;

revoke all on function public.fn_health() from public;
grant execute on function public.fn_health() to anon, authenticated, service_role;
