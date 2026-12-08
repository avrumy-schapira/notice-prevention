-- 0070: payment plans = the safe-harbor minimum per department, raised only by Adjust %, less one Prepayments number.
--  * minimum: 100% of last year's tax, 110% if last year's AGI > $150,000 ($75,000 MFS); federal AGI for IRS, NY AGI for NY; NJ always 100%
--  * last year = the latest filed return before the plan year (2025 for a 2027 plan until the 2026 return is in)
--  * one check: when the return for the year before the plan is pulled (1040 return with result.safeHarbor), the minimum is
--    recomputed from it; a plan below it shows "Plan below new safe harbor - raise remaining payments by $X" (Update plan).
--    Plans are checked only against the return right before their year, so nothing is checked after the plan year's own return.

alter table payment_plans add column if not exists adjust_pct numeric(6,2);          -- e.g. 120 = 120% of last year's tax
alter table payment_plans add column if not exists safe_harbor_min numeric(14,2);    -- the minimum when the plan was set up (before prepayments)
alter table payment_plans add column if not exists prepayments numeric(14,2) not null default 0;   -- withholding + overpayment applied + PTET, one number
alter table payment_plans add column if not exists prior_year_from int;              -- the return year the minimum came from
alter table payment_plans add column if not exists sh_new_min numeric(14,2);         -- the minimum recomputed from the newer return
alter table payment_plans add column if not exists sh_new_from int;
alter table payment_plans add column if not exists sh_checked_at timestamptz;
-- the plan (installments + prepayments) can never be below the minimum it was set up with
alter table payment_plans drop constraint if exists payment_plans_min_chk;
alter table payment_plans add constraint payment_plans_min_chk check (safe_harbor_min is null or target_amount + prepayments >= safe_harbor_min) not valid;

-- the safe-harbor minimum for an individual plan from one year's return; null when that year isn't loaded
create or replace function plan_min_from(p_entity uuid, p_department text, p_year int, p_mfs boolean) returns numeric
language sql stable security definer set search_path = public as $$
  with d as (select case when p_department like 'NYS%' then 'NYS' else p_department end dept),
       tax as (select a.amount from prior_year_amounts a, d where a.entity_id = p_entity and a.tax_year = p_year and a.department = d.dept and a.tax_type = 'Total tax'),
       agi as (select a.amount from prior_year_amounts a, d where a.entity_id = p_entity and a.tax_year = p_year and a.department = d.dept and a.tax_type = 'AGI')
  select round((select amount from tax) *
         case when (select dept from d) <> 'NJ' and coalesce((select amount from agi), 0) > case when p_mfs then 75000 else 150000 end then 1.10 else 1.00 end, 0)
$$;

-- after the return for p_year is in: recompute the minimum for that entity's p_year + 1 individual plans
create or replace function plan_safe_harbor_check(p_entity uuid, p_year int) returns void
language plpgsql security definer set search_path = public as $$
begin
  update payment_plans p
     set sh_new_min = plan_min_from(p.entity_id, p.department, p_year, p.married_separate), sh_new_from = p_year, sh_checked_at = now()
   where p.entity_id = p_entity and p.tax_year = p_year + 1 and p.schedule = 'individual'
     and (p.department in ('IRS', 'NJ') or p.department like 'NYS%')
     and plan_min_from(p.entity_id, p.department, p_year, p.married_separate) is not null;
end $$;
revoke all on function plan_safe_harbor_check(uuid, int) from public, anon, authenticated;

-- Update plan: raise the remaining (scheduled, not past) payments by what's missing, evenly; the new minimum becomes the plan's minimum
create or replace function plan_raise_to_safe_harbor(p_plan uuid) returns numeric
language plpgsql security definer set search_path = public set timezone = 'America/New_York' as $$
declare p payment_plans; gap numeric; n int; each numeric; rest numeric;
begin
  if coalesce(my_role()::text, '') not in ('admin', 'manager') then raise exception 'Only the admin can do this.'; end if;
  select * into p from payment_plans where id = p_plan;
  if p.sh_new_min is null then raise exception 'There is no new safe harbor for this plan.'; end if;
  gap := p.sh_new_min - (p.target_amount + p.prepayments);
  if gap <= 0 then raise exception 'The plan already meets the new safe harbor.'; end if;
  select count(*) into n from plan_payments where plan_id = p.id and status = 'scheduled' and due_date >= current_date;
  if n = 0 then raise exception 'No payments are left to raise. Add a payment for the rest by hand.'; end if;
  each := floor(gap / n); rest := gap - each * n;
  update plan_payments x set amount = amount + each + case when x.id = (select id from plan_payments where plan_id = p.id and status = 'scheduled' and due_date >= current_date order by seq desc limit 1) then rest else 0 end
   where plan_id = p.id and status = 'scheduled' and due_date >= current_date;
  update payment_plans set target_amount = target_amount + gap, safe_harbor_min = sh_new_min, prior_year_from = sh_new_from where id = p.id;
  insert into activity_log (entity_id, actor, action, details)
  values (p.entity_id, auth.uid(), 'payment_plan_raised', jsonb_build_object('department', p.department, 'year', p.tax_year, 'raised by', gap, 'from return', p.sh_new_from));
  return gap;
