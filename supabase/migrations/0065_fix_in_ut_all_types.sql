-- 0065: Fix in UT for every check the agent can now change, on every return type
--  * date_past (payment date before today): Fix in UT sets the date (the date the client agreed to if still ahead, else the next business day)
--  * final_date stays: back to the date the client agreed to
--  * 1120 / 1120-S NY extension CT-5: the agent can turn the payment ON (efw_on); turning it OFF is still by hand, so it is not sent as no_efw
--  * a withdrawal turned on with a date that has passed gets the next business day
--  * state_bank: a new bank for NY State / NYC / NJ on a payment entered on the site goes to the agent with Enter in UltraTax (banks);
--    other states (the agent doesn't have their screens) stay by hand

alter table payment_lines add column if not exists date_fix_to date;   -- null = back to the date the client agreed to

-- a date for UltraTax: the given date if still ahead, else the next business day after today
create or replace function upcoming_date(d date) returns date language sql stable as $$
  select case when d is null or d < current_date then next_business_day(current_date + 1) else d end
$$;

-- Fix in UT on a payment date: final_date -> back to the agreed date; date_past -> the agreed date if still ahead, else the next business day
create or replace function request_date_fix(p_flag uuid, p_on boolean default true) returns void
language plpgsql security definer set search_path = public as $$
declare fl flags; pl payment_lines; v_to date;
begin
  if coalesce(my_role()::text, '') <> 'admin' then raise exception 'Only the admin can do this.'; end if;
  select * into fl from flags where id = p_flag;
  if not found or fl.check_code not in ('final_date', 'date_past') then raise exception 'This check can’t be fixed in UltraTax.'; end if;
  select * into pl from payment_lines where id = fl.payment_line_id;
  if p_on and fl.check_code = 'final_date' and (pl.sent_payment_date is null or pl.sent_payment_date < current_date) then
    raise exception 'The date the client agreed to has passed. Send an update instead.';
  end if;
  if pl.manual_entry then raise exception 'This payment was entered on the site, not in UltraTax. Change it under Payments.'; end if;
  v_to := case when fl.check_code = 'date_past' then upcoming_date(pl.sent_payment_date) end;
  update payment_lines set date_fix_requested_at = case when p_on then now() end, date_fix_requested_by = case when p_on then auth.uid() end,
         date_fix_to = case when p_on then v_to end
   where id = pl.id;
  insert into activity_log (filing_id, actor, action, details)
  values (fl.filing_id, auth.uid(), case when p_on then 'turn_on_requested' else 'turn_on_cancelled' end,
          jsonb_build_object('payment', line_name(pl.department, pl.tax_type) || ' date to ' || to_char(coalesce(v_to, pl.sent_payment_date), 'MM/DD/YY')));
end $$;
revoke all on function request_date_fix(uuid, boolean) from public, anon;
grant execute on function request_date_fix(uuid, boolean) to authenticated;

-- a new date set for a past date is a change the client hasn't seen (an update goes out); back to the agreed date is not
create or replace function line_changed(pl payment_lines) returns boolean language sql stable as $$
  select pl.sent_amount is null
      or pl.amount is distinct from pl.sent_amount
      or (pl.direction = 'due' and pl.method = 'efw' and pl.payment_date is distinct from pl.sent_payment_date
          and (pl.date_fix_requested_at is null or pl.date_fix_to is distinct from pl.sent_payment_date))
      or (pl.efw_on_requested_at is not null and pl.sent_method is distinct from 'efw')
$$;

-- new banks: payments entered on the site for NY State / NYC / NJ go to the agent too (it has those bank screens)
do $d$ declare s text := pg_get_functiondef('new_bank_plan(uuid)'::regprocedure); n int; begin
  if md5(s) <> '92362448e72a929bcf91b6d6c06a0472' then raise exception 'new_bank_plan differs'; end if;
  n := (length(s) - length(replace(s, 'and not pl.manual_entry', ''))) / length('and not pl.manual_entry');
  if n <> 2 then raise exception 'new_bank_plan anchors: %', n; end if;
  s := replace(s, 'and not pl.manual_entry', $n$and (not pl.manual_entry or pl.department in ('NYS', 'NYC', 'NJ'))$n$);
  execute s;
end $d$;

-- state_bank: NY State / NYC / NJ -> Enter in UltraTax; other states -> by hand
do $d$ declare s text := pg_get_functiondef('sync_bank_state(uuid)'::regprocedure); begin
  if md5(s) <> '85dd98465fc025d4eb66074a4d1057df' then raise exception 'sync_bank_state differs'; end if;
  if position($o$         '), not the federal bank. Enter it in UltraTax by hand.'$o$ in s) = 0 then raise exception 'sync_bank_state anchor'; end if;
  s := replace(s, $o$         '), not the federal bank. Enter it in UltraTax by hand.'$o$,
                  $n$         '), not the federal bank. ' ||
         case when pl.department in ('NYS', 'NYC', 'NJ') then 'Press Enter in UltraTax to enter it.' else 'Enter it in UltraTax by hand.' end$n$);
  execute s;
end $d$;

-- Enter in UltraTax: the date for each Fix in UT date; CT-5 is never sent to be turned off; a withdrawal turned on gets a date that's still ahead
do $d$ declare s text := pg_get_functiondef('request_enter_ultratax(uuid,text[],boolean)'::regprocedure); begin
  if md5(s) <> '325e9bbeac985b85c357237b52ad00c6' then raise exception 'request_enter_ultratax differs'; end if;
  -- no_efw: the agent can't turn the CT-5 payment off
  if position($o$    from payment_lines where filing_id = p_filing and direction = 'due' and response = 'modified' and new_method in ('credit_card', 'check') and not manual_entry;$o$ in s) = 0 then raise exception 'anchor no_efw'; end if;
  s := replace(s, $o$    from payment_lines where filing_id = p_filing and direction = 'due' and response = 'modified' and new_method in ('credit_card', 'check') and not manual_entry;$o$,
                  $n$    from payment_lines where filing_id = p_filing and direction = 'due' and response = 'modified' and new_method in ('credit_card', 'check') and not manual_entry
     and not (department = 'NYS' and tax_type like 'CT-5%');$n$);
  -- efw_on: a date that has passed becomes the next business day
  if position($o$'date', to_char(coalesce(sent_payment_date, payment_date, filing_due_date(p_filing)), 'MM/DD/YYYY')) order by department, tax_type), '[]'::jsonb),$o$ in s) = 0 then raise exception 'anchor efw_on'; end if;
  s := replace(s, $o$'date', to_char(coalesce(sent_payment_date, payment_date, filing_due_date(p_filing)), 'MM/DD/YYYY')) order by department, tax_type), '[]'::jsonb),$o$,
                  $n$'date', to_char(upcoming_date(coalesce(sent_payment_date, payment_date, filing_due_date(p_filing))), 'MM/DD/YYYY')) order by department, tax_type), '[]'::jsonb),$n$);
  if position($o$                            to_char(coalesce(sent_payment_date, payment_date, filing_due_date(p_filing)), 'MM/DD/YYYY') order by department, tax_type), '[]'::jsonb)$o$ in s) = 0 then raise exception 'anchor efw_on show'; end if;
  s := replace(s, $o$                            to_char(coalesce(sent_payment_date, payment_date, filing_due_date(p_filing)), 'MM/DD/YYYY') order by department, tax_type), '[]'::jsonb)$o$,
                  $n$                            to_char(upcoming_date(coalesce(sent_payment_date, payment_date, filing_due_date(p_filing))), 'MM/DD/YYYY') order by department, tax_type), '[]'::jsonb)$n$);
  -- payment_dates: the agreed date (final_date) or the new date (date_past, never in the past)
  if position($o$  select coalesce(jsonb_agg(jsonb_build_object('dept', ut_dept(department), 'form', ut_form(tax_type), 'date', to_char(sent_payment_date, 'MM/DD/YYYY')) order by department, tax_type), '[]'::jsonb),
         coalesce(jsonb_agg(line_name(department, tax_type) || ' date to ' || to_char(sent_payment_date, 'MM/DD/YYYY') order by department, tax_type), '[]'::jsonb)
    into dts, dts_show
    from payment_lines where filing_id = p_filing and direction = 'due' and date_fix_requested_at is not null and not manual_entry
     and sent_payment_date is not null and payment_date is distinct from sent_payment_date;$o$ in s) = 0 then raise exception 'anchor dates'; end if;
  s := replace(s, $o$  select coalesce(jsonb_agg(jsonb_build_object('dept', ut_dept(department), 'form', ut_form(tax_type), 'date', to_char(sent_payment_date, 'MM/DD/YYYY')) order by department, tax_type), '[]'::jsonb),
         coalesce(jsonb_agg(line_name(department, tax_type) || ' date to ' || to_char(sent_payment_date, 'MM/DD/YYYY') order by department, tax_type), '[]'::jsonb)
    into dts, dts_show
    from payment_lines where filing_id = p_filing and direction = 'due' and date_fix_requested_at is not null and not manual_entry
     and sent_payment_date is not null and payment_date is distinct from sent_payment_date;$o$,
                  $n$  select coalesce(jsonb_agg(jsonb_build_object('dept', ut_dept(department), 'form', ut_form(tax_type), 'date', to_char(d, 'MM/DD/YYYY')) order by department, tax_type), '[]'::jsonb),
         coalesce(jsonb_agg(line_name(department, tax_type) || ' date to ' || to_char(d, 'MM/DD/YYYY') order by department, tax_type), '[]'::jsonb)
    into dts, dts_show
    from (select department, tax_type, payment_date,
                 case when date_fix_to is not null then upcoming_date(date_fix_to) else sent_payment_date end d
            from payment_lines where filing_id = p_filing and direction = 'due' and date_fix_requested_at is not null and not manual_entry) x
   where d is not null and payment_date is distinct from d;$n$);
  execute s;
