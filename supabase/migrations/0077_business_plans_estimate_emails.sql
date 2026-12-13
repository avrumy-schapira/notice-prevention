-- 0077: business plan departments + estimated-payment emails.
-- Departments (payment_plans.department):
--   individual: IRS, NY (NYS + NYC), NJ                       schedule 'individual' (Apr 15, Jun 15, Sep 15, Jan 15)
--   1120 / 1120-S: NYS (CT-400), NYC (NYC-400)                schedule 'ny_corp'    (Mar 15, Jun 15, Sep 15, Dec 15)
--                  NJ CBT (CBT-150)                           schedule 'corporation' (Apr 15, Jun 15, Sep 15, Dec 15)
--   1065: NYC UBT (NYC-5UB)                                   schedule 'individual'
--   PTET NY                                                   schedule 'ptet'       (Mar 15, Jun 15, Sep 15, Dec 15)
-- Minimum = last year's tax for the department (110% only for IRS / NY individuals over the AGI limit).

alter table payment_plans drop constraint if exists payment_plans_schedule_check;
alter table payment_plans add constraint payment_plans_schedule_check check (schedule in ('individual', 'corporation', 'ny_corp', 'ptet'));

create or replace function plan_min_from(p_entity uuid, p_department text, p_year int, p_mfs boolean) returns numeric
language sql stable security definer set search_path = public as $$
  with d as (select case when p_department in ('NY', 'NYS') or p_department like 'NYS%' then 'NYS'
                         when p_department in ('NYC', 'NYC UBT') then 'NYC'
                         when p_department in ('NJ', 'NJ CBT') then 'NJ'
                         else p_department end dept,
                    case when p_department = 'NYC UBT' then 'UBT tax' else 'Total tax' end tt,
                    (p_department in ('IRS', 'NY') or (p_department like 'NYS%' and p_department <> 'NYS')) agi_rule),
       tax as (select a.amount from prior_year_amounts a, d where a.entity_id = p_entity and a.tax_year = p_year and a.department = d.dept and a.tax_type = d.tt),
       agi as (select a.amount from prior_year_amounts a, d where a.entity_id = p_entity and a.tax_year = p_year and a.department = d.dept and a.tax_type = 'AGI')
  select round((select amount from tax) *
         case when (select agi_rule from d) and coalesce((select amount from agi), 0) > case when p_mfs then 75000 else 150000 end then 1.10 else 1.00 end, 0)
$$;

-- after the return for p_year is in: recompute the minimum for that entity's p_year + 1 plans (every department but PTET)
create or replace function plan_safe_harbor_check(p_entity uuid, p_year int) returns void
language plpgsql security definer set search_path = public as $$
begin
  update payment_plans p
     set sh_new_min = plan_min_from(p.entity_id, p.department, p_year, p.married_separate), sh_new_from = p_year, sh_checked_at = now()
   where p.entity_id = p_entity and p.tax_year = p_year + 1 and p.schedule <> 'ptet'
     and (p.department in ('IRS', 'NY', 'NJ', 'NYS', 'NYC', 'NJ CBT', 'NYC UBT') or p.department like 'NYS%')
     and plan_min_from(p.entity_id, p.department, p_year, p.married_separate) is not null;
end $$;
revoke all on function plan_safe_harbor_check(uuid, int) from public, anon, authenticated;

-- estimated-payment emails (daily job): client reminder N days before, Richelle's list on the due day
alter table plan_payments add column if not exists staff_notice_at timestamptz;
insert into app_settings (key, value, note) values
  ('estimates_email', '', 'Richelle''s email: on each due day she gets the list of estimated payments due that day. Blank = not sent.')
on conflict (key) do nothing;
alter table email_templates drop constraint if exists email_templates_kind_check;
alter table email_templates add constraint email_templates_kind_check check (kind in ('review', 'reminder', 'paid_check', 'update', 'estimate_reminder'));
insert into email_templates (kind, subject, body) values ('estimate_reminder', 'Reminder: estimated tax payment on {date}',
'Dear {client},

This is a reminder about your estimated tax payment on {date}:

{payments}

{reminder_notes}

{savings}

Thank you,
Schapira CPA, P.C.')
on conflict (kind) do nothing;

create or replace function estimate_emails_due() returns table (kind text, entity_id uuid, pay_date date, payment_ids uuid[])
language sql stable security definer set search_path = public as $$
  with today as (select (now() at time zone 'America/New_York')::date d),
  p as (select pp.id, pp.due_date, pp.reminder_sent_at, pp.staff_notice_at, pl.entity_id
          from plan_payments pp join payment_plans pl on pl.id = pp.plan_id where pp.status = 'scheduled')
  select 'estimate_reminder', p.entity_id, p.due_date, array_agg(p.id) from p, today
   where p.reminder_sent_at is null and p.due_date - today.d between 0 and app_int('reminder_days_before', 3)
   group by p.entity_id, p.due_date
  union all
  select 'estimates_due', null::uuid, today.d, array_agg(p.id) from p, today
   where p.staff_notice_at is null and p.due_date = today.d
   group by today.d
$$;
revoke all on function estimate_emails_due() from public, anon, authenticated;
grant execute on function estimate_emails_due() to service_role;
