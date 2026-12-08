-- 0066: "today" is New York's date (the database runs in UTC: after 7 PM a date of today looked like the past),
-- and a payment date change never needs an email to the client: Fix in UT sets the date.

-- every function that decides "today" runs on New York time
alter function pull_apply(bigint) set timezone = 'America/New_York';
alter function agent_finish_job(text, bigint, jsonb, text) set timezone = 'America/New_York';
alter function upcoming_date(date) set timezone = 'America/New_York';
alter function request_date_fix(uuid, boolean) set timezone = 'America/New_York';
alter function request_enter_ultratax(uuid, text[], boolean) set timezone = 'America/New_York';

-- a date change is not a change the client is told about (only amounts, new payments, withdrawal turned on)
create or replace function line_changed(pl payment_lines) returns boolean language sql stable as $$
  select pl.sent_amount is null
      or pl.amount is distinct from pl.sent_amount
      or (pl.efw_on_requested_at is not null and pl.sent_method is distinct from 'efw')
$$;

-- Fix in UT on any payment date check: the date the client agreed to while it's still ahead, else the next business day
create or replace function request_date_fix(p_flag uuid, p_on boolean default true) returns void
language plpgsql security definer set search_path = public set timezone = 'America/New_York' as $$
declare fl flags; pl payment_lines; v_to date;
begin
  if coalesce(my_role()::text, '') <> 'admin' then raise exception 'Only the admin can do this.'; end if;
  select * into fl from flags where id = p_flag;
  if not found or fl.check_code not in ('final_date', 'date_past') then raise exception 'This check can’t be fixed in UltraTax.'; end if;
  select * into pl from payment_lines where id = fl.payment_line_id;
  if pl.manual_entry then raise exception 'This payment was entered on the site, not in UltraTax. Change it under Payments.'; end if;
  -- null = back to the agreed date; a date = that date (never in the past when it's sent)
  v_to := case when fl.check_code = 'date_past' or pl.sent_payment_date is null or pl.sent_payment_date < current_date
               then upcoming_date(pl.sent_payment_date) end;
  update payment_lines set date_fix_requested_at = case when p_on then now() end, date_fix_requested_by = case when p_on then auth.uid() end,
         date_fix_to = case when p_on then v_to end
   where id = pl.id;
  insert into activity_log (filing_id, actor, action, details)
  values (fl.filing_id, auth.uid(), case when p_on then 'turn_on_requested' else 'turn_on_cancelled' end,
          jsonb_build_object('payment', line_name(pl.department, pl.tax_type) || ' date to ' || to_char(coalesce(v_to, pl.sent_payment_date), 'MM/DD/YY')));
end $$;
revoke all on function request_date_fix(uuid, boolean) from public, anon;
grant execute on function request_date_fix(uuid, boolean) to authenticated;
