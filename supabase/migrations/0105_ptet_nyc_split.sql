-- NY PTET plan: the NYC part of the plan and of each payment (the rest is NYS), so Richelle knows what goes where
alter table payment_plans add column if not exists nyc_amount numeric(14,2);
alter table plan_payments add column if not exists nyc_amount numeric(14,2);

-- a payment added later, or a changed amount, keeps the plan's NYS / NYC split
create or replace function plan_payment_nyc_split() returns trigger
language plpgsql security definer set search_path = public as $$
declare pl payment_plans;
begin
  if tg_op = 'INSERT' then
    if new.nyc_amount is null then
      select * into pl from payment_plans where id = new.plan_id;
      if coalesce(pl.nyc_amount, 0) > 0 and pl.target_amount > 0 then
        new.nyc_amount := round(new.amount * pl.nyc_amount / pl.target_amount, 2);
      end if;
    end if;
  elsif new.amount is distinct from old.amount and new.nyc_amount is not distinct from old.nyc_amount
        and coalesce(old.nyc_amount, 0) > 0 and old.amount > 0 then
    new.nyc_amount := round(new.amount * old.nyc_amount / old.amount, 2);
  end if;
  return new;
end $$;
drop trigger if exists plan_payment_nyc_split on plan_payments;
create trigger plan_payment_nyc_split before insert or update of amount on plan_payments for each row execute function plan_payment_nyc_split();