end $d$;

-- a pull that shows the new date: the date fix is done
do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); begin
  if md5(s) <> '2a80a5363049214b228f1b6bcd03e980' then raise exception 'pull_apply differs'; end if;
  if position($o$  update payment_lines set date_fix_requested_at = null, date_fix_requested_by = null
   where filing_id = f.id and date_fix_requested_at is not null and payment_date is not distinct from sent_payment_date;$o$ in s) = 0 then raise exception 'pull_apply anchor'; end if;
  s := replace(s, $o$  update payment_lines set date_fix_requested_at = null, date_fix_requested_by = null
   where filing_id = f.id and date_fix_requested_at is not null and payment_date is not distinct from sent_payment_date;$o$,
                  $n$  update payment_lines set date_fix_requested_at = null, date_fix_requested_by = null, date_fix_to = null
   where filing_id = f.id and date_fix_requested_at is not null
     and case when date_fix_to is not null then payment_date >= current_date else payment_date is not distinct from sent_payment_date end;$n$);
  execute s;
end $d$;

-- wording of the setting
update check_settings set name = 'State bank to enter', description = 'The client gave a new bank for a payment entered on the site, and it''s not the federal bank. NY State, NYC and NJ: Enter in UltraTax enters it. Other states: by hand.'
 where code = 'state_bank';
