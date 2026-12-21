-- Delete a payment from the year page (anyone at the firm).
-- Plan payment: removed from the plan; the plan total goes down. One-time: deleted (by the site directly).
-- Extension / return payment: the filing keeps UltraTax's line; it's marked removed on the year page (and can be restored).
alter table payment_lines add column if not exists actual_removed boolean not null default false;

create or replace function delete_plan_payment(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p plan_payments; pl payment_plans;
begin
  if not is_firm_user() then raise exception 'not allowed'; end if;
  select * into p from plan_payments where id = p_id;
  if not found then raise exception 'Payment not found.'; end if;
  select * into pl from payment_plans where id = p.plan_id;
  delete from plan_payments where id = p_id;
  if p.status <> 'skipped' then update payment_plans set target_amount = greatest(0, target_amount - p.amount) where id = p.plan_id; end if;
  -- number the rest again
  update plan_payments x set seq = n.rn from (select id, row_number() over (order by due_date, seq) rn from plan_payments where plan_id = p.plan_id) n where x.id = n.id;
  insert into activity_log (entity_id, actor, action, details)
  values (pl.entity_id, auth.uid(), 'plan_payment_deleted', jsonb_build_object('department', pl.department, 'year', pl.tax_year, 'date', p.due_date, 'amount', p.amount, 'status', p.status));
end $$;
revoke all on function delete_plan_payment(uuid) from public, anon;
grant execute on function delete_plan_payment(uuid) to authenticated;

create or replace function remove_payment_line(p_line uuid, p_removed boolean) returns void
language plpgsql security definer set search_path = public as $$
declare l payment_lines;
begin
  if not is_firm_user() then raise exception 'not allowed'; end if;
  select * into l from payment_lines where id = p_line;
  if not found then raise exception 'Payment not found.'; end if;
  update payment_lines set actual_removed = p_removed, actual_by = auth.uid(), actual_at = now() where id = p_line;
  insert into activity_log (filing_id, actor, action, details)
  values (l.filing_id, auth.uid(), case when p_removed then 'payment_removed' else 'payment_restored' end, jsonb_build_object('line', p_line, 'department', l.department, 'amount', l.amount));
end $$;
revoke all on function remove_payment_line(uuid, boolean) from public, anon;
grant execute on function remove_payment_line(uuid, boolean) to authenticated;
