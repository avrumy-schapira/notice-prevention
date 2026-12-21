-- Automatic client emails for an extension / return (while automatic emails are on in Settings):
-- "Did it go through" a week after is always sent. The reminder 3 days before can be turned off per filing (on by default).
-- One email for the whole return: the reminder lists every payment still to come, sent when the first is near;
-- the check covers every payment whose date passed a week ago.
create or replace function auto_emails_due()
returns table (filing_id uuid, kind text, pay_date date, line_ids uuid[])
language sql stable security definer set search_path = public as $$
  with today as (select (now() at time zone 'America/New_York')::date d),
  l as (
    select pl.*, coalesce(pl.payment_date, filing_due_date(pl.filing_id)) pd, f.auto_emails remind
      from payment_lines pl join filings f on f.id = pl.filing_id
     where pl.direction = 'due' and pl.payment_status = 'pending' and f.email_sent_at is not null
       and f.status not in ('not_started', 'pulled_flags_open', 'ready_to_email')
  )
  select l.filing_id, 'reminder', min(l.pd), array_agg(l.id) from l, today
   where l.remind and l.reminder_sent_at is null and l.pd >= today.d
   group by l.filing_id, today.d
  having min(l.pd) - today.d between 0 and app_int('reminder_days_before', 3)
  union all
  select l.filing_id, 'paid_check', max(l.pd), array_agg(l.id) from l, today
   where l.confirmation_sent_at is null and l.client_paid_response is null
     and today.d - l.pd between app_int('check_days_after', 7) and app_int('check_days_after', 7) + 14
   group by l.filing_id
$$;
revoke all on function auto_emails_due() from public, anon, authenticated;
grant execute on function auto_emails_due() to service_role;
comment on column filings.auto_emails is 'Reminder email 3 days before the payments (on by default). "Did it go through" is always sent.';
