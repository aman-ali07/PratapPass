-- 0022_email_outbox.sql ---------------------------------------------------------
-- T-21: transactional email delivery (KI-003, Resend).
--
-- Workflow notifications are written by SECURITY DEFINER SQL functions, which
-- cannot call an HTTP provider. Instead every notification insert is mirrored
-- into an outbox; the authenticated cron route drains it through Resend. This
-- keeps the workflow functions untouched and makes delivery retryable and
-- observable (status + attempts + last_error).
--
-- Medical documents are never included: only the notification title/body that
-- the student already sees in-app.

create table public.email_outbox (
  id              uuid        primary key default gen_random_uuid(),
  notification_id uuid        references public.notifications (id) on delete cascade,
  recipient_email text        not null,
  subject         text        not null,
  body            text        not null,
  status          text        not null default 'pending'
                    check (status in ('pending', 'sent', 'failed', 'skipped')),
  attempts        int         not null default 0 check (attempts >= 0),
  last_error      text,
  created_at      timestamptz not null default now(),
  sent_at         timestamptz,
  check (char_length(recipient_email) between 3 and 320)
);

create index email_outbox_pending_idx
  on public.email_outbox (created_at)
  where status = 'pending';

alter table public.email_outbox enable row level security;
revoke all on public.email_outbox from anon, authenticated;
grant all on public.email_outbox to service_role;

comment on table public.email_outbox is
  'Queued notification emails drained by /api/cron/email-outbox (KI-003).';

/**
 * Mirror a notification to the outbox. SECURITY DEFINER is required to resolve
 * the recipient address from auth.users, which the workflow roles cannot read.
 * A missing auth row (deleted account) simply skips the email.
 */
create or replace function public.fn_queue_notification_email()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
begin
  select u.email into v_email from auth.users u where u.id = new.user_id;
  if v_email is null or v_email = '' then
    return new;
  end if;

  insert into public.email_outbox (notification_id, recipient_email, subject, body)
  values (new.id, v_email, '[PratapPass] ' || new.title, new.body);

  return new;
end;
$$;

revoke all on function public.fn_queue_notification_email() from public;

create trigger notifications_queue_email
  after insert on public.notifications
  for each row execute function public.fn_queue_notification_email();
