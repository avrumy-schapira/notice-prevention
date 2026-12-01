-- 0040: IT-204-LL fee on the 1065 extension + forced amount fallback.
-- The IT-204-LL can't be extended: when the federal 1065 is extended, the IT-204-LL is filed
-- at that time, so its fee belongs on the extension stage too.
alter table pull_rules add column if not exists amount_field text;

create or replace function pr_num(v text) returns numeric language plpgsql immutable as $$
declare s text := regexp_replace(coalesce(v, ''), '[$,\s]', '', 'g');
begin
  if s ~ '^-?[0-9]+(\.[0-9]+)?$' then return s::numeric; end if;
  return null;
end $$;
revoke all on function pr_num(text) from public, anon, authenticated;

update pull_rules set amount_field = 'NYLLC:25'
 where department = 'NYS' and tax_type = 'IT-204-LL fee' and stage = 'return';

insert into pull_rules (return_types, stage, department, tax_type, owner, unit, calc_depts, amount_calc, refund_calc,
  efile_suppress, required, pay_suppress, date_field, blank_date_ok, method_field, method_efw, card_field,
  superseded_field, bank_screens, sort, amount_field)
select return_types, 'extension', department, tax_type, owner, unit, calc_depts, amount_calc, refund_calc,
  efile_suppress, required, pay_suppress, date_field, blank_date_ok, method_field, method_efw, card_field,
  superseded_field, bank_screens, sort, amount_field
  from pull_rules
 where department = 'NYS' and tax_type = 'IT-204-LL fee' and stage = 'return'
   and not exists (select 1 from pull_rules where department = 'NYS' and tax_type = 'IT-204-LL fee' and stage = 'extension');