end $$;
revoke all on function plan_raise_to_safe_harbor(uuid) from public, anon;
grant execute on function plan_raise_to_safe_harbor(uuid) to authenticated;

-- a 1040 return pull that brings result.safeHarbor {us_total_tax, us_agi, ny_tax, ny_agi, nj_tax}: keep it as that year's amounts, then check next year's plans
do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); begin
  if md5(s) <> '1e775e3cbc07b762038dac987d80a562' then raise exception 'pull_apply differs'; end if;
  if position($o$  -- move the filing to the right step (only before the email goes out)$o$ in s) = 0 then raise exception 'pull_apply anchor'; end if;
  s := replace(s, $o$  -- move the filing to the right step (only before the email goes out)$o$,
$n$  -- this year's tax and AGI (1040 return): next year's payment plans are checked against them
  if j.return_type = '1040' and j.stage = 'return' and jsonb_typeof(res->'safeHarbor') = 'object' then
    insert into prior_year_amounts (entity_id, tax_year, department, tax_type, amount, source)
    select f.entity_id, f.tax_year, v.d, v.t, (res->'safeHarbor'->>v.k)::numeric, 'UltraTax pull'
      from (values ('IRS', 'Total tax', 'us_total_tax'), ('IRS', 'AGI', 'us_agi'), ('NYS', 'Total tax', 'ny_tax'), ('NYS', 'AGI', 'ny_agi'), ('NJ', 'Total tax', 'nj_tax')) v(d, t, k)
     where res->'safeHarbor'->>v.k ~ '^-?[0-9]+(\.[0-9]+)?$'
    on conflict (entity_id, tax_year, department, tax_type) do update set amount = excluded.amount, source = excluded.source;
    perform plan_safe_harbor_check(f.entity_id, f.tax_year);
  end if;
  -- move the filing to the right step (only before the email goes out)$n$);
  execute s;
end $d$;

-- departments: IRS, NY (= NYS + NYC), NJ, PTET NY
create or replace function plan_min_from(p_entity uuid, p_department text, p_year int, p_mfs boolean) returns numeric
language sql stable security definer set search_path = public as $$
  with d as (select case when p_department = 'NY' or p_department like 'NYS%' then 'NYS' else p_department end dept),
       tax as (select a.amount from prior_year_amounts a, d where a.entity_id = p_entity and a.tax_year = p_year and a.department = d.dept and a.tax_type = 'Total tax'),
       agi as (select a.amount from prior_year_amounts a, d where a.entity_id = p_entity and a.tax_year = p_year and a.department = d.dept and a.tax_type = 'AGI')
  select round((select amount from tax) *
         case when (select dept from d) <> 'NJ' and coalesce((select amount from agi), 0) > case when p_mfs then 75000 else 150000 end then 1.10 else 1.00 end, 0)
$$;
create or replace function plan_safe_harbor_check(p_entity uuid, p_year int) returns void
language plpgsql security definer set search_path = public as $$
begin
  update payment_plans p
     set sh_new_min = plan_min_from(p.entity_id, p.department, p_year, p.married_separate), sh_new_from = p_year, sh_checked_at = now()
   where p.entity_id = p_entity and p.tax_year = p_year + 1 and p.schedule = 'individual'
     and (p.department in ('IRS', 'NY', 'NJ') or p.department like 'NYS%')
     and plan_min_from(p.entity_id, p.department, p_year, p.married_separate) is not null;
end $$;
revoke all on function plan_safe_harbor_check(uuid, int) from public, anon, authenticated;
