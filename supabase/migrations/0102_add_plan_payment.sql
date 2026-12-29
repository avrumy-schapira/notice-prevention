-- Add one more payment to a plan that is already running (on top of the plan total)
create or replace function add_plan_payment(p_plan uuid, p_date date, p_amount numeric, p_deadline date)
returns uuid language plpgsql security definer set search_path = public as $$
declare pl payment_plans; nid uuid;
begin
  if not is_firm_user() then raise exception 'not allowed'; end if;
  select * into pl from payment_plans where id = p_plan;
  if not found then raise exception 'Plan not found.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'The amount must be more than 0.'; end if;
  if p_date is null or p_date < (now() at time zone 'America/New_York')::date then raise exception 'A payment can''t be scheduled before today.'; end if;
  insert into plan_payments (plan_id, seq, due_date, installment_deadline, amount, who_pays)
  values (p_plan, 999, p_date, coalesce(p_deadline, p_date), round(p_amount, 2), pl.who_pays) returning id into nid;
  update payment_plans set target_amount = target_amount + round(p_amount, 2) where id = p_plan;
  update plan_payments x set seq = n.rn from (select id, row_number() over (order by due_date, seq) rn from plan_payments where plan_id = p_plan) n where x.id = n.id;
  insert into activity_log (entity_id, actor, action, details)
  values (pl.entity_id, auth.uid(), 'plan_payment_added', jsonb_build_object('department', pl.department, 'year', pl.tax_year, 'date', p_date, 'amount', round(p_amount, 2)));
  return nid;
end $$;
revoke all on function add_plan_payment(uuid, date, numeric, date) from public, anon;
grant execute on function add_plan_payment(uuid, date, numeric, date) to authenticated;