CREATE OR REPLACE FUNCTION public.pull_apply(p_job bigint)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
    -- A forced amount typed in UltraTax wins over the calc.
    amt := coalesce(pr_num(pr_in(res, r.amount_field, r.unit)), pr_calc(res, r.calc_depts, r.amount_calc), 0);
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

  update payment_lines set efw_on_requested_at = null, efw_on_requested_by = null
   where filing_id = f.id and efw_on_requested_at is not null and method = 'efw';
  -- lines no longer in UltraTax (and not answered by the client) go away
  delete from payment_lines pl where pl.filing_id = f.id and pl.response = 'waiting' and not pl.manual_entry
     and not ((pl.department || '|' || pl.tax_type || '|' || coalesce(pl.owner, '')) = any(keep));

  -- checks: replace open flags; approved ones stay approved
  delete from flags where filing_id = f.id and status = 'open';
  -- states the agent doesn't read: new ones wait for a decision; ones no longer filed are marked
  insert into filing_other_states (filing_id, state)
  select f.id, s from jsonb_array_elements_text(coalesce(res->'otherStates', '[]'::jsonb)) s
  on conflict (filing_id, state) do update set gone_at = null;
  update filing_other_states set gone_at = coalesce(gone_at, now())
   where filing_id = f.id and jsonb_typeof(res->'otherStates') = 'array'
     and not (state in (select jsonb_array_elements_text(res->'otherStates')));
  insert into flags (filing_id, check_code, message)
  select f.id, 'new_state', 'New state ' || s.state || ': enter the payment or mark nothing due.'
    from filing_other_states s where s.filing_id = f.id and s.status = 'pending' and s.gone_at is null;
  insert into flags (filing_id, check_code, message)
  select f.id, 'state_gone', s.state || ' is no longer in the states filed in UltraTax' ||
         case s.status when 'manual' then ', but a payment was entered for it.' else '.' end
    from filing_other_states s where s.filing_id = f.id and s.gone_at is not null
     and not exists (select 1 from flags x where x.filing_id = f.id and x.check_code = 'state_gone' and x.status = 'approved' and x.message like s.state || ' %');
  insert into flags (filing_id, payment_line_id, check_code, message)
  select f.id, pl.id, 'not_efw',
         line_name(pl.department, pl.tax_type) || ' ' || to_char(pl.amount, 'FM$999,999,990') || ' will not be withdrawn: ' || pl.not_efw_reason || '.'
    from payment_lines pl
   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw' and not pl.manual_entry
     and not ((pl.response = 'modified' and pl.new_method = 'efw') or (pl.response = 'confirmed' and pl.sent_method = 'efw'))
     and not (pl.response = 'modified' and pl.new_method in ('credit_card', 'check'))
     and not exists (select 1 from flags x where x.filing_id = f.id and x.payment_line_id = pl.id and x.check_code = 'not_efw' and x.status = 'approved');
  -- final pull: what will be filed must match what the client agreed to
  if f.email_sent_at is not null then
    -- (2) electronic withdrawal still on for every payment the client agreed to pay by direct debit
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'final_efw',
           line_name(pl.department, pl.tax_type) || ': the client agreed to direct debit, but electronic withdrawal is no longer set in UltraTax' ||
           coalesce(' (' || pl.not_efw_reason || ')', '') || '.'
      from payment_lines pl
     where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw'
       and ((pl.response = 'modified' and pl.new_method = 'efw') or (pl.response = 'confirmed' and pl.sent_method = 'efw'))
       and not exists (select 1 from flags x where x.filing_id = f.id and x.payment_line_id = pl.id and x.check_code = 'final_efw' and x.status = 'approved');
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'final_still_efw',
           line_name(pl.department, pl.tax_type) || ': the client will pay by ' || case pl.new_method when 'credit_card' then 'credit card' else 'check' end ||
           ', but electronic withdrawal is still on in UltraTax.'
      from payment_lines pl
     where pl.filing_id = f.id and pl.direction = 'due' and pl.method = 'efw' and pl.response = 'modified' and pl.new_method in ('credit_card', 'check');
    -- (3) amount and payment date unchanged from the email the client answered
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'final_amount',
           line_name(pl.department, pl.tax_type) || ': amount is ' || to_char(pl.amount, 'FM$999,999,990.00') ||
           ', the client agreed to ' || to_char(pl.sent_amount, 'FM$999,999,990.00') || '.'
      from payment_lines pl
     where pl.filing_id = f.id and pl.response <> 'waiting' and pl.sent_amount is not null and pl.amount is distinct from pl.sent_amount and not (pl.response = 'modified' and pl.new_method in ('credit_card', 'check'));
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'final_date',
           line_name(pl.department, pl.tax_type) || ': payment date is ' || coalesce(to_char(pl.payment_date, 'MM/DD/YY'), 'blank') ||
           ', the client agreed to ' || coalesce(to_char(pl.sent_payment_date, 'MM/DD/YY'), 'blank') || '.'
      from payment_lines pl
     where pl.filing_id = f.id and pl.direction = 'due' and pl.response <> 'waiting' and pl.sent_amount is not null
       and pl.payment_date is distinct from pl.sent_payment_date and pl.payment_date is not null and not pl.date_from_due and not (pl.response = 'modified' and pl.new_method in ('credit_card', 'check'));
    -- payments the client never saw, or answered payments that are no longer in UltraTax
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'final_new', line_name(pl.department, pl.tax_type) || ' ' || to_char(pl.amount, 'FM$999,999,990') || ' was added after the email was sent.'
      from payment_lines pl
     where pl.filing_id = f.id and f.email_sent_at is not null and pl.sent_amount is null;
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'final_gone', line_name(pl.department, pl.tax_type) || ': the client answered this payment, but it is no longer in UltraTax.'
      from payment_lines pl
     where pl.filing_id = f.id and pl.response <> 'waiting' and not pl.manual_entry
       and not ((pl.department || '|' || pl.tax_type || '|' || coalesce(pl.owner, '')) = any(keep));
    -- payment date in the past
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'date_past', line_name(pl.department, pl.tax_type) || ': payment date ' || to_char(pl.payment_date, 'MM/DD/YY') || ' is before today.'
      from payment_lines pl where pl.filing_id = f.id and pl.direction = 'due' and pl.payment_date < current_date
       and pl.method = 'efw' and not pl.date_from_due and not (pl.response = 'modified' and pl.new_method in ('credit_card', 'check')); -- 0026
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

  -- bank the client wants vs the bank in UltraTax (any pull)
  perform sync_bank_state(f.id);

  -- move the filing to the right step (only before the email goes out)
  if f.status in ('not_started', 'pulled_flags_open', 'ready_to_email') then
    update filings set status = case when exists (select 1 from flags where filing_id = f.id and status = 'open') then 'pulled_flags_open' else 'ready_to_email' end::filing_status
     where id = f.id;
  end if;
  return n;
end $function$;
