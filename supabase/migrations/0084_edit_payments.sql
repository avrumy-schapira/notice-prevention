-- Edit a payment after the fact (date, amount, method), from the year page. Anyone at the firm.
-- Extension / return payments keep what was pulled from UltraTax; the change is kept beside it as the actual payment,
-- so the filing work (checks, client emails) is not touched.
alter table payment_lines add column if not exists actual_amount numeric(14,2);
alter table payment_lines add column if not exists actual_date date;
alter table payment_lines add column if not exists actual_method text;
alter table payment_lines add column if not exists actual_note text;
alter table payment_lines add column if not exists actual_by uuid references profiles(id);
alter table payment_lines add column if not exists actual_at timestamptz;

create or replace function edit_payment_line(p_line uuid, p_amount numeric, p_date date, p_method text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare l payment_lines; clear boolean;
begin
  if not is_firm_user() then raise exception 'not allowed'; end if;
  select * into l from payment_lines where id = p_line;
  if not found then raise exception 'Payment not found.'; end if;
  if p_amount is not null and p_amount <= 0 then raise exception 'The amount must be more than 0.'; end if;
  -- the same as UltraTax: nothing to keep
  clear := coalesce(p_amount, l.amount) = l.amount and p_date is not distinct from l.payment_date
           and coalesce(p_method, l.method) = l.method and nullif(trim(coalesce(p_note, '')), '') is null;
  update payment_lines set
    actual_amount = case when clear or p_amount = l.amount then null else p_amount end,
    actual_date   = case when clear or p_date is not distinct from l.payment_date then null else p_date end,
    actual_method = case when clear or p_method = l.method then null else p_method end,
    actual_note   = case when clear then null else nullif(trim(coalesce(p_note, '')), '') end,
    actual_by = case when clear then null else auth.uid() end, actual_at = case when clear then null else now() end
   where id = p_line;
  insert into activity_log (filing_id, actor, action, details)
  values (l.filing_id, auth.uid(), 'payment_edited', jsonb_build_object('line', p_line, 'department', l.department,
    'amount', p_amount, 'date', p_date, 'method', p_method, 'cleared', clear));
end $$;
revoke all on function edit_payment_line(uuid, numeric, date, text, text) from public, anon;
grant execute on function edit_payment_line(uuid, numeric, date, text, text) to authenticated;

-- a plan payment: date, amount, who makes it; the plan total follows the amount.
-- A payment still to be made can't be moved before today.
create or replace function edit_plan_payment(p_id uuid, p_amount numeric, p_date date, p_who text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare p plan_payments;
begin
  if not is_firm_user() then raise exception 'not allowed'; end if;
  select * into p from plan_payments where id = p_id;
  if not found then raise exception 'Payment not found.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'The amount must be more than 0.'; end if;
  if p_who not in ('richelle', 'client') then raise exception 'Bad payer.'; end if;
  if p.status = 'scheduled' and p_date < (now() at time zone 'America/New_York')::date then
    raise exception 'A payment still to be made can''t be scheduled before today.';
  end if;
  update plan_payments set amount = p_amount, due_date = p_date, who_pays = p_who, note = nullif(trim(coalesce(p_note, '')), '') where id = p_id;
  update payment_plans set target_amount = target_amount + (p_amount - p.amount) where id = p.plan_id;
  insert into activity_log (entity_id, actor, action, details)
  select pl.entity_id, auth.uid(), 'plan_payment_edited', jsonb_build_object('department', pl.department, 'year', pl.tax_year,
    'from', jsonb_build_object('amount', p.amount, 'date', p.due_date, 'who', p.who_pays), 'to', jsonb_build_object('amount', p_amount, 'date', p_date, 'who', p_who))
    from payment_plans pl where pl.id = p.plan_id;
end $$;
revoke all on function edit_plan_payment(uuid, numeric, date, text, text) from public, anon;
grant execute on function edit_plan_payment(uuid, numeric, date, text, text) to authenticated;
