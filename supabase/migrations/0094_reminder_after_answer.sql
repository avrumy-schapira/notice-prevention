-- Return / extension reminder: none when the client answered within N days before the payment date (Settings)
insert into app_settings (key, value, note) values ('reminder_skip_days', '7', 'No reminder when the client answered within this many days before the payment')
on conflict (key) do nothing;

create or replace function auto_emails_due()
returns table (filing_id uuid, kind text, pay_date date, line_ids uuid[])
language sql stable security definer set search_path = public as $$
  with today as (select (now() at time zone 'America/New_York')::date d),
  l as (
    select pl.*, coalesce(pl.payment_date, filing_due_date(pl.filing_id)) pd, f.auto_emails remind,
           (f.client_responded_at at time zone 'America/New_York')::date answered
      from payment_lines pl join filings f on f.id = pl.filing_id
     where pl.direction = 'due' and pl.payment_status = 'pending' and f.email_sent_at is not null
       and f.status not in ('not_started', 'pulled_flags_open', 'ready_to_email')
  )
  select l.filing_id, 'reminder', min(l.pd), array_agg(l.id) from l, today
   where l.remind and l.reminder_sent_at is null and l.pd >= today.d
     and (l.answered is null or l.pd - l.answered > app_int('reminder_skip_days', 7))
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
