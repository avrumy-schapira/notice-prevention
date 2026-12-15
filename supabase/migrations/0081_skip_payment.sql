-- 0081: skip a scheduled plan payment. Its amount either moves to the later scheduled payments (plan total stays)
-- or is dropped (plan total goes down). Undo puts it back the same way.
alter table plan_payments drop constraint if exists plan_payments_status_check;
alter table plan_payments add constraint plan_payments_status_check check (status in ('scheduled', 'made', 'missed', 'skipped'));
alter table plan_payments add column if not exists skipped_moved numeric(14,2);

create or replace function plan_skip_payment(p_payment uuid, p_move boolean) returns void
language plpgsql security definer set search_path = public set timezone = 'America/New_York' as $$
declare p plan_payments; n int; each numeric; last_id uuid;
begin
  if not is_firm_user() then raise exception 'Not allowed.'; end if;
  select * into p from plan_payments where id = p_payment for update;
  if p.status <> 'scheduled' then raise exception 'Only a scheduled payment can be skipped.'; end if;
  if p_move then
    select count(*), (array_agg(id order by due_date desc, seq desc))[1] into n, last_id
      from plan_payments where plan_id = p.plan_id and status = 'scheduled' and id <> p.id and due_date >= greatest(current_date, p.due_date);
    if n = 0 then raise exception 'There is no later payment to move it to.'; end if;
    each := floor(p.amount / n * 100) / 100;
    update plan_payments set amount = amount + each + case when id = last_id then p.amount - each * n else 0 end
     where plan_id = p.plan_id and status = 'scheduled' and id <> p.id and due_date >= greatest(current_date, p.due_date);
  else
    update payment_plans set target_amount = target_amount - p.amount where id = p.plan_id;
  end if;
  update plan_payments set status = 'skipped', skipped_moved = case when p_move then p.amount else 0 end, completed_at = now(), completed_by = auth.uid() where id = p.id;
  insert into activity_log (entity_id, actor, action, details)
  select pl.entity_id, auth.uid(), 'plan_payment_skipped', jsonb_build_object('department', pl.department, 'year', pl.tax_year, 'date', p.due_date, 'amount', p.amount, 'moved to later payments', p_move)
    from payment_plans pl where pl.id = p.plan_id;
end $$;

create or replace function plan_unskip_payment(p_payment uuid) returns void
language plpgsql security definer set search_path = public set timezone = 'America/New_York' as $$
declare p plan_payments; left_ numeric; r record; n int; each numeric;
begin
  if not is_firm_user() then raise exception 'Not allowed.'; end if;
  select * into p from plan_payments where id = p_payment for update;
  if p.status <> 'skipped' then raise exception 'This payment is not skipped.'; end if;
  left_ := coalesce(p.skipped_moved, 0);
  if left_ > 0 then
    -- take the moved amount back off the later scheduled payments, evenly
    loop
      select count(*) into n from plan_payments where plan_id = p.plan_id and status = 'scheduled' and id <> p.id and due_date >= p.due_date and amount > 0;
      exit when n = 0 or left_ <= 0;
      each := greatest(0.01, floor(left_ / n * 100) / 100);
      for r in select id, amount from plan_payments where plan_id = p.plan_id and status = 'scheduled' and id <> p.id and due_date >= p.due_date and amount > 0 order by due_date desc loop
        exit when left_ <= 0;
        update plan_payments set amount = amount - least(r.amount, each, left_) where id = r.id;
        left_ := left_ - least(r.amount, each, left_);
      end loop;
    end loop;
  else
    update payment_plans set target_amount = target_amount + p.amount where id = p.plan_id;
  end if;
  update plan_payments set status = 'scheduled', skipped_moved = null, completed_at = null, completed_by = null where id = p.id;
end $$;
revoke all on function plan_skip_payment(uuid, boolean) from public, anon;
revoke all on function plan_unskip_payment(uuid) from public, anon;
grant execute on function plan_skip_payment(uuid, boolean), plan_unskip_payment(uuid) to authenticated;
