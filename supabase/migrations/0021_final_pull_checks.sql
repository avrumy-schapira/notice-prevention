-- 0021: final pull checks everything that will be filed against what the client agreed to
-- full bank the client saw in the email (to compare at the final pull)
alter table payment_lines add column if not exists sent_routing_enc text;
alter table payment_lines add column if not exists sent_account_enc text;
alter table payment_lines add column if not exists sent_bank_type text;

-- when the review email goes out (sent_* set, answer reset to waiting) keep the full bank that was in it
create or replace function payment_lines_sent_snapshot() returns trigger language plpgsql as $$
begin
  if new.sent_amount is not null and new.response = 'waiting' and new.responded_at is null
     and (old.response is distinct from 'waiting' or new.sent_routing_enc is null
          or old.sent_amount is distinct from new.sent_amount or old.sent_method is distinct from new.sent_method
          or old.sent_bank_last4 is distinct from new.sent_bank_last4 or old.sent_payment_date is distinct from new.sent_payment_date) then
    new.sent_routing_enc := new.bank_routing_enc;
    new.sent_account_enc := new.bank_account_enc;
    new.sent_bank_type := new.bank_type;
  end if;
  return new;
end $$;
drop trigger if exists payment_lines_sent_snapshot on payment_lines;
create trigger payment_lines_sent_snapshot before update on payment_lines for each row execute function payment_lines_sent_snapshot();
-- lines already emailed: best we have is the bank on file now
update payment_lines set sent_routing_enc = bank_routing_enc, sent_account_enc = bank_account_enc, sent_bank_type = bank_type
 where sent_amount is not null and sent_routing_enc is null;

create or replace function pull_apply(p_job bigint) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare
  j agent_jobs; f filings; r pull_rules; res jsonb; amt numeric; refund numeric; reasons text[];
  dt date; mcode text; card boolean; sup boolean; is_efw boolean; b filing_banks; n int := 0; keep text[] := '{}'; ref text; fld text;
  diag record; last_bank text; lbl text; from_due boolean; orig_due date;
