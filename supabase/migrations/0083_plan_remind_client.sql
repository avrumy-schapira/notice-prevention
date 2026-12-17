-- Reminder email before each payment: off by default, turned on per plan.
-- Penalty savings shown to the client by default.
alter table payment_plans add column if not exists remind_client boolean not null default false;
alter table payment_plans alter column show_savings set default true;
alter table payment_plans add column if not exists emailed_at timestamptz;

create or replace function estimate_emails_due() returns table (kind text, entity_id uuid, pay_date date, payment_ids uuid[])
language sql stable security definer set search_path = public as $$
  with today as (select (now() at time zone 'America/New_York')::date d),
  p as (select pp.id, pp.due_date, pp.reminder_sent_at, pp.staff_notice_at, pl.entity_id, pl.remind_client
          from plan_payments pp join payment_plans pl on pl.id = pp.plan_id where pp.status = 'scheduled')
  select 'estimate_reminder', p.entity_id, p.due_date, array_agg(p.id) from p, today
   where p.remind_client and p.reminder_sent_at is null and p.due_date - today.d between 0 and app_int('reminder_days_before', 3)
   group by p.entity_id, p.due_date
  union all
  select 'estimates_due', null::uuid, today.d, array_agg(p.id) from p, today
   where p.staff_notice_at is null and p.due_date = today.d
   group by today.d
$$;
revoke all on function estimate_emails_due() from public, anon, authenticated;
grant execute on function estimate_emails_due() to service_role;
