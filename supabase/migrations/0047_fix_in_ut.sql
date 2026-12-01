-- 0047: "Fix in UT" — only what the admin marked is sent to the agent at the next Enter in UltraTax.
--  * suppressed / not-withdrawn payment: clear_suppress (the suppress boxes marked X in the last pull) + efw_on
--  * payment date differs: payment_dates (the date the client agreed to)
-- The flag shows "Will be fixed in UltraTax"; it clears only when a later pull shows it fixed.

alter table payment_lines add column if not exists date_fix_requested_at timestamptz;
alter table payment_lines add column if not exists date_fix_requested_by uuid references profiles(id);

-- suppress boxes (efile_suppress + pay_suppress of the line's rule) that the last pull shows marked
create or replace function line_suppress_marked(p_line uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  with pl as (select * from payment_lines where id = p_line),
       r as (select pr.* from pull_rules pr, pl where pr.id = pl.rule_id),
       j as (select aj.result from agent_jobs aj, pl, filings f
              where f.id = pl.filing_id and aj.filing_id = f.id and aj.status = 'done' and aj.kind in ('pull', 'final_pull') and aj.result is not null
              order by aj.id desc limit 1),
       refs as (select distinct unnest(r.efile_suppress || r.pay_suppress) ref, r.unit from r)
  select coalesce(jsonb_agg(distinct jsonb_build_object('dept', d.key, 'screen', split_part(refs.ref, ':', 1), 'field', split_part(refs.ref, ':', 2)::int)), '[]'::jsonb)
    from refs, j, jsonb_each(coalesce(j.result->'departments', '{}'::jsonb)) d, jsonb_array_elements(coalesce(d.value->'inputs', '[]'::jsonb)) i
   where i->>'screen' = split_part(refs.ref, ':', 1) and i->>'field' = split_part(refs.ref, ':', 2)
     and coalesce((i->>'unit')::int, 1) = coalesce(refs.unit, 1) and i->>'value' = 'X'
$$;
revoke all on function line_suppress_marked(uuid) from public, anon, authenticated;

-- Fix in UT on a suppressed / not-withdrawn payment: e-file suppressed is fine now (the agent clears the box)
do $d$ declare s text := pg_get_functiondef('request_efw_on(uuid,boolean)'::regprocedure); begin
  if md5(s) <> '1318a11e6a4ef2b9ebe1ce50de8f1e67' then raise exception 'request_efw_on differs'; end if;
  s := replace(s, $o$  if pl.efile_suppressed then raise exception 'E-file is suppressed for this return. The agent can’t turn e-file on yet: fix it in UltraTax by hand.'; end if;
$o$, '');
  execute s;
end $d$;

-- Fix in UT on "payment date differs": set the date the client agreed to
create or replace function request_date_fix(p_flag uuid, p_on boolean default true) returns void
language plpgsql security definer set search_path = public as $$
declare fl flags; pl payment_lines;
begin
  if coalesce(my_role()::text, '') <> 'admin' then raise exception 'Only the admin can do this.'; end if;
  select * into fl from flags where id = p_flag;
  if not found or fl.check_code <> 'final_date' then raise exception 'This check can’t be fixed in UltraTax.'; end if;
  select * into pl from payment_lines where id = fl.payment_line_id;
  if p_on and (pl.sent_payment_date is null or pl.sent_payment_date < current_date) then
    raise exception 'The date the client agreed to has passed. Send an update instead.';
  end if;
  update payment_lines set date_fix_requested_at = case when p_on then now() end, date_fix_requested_by = case when p_on then auth.uid() end where id = pl.id;
  insert into activity_log (filing_id, actor, action, details)
  values (fl.filing_id, auth.uid(), case when p_on then 'turn_on_requested' else 'turn_on_cancelled' end,
          jsonb_build_object('payment', line_name(pl.department, pl.tax_type) || ' date back to ' || to_char(pl.sent_payment_date, 'MM/DD/YY')));
end $$;
revoke all on function request_date_fix(uuid, boolean) from public, anon;
grant execute on function request_date_fix(uuid, boolean) to authenticated;

-- a date the admin marked to be fixed in UltraTax doesn't need an update to the client
create or replace function line_changed(pl payment_lines) returns boolean language sql stable as $$
  select pl.sent_amount is null
      or pl.amount is distinct from pl.sent_amount
      or (pl.direction = 'due' and pl.method = 'efw' and pl.payment_date is distinct from pl.sent_payment_date and pl.date_fix_requested_at is null)
      or (pl.efw_on_requested_at is not null and pl.sent_method is distinct from 'efw')
$$;

-- Enter in UltraTax: send clear_suppress + payment_dates for the marked items only
do $d$ declare s text := pg_get_functiondef('request_enter_ultratax(uuid,text[],boolean)'::regprocedure); begin
  if md5(s) <> 'd640cc61024322d77d75a3f962720811' then raise exception 'request_enter_ultratax differs'; end if;
  s := replace(s, 'efwon jsonb; efwon_show jsonb;', 'efwon jsonb; efwon_show jsonb; clr jsonb; dts jsonb; dts_show jsonb;');
  if position($o$  if not p_create then return jsonb_build_object('banks', plan->'masked', 'no_efw', noefw_show, 'efw_on', efwon_show); end if;$o$ in s) = 0 then raise exception 'anchor 1'; end if;
  s := replace(s, $o$  if not p_create then return jsonb_build_object('banks', plan->'masked', 'no_efw', noefw_show, 'efw_on', efwon_show); end if;$o$,
$n$  -- Fix in UT on a suppressed payment: uncheck the suppress boxes the last pull shows marked
  select coalesce(jsonb_agg(distinct x), '[]'::jsonb) into clr
    from payment_lines pl, jsonb_array_elements(line_suppress_marked(pl.id)) x
   where pl.filing_id = p_filing and pl.direction = 'due' and pl.efw_on_requested_at is not null and pl.method is distinct from 'efw' and not pl.manual_entry
     and not (pl.response = 'modified' and pl.new_method in ('credit_card', 'check'));
  -- Fix in UT on "payment date differs": the date the client agreed to
  select coalesce(jsonb_agg(jsonb_build_object('dept', ut_dept(department), 'form', ut_form(tax_type), 'date', to_char(sent_payment_date, 'MM/DD/YYYY')) order by department, tax_type), '[]'::jsonb),
         coalesce(jsonb_agg(line_name(department, tax_type) || ' date to ' || to_char(sent_payment_date, 'MM/DD/YYYY') order by department, tax_type), '[]'::jsonb)
    into dts, dts_show
    from payment_lines where filing_id = p_filing and direction = 'due' and date_fix_requested_at is not null and not manual_entry
     and sent_payment_date is not null and payment_date is distinct from sent_payment_date;
  if not p_create then return jsonb_build_object('banks', plan->'masked', 'no_efw', noefw_show, 'efw_on', efwon_show, 'dates', dts_show); end if;$n$);
  if position($o$         || case when efwon = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('efw_on', efwon) end;$o$ in s) = 0 then raise exception 'anchor 2'; end if;
  s := replace(s, $o$         || case when efwon = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('efw_on', efwon) end;$o$,
$n$         || case when efwon = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('efw_on', efwon) end
         || case when clr = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('clear_suppress', clr) end
         || case when dts = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('payment_dates', dts) end;$n$);
  execute s;
end $d$;

-- a pull that shows the date back to what the client agreed to: the date fix is done
do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); begin
  if md5(s) <> '9d0c0728effb22961c47863768411750' then raise exception 'pull_apply differs'; end if;
  if position($o$   where filing_id = f.id and efw_on_requested_at is not null and method = 'efw';
$o$ in s) = 0 then raise exception 'pull_apply anchor'; end if;
  s := replace(s, $o$   where filing_id = f.id and efw_on_requested_at is not null and method = 'efw';
$o$, $n$   where filing_id = f.id and efw_on_requested_at is not null and method = 'efw';
  update payment_lines set date_fix_requested_at = null, date_fix_requested_by = null
   where filing_id = f.id and date_fix_requested_at is not null and payment_date is not distinct from sent_payment_date;
$n$);
  execute s;
end $d$;