begin
  select * into j from agent_jobs where id = p_job;
  select * into f from filings where id = j.filing_id;
  res := j.result;
  if j.status <> 'done' or res is null then return 0; end if;

  orig_due := filing_original_due_date(f.id);
  for r in select * from pull_rules where j.return_type = any(return_types) and stage = j.stage order by sort loop
    amt := coalesce(pr_calc(res, r.calc_depts, r.amount_calc), 0);
    refund := case when r.refund_calc is not null then pr_calc(res, r.calc_depts, r.refund_calc) end;
    if amt <= 0 and coalesce(refund, 0) >= 0 then continue; end if;

    reasons := '{}';
    foreach ref in array r.efile_suppress loop
      if pr_in(res, ref, r.unit) = 'X' then reasons := reasons || 'e-file is suppressed'::text; end if;
    end loop;
    foreach ref in array r.required loop
      if pr_in(res, ref, r.unit) is null then reasons := array_append(reasons, 'electronic payment not set (' || ref || ')'); end if;
    end loop;
    sup := false;
    foreach ref in array r.pay_suppress loop
      if pr_in(res, ref, r.unit) = 'X' then sup := true; reasons := reasons || 'payment is suppressed'::text; end if;
    end loop;
    dt := pr_date(pr_in(res, r.date_field, r.unit));
    -- a blank date on a field labeled "if other than (original) due date" means UltraTax debits on the original due date
    lbl := pr_label(res, r.date_field, r.unit);
    from_due := dt is null and coalesce(lbl, '') ~* '(other than|not the) (original )?due date';
    if from_due then dt := orig_due; end if;
    if dt is null and not r.blank_date_ok and amt > 0 then reasons := reasons || 'no withdrawal date'::text; end if;
    mcode := case when r.method_field is not null then coalesce(pr_in(res, r.method_field, r.unit), '') end;
    if r.method_field is not null and not (mcode = any(r.method_efw)) then reasons := array_append(reasons, 'payment method code ' || mcode); end if;
    card := r.card_field is not null and pr_in(res, r.card_field, r.unit) = 'X';
    if card then reasons := reasons || 'marked credit card'::text; end if;
    if r.superseded_field is not null and pr_in(res, r.superseded_field, r.unit) = 'X' then reasons := reasons || 'marked superseded'::text; end if;
    is_efw := cardinality(reasons) = 0;

    -- bank: first screen in the list that has one
    b := null;
    for ref in select unnest(r.bank_screens) loop
      select * into b from filing_banks where filing_id = f.id and screen = ref and coalesce(unit, 1) = r.unit and account_enc is not null limit 1;
      exit when found;
    end loop;

    insert into payment_lines (filing_id, rule_id, department, tax_type, owner, direction, amount, efile_on, efile_suppressed, efw_enabled,
                               method_code, method, credit_card_marked, payment_suppressed, payment_date,
                               bank_routing_enc, bank_account_enc, bank_type, bank_last4, bank_source, not_efw_reason, pulled_at, date_from_due)
    values (f.id, r.id, r.department, r.tax_type, r.owner,
            case when amt > 0 then 'due' else 'refund' end, case when amt > 0 then amt else abs(refund) end,
            not ('e-file is suppressed' = any(reasons)), 'e-file is suppressed' = any(reasons), is_efw,
            mcode, case when amt <= 0 then null when card then 'credit_card' when is_efw then 'efw' else 'voucher' end,
            card, sup, dt,
            b.routing_enc, b.account_enc, b.account_type, b.last4, b.screen,
            case when is_efw or amt <= 0 then null else array_to_string(reasons, ', ') end, now(), from_due and amt > 0)
    on conflict (filing_id, department, tax_type, coalesce(owner, '')) do update set
      rule_id = excluded.rule_id, direction = excluded.direction, amount = excluded.amount, efile_on = excluded.efile_on,
      efile_suppressed = excluded.efile_suppressed, efw_enabled = excluded.efw_enabled, method_code = excluded.method_code,
      method = excluded.method, credit_card_marked = excluded.credit_card_marked, payment_suppressed = excluded.payment_suppressed,
      payment_date = excluded.payment_date, bank_routing_enc = excluded.bank_routing_enc, bank_account_enc = excluded.bank_account_enc,
      bank_type = excluded.bank_type, bank_last4 = excluded.bank_last4, bank_source = excluded.bank_source,
      not_efw_reason = excluded.not_efw_reason, pulled_at = excluded.pulled_at, date_from_due = excluded.date_from_due;
    keep := keep || (r.department || '|' || r.tax_type || '|' || coalesce(r.owner, ''));
    n := n + 1;
  end loop;

  -- lines no longer in UltraTax (and not answered by the client) go away
  delete from payment_lines pl where pl.filing_id = f.id and pl.response = 'waiting'
     and not ((pl.department || '|' || pl.tax_type || '|' || coalesce(pl.owner, '')) = any(keep));

  -- checks: replace open flags; approved ones stay approved
  delete from flags where filing_id = f.id and status = 'open';
  insert into flags (filing_id, payment_line_id, check_code, message)
  select f.id, pl.id, 'not_efw',
         line_name(pl.department, pl.tax_type) || ' ' || to_char(pl.amount, 'FM$999,999,990') || ' will not be withdrawn: ' || pl.not_efw_reason || '.'
    from payment_lines pl
   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw'
     and not exists (select 1 from flags x where x.filing_id = f.id and x.payment_line_id = pl.id and x.check_code = 'not_efw' and x.status = 'approved');
  -- final pull: what will be filed must match what the client agreed to
  if j.kind = 'final_pull' then
    -- (1) bank in UltraTax = the bank the client confirmed or gave (last 4 only)
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, x.id, 'final_bank',
           line_name(x.department, x.tax_type) || ': bank in UltraTax is ' ||
           coalesce(x.cur_type || ' ' || '••••' || right(x.cur_ac, 4), 'missing') ||
           ', but the client agreed to ' || coalesce(x.ag_type, 'checking') || ' ••••' || right(x.ag_ac, 4) || '.'
      from (select pl.id, pl.department, pl.tax_type,
                   bank_dec(pl.bank_routing_enc) cur_rt, bank_dec(pl.bank_account_enc) cur_ac, pl.bank_type cur_type,
                   case when pl.response = 'modified' then bank_dec(pl.new_routing_enc) else bank_dec(pl.sent_routing_enc) end ag_rt,
                   case when pl.response = 'modified' then bank_dec(pl.new_account_enc) else bank_dec(pl.sent_account_enc) end ag_ac,
                   case when pl.response = 'modified' then pl.new_account_type else pl.sent_bank_type end ag_type
              from payment_lines pl
             where pl.filing_id = f.id
               and ((pl.response = 'modified' and pl.new_method = 'efw')
                    or (pl.response = 'confirmed' and (pl.sent_method = 'efw' or (pl.direction = 'refund' and pl.sent_bank_last4 is not null))))) x
     where x.ag_ac is not null
       and (x.cur_ac is distinct from x.ag_ac or x.cur_rt is distinct from x.ag_rt
            or coalesce(x.cur_type, 'checking') is distinct from coalesce(x.ag_type, 'checking'));
    -- (2) electronic withdrawal still on for every payment the client agreed to pay by direct debit
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'final_efw',
           line_name(pl.department, pl.tax_type) || ': the client agreed to direct debit, but electronic withdrawal is no longer set in UltraTax' ||
           coalesce(' (' || pl.not_efw_reason || ')', '') || '.'
      from payment_lines pl
     where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw'
       and ((pl.response = 'modified' and pl.new_method = 'efw') or (pl.response = 'confirmed' and pl.sent_method = 'efw'));
    -- (3) amount and payment date unchanged from the email the client answered
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'final_amount',
           line_name(pl.department, pl.tax_type) || ': amount is ' || to_char(pl.amount, 'FM$999,999,990.00') ||
           ', the client agreed to ' || to_char(pl.sent_amount, 'FM$999,999,990.00') || '.'
      from payment_lines pl
     where pl.filing_id = f.id and pl.response <> 'waiting' and pl.sent_amount is not null and pl.amount is distinct from pl.sent_amount;
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'final_date',
           line_name(pl.department, pl.tax_type) || ': payment date is ' || coalesce(to_char(pl.payment_date, 'MM/DD/YY'), 'blank') ||
           ', the client agreed to ' || coalesce(to_char(pl.sent_payment_date, 'MM/DD/YY'), 'blank') || '.'
      from payment_lines pl
     where pl.filing_id = f.id and pl.direction = 'due' and pl.response <> 'waiting' and pl.sent_amount is not null
       and pl.payment_date is distinct from pl.sent_payment_date;
    -- payments the client never saw, or answered payments that are no longer in UltraTax
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'final_new', line_name(pl.department, pl.tax_type) || ' ' || to_char(pl.amount, 'FM$999,999,990') || ' was not in the email the client answered.'
      from payment_lines pl
     where pl.filing_id = f.id and f.email_sent_at is not null and pl.sent_amount is null;
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'final_gone', line_name(pl.department, pl.tax_type) || ': the client answered this payment, but it is no longer in UltraTax.'
      from payment_lines pl
     where pl.filing_id = f.id and pl.response <> 'waiting'
       and not ((pl.department || '|' || pl.tax_type || '|' || coalesce(pl.owner, '')) = any(keep));
    -- payment date in the past
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'date_past', line_name(pl.department, pl.tax_type) || ': payment date ' || to_char(pl.payment_date, 'MM/DD/YY') || ' is before today.'
      from payment_lines pl where pl.filing_id = f.id and pl.direction = 'due' and pl.payment_date < current_date;
  end if;
  -- bank differs from the last one used
  select last4 into last_bank from bank_accounts where entity_id = f.entity_id and last_used_at is not null order by last_used_at desc limit 1;
  if last_bank is not null then
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'bank_changed', line_name(pl.department, pl.tax_type) || ': UltraTax bank ••••' || pl.bank_last4 || ' differs from the last used bank ••••' || last_bank || '.'
      from payment_lines pl where pl.filing_id = f.id and pl.direction = 'due' and pl.method = 'efw' and pl.bank_last4 is distinct from last_bank
       and not exists (select 1 from flags x where x.filing_id = f.id and x.payment_line_id = pl.id and x.check_code = 'bank_changed' and x.status = 'approved');
  end if;
  -- UltraTax diagnostics that block e-file or EFW
  insert into flags (filing_id, check_code, message)
  select distinct f.id, 'diagnostic', 'UltraTax (' || dk.key || '): ' || (m->>'message')
    from jsonb_each(coalesce(res->'diagnostics', '{}'::jsonb)) dk, jsonb_array_elements(dk.value) m
   where ((m->>'message') ilike '%will not be filed electronically%' or (m->>'message') ilike '%does not qualify for electronic%'
          or (m->>'message') ilike '%payment date%in the past%')
     and case when j.stage = 'extension' then (m->>'message') ilike '%exten%' else (m->>'message') not ilike '%exten%' end;

  -- move the filing to the right step (only before the email goes out)
  if f.status in ('not_started', 'pulled_flags_open', 'ready_to_email') then
    update filings set status = case when exists (select 1 from flags where filing_id = f.id and status = 'open') then 'pulled_flags_open' else 'ready_to_email' end::filing_status
     where id = f.id;
  end if;
  return n;
end $$;
revoke all on function pull_apply(bigint) from public, anon, authenticated;
