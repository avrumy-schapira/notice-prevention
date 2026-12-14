-- 0079: one-time payments recorded by hand, and custom payment schedules (dates and amounts typed in).
-- recorded_payments: a payment made outside the plan (date, amount, how), per client / tax year / department.
--   When the year's plan for that department exists, it is linked; "lower the remaining payments" takes the amount
--   off the plan's scheduled payments that are still ahead (plan total stays the same).
-- payment_plans.frequency 'custom': the payments are the dates and amounts typed in.

create table if not exists recorded_payments (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references entities(id) on delete cascade,
  tax_year int not null check (tax_year between 2020 and 2100),
  department text not null,
  paid_on date not null,
  amount numeric(14,2) not null check (amount > 0),
  method text not null default 'efw' check (method in ('efw', 'check', 'credit_card', 'other')),
  note text,
  plan_id uuid references payment_plans(id) on delete set null,
  lowered_plan boolean not null default false,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists recorded_payments_entity on recorded_payments (entity_id, tax_year);
alter table recorded_payments enable row level security;
drop policy if exists read_all on recorded_payments;
drop policy if exists staff_write on recorded_payments;
create policy read_all on recorded_payments for select using (is_firm_user());
create policy staff_write on recorded_payments for all using (is_firm_user()) with check (is_firm_user());
grant select, insert, update, delete on recorded_payments to authenticated;

alter table payment_plans drop constraint if exists payment_plans_frequency_check;
alter table payment_plans add constraint payment_plans_frequency_check check (frequency in ('quarterly', 'monthly', 'custom'));

-- take p_amount off the plan's scheduled payments still ahead, evenly; a payment that reaches $0 is removed
create or replace function plan_lower_remaining(p_plan uuid, p_amount numeric) returns numeric
language plpgsql security definer set search_path = public set timezone = 'America/New_York' as $$
declare left_ numeric := round(p_amount, 2); r record; n int; each numeric; took numeric := 0;
begin
  if not is_firm_user() then raise exception 'Not allowed.'; end if;
  loop
    select count(*) into n from plan_payments where plan_id = p_plan and status = 'scheduled' and due_date >= current_date and amount > 0;
    exit when n = 0 or left_ <= 0;
    each := floor(left_ / n * 100) / 100;
    if each <= 0 then each := left_; end if;
    for r in select id, amount from plan_payments where plan_id = p_plan and status = 'scheduled' and due_date >= current_date and amount > 0 order by due_date desc loop
      exit when left_ <= 0;
      update plan_payments set amount = amount - least(r.amount, each, left_) where id = r.id;
      took := took + least(r.amount, each, left_);
      left_ := left_ - least(r.amount, each, left_);
    end loop;
  end loop;
  delete from plan_payments where plan_id = p_plan and status = 'scheduled' and amount <= 0;
  -- renumber
  update plan_payments x set seq = s.rn from (select id, row_number() over (order by due_date, seq) rn from plan_payments where plan_id = p_plan) s where x.id = s.id;
  return took;
end $$;
revoke all on function plan_lower_remaining(uuid, numeric) from public, anon;
grant execute on function plan_lower_remaining(uuid, numeric) to authenticated;
