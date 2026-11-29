-- 0017: blank withdrawal date on a field labeled "if other than (original) due date" = UltraTax debits on the original due date
alter table payment_lines add column if not exists date_from_due boolean not null default false;

-- label of an input (by screen name + field + unit)
create or replace function pr_label(p_res jsonb, p_ref text, p_unit int default 1) returns text
language sql immutable as $$
  select i->>'label'
    from jsonb_each(coalesce(p_res->'departments', '{}'::jsonb)) d, jsonb_array_elements(coalesce(d.value->'inputs', '[]'::jsonb)) i
   where i->>'screen' = split_part(p_ref, ':', 1) and i->>'field' = split_part(p_ref, ':', 2)
     and coalesce((i->>'unit')::int, 1) = coalesce(p_unit, 1)
   limit 1
$$;
revoke all on function pr_label(jsonb, text, int) from public, anon, authenticated;

-- original (not extended) due date of the return / extension
create or replace function filing_original_due_date(p_filing uuid) returns date
language plpgsql stable security definer set search_path = public as $$
declare f filings; rt text;
begin
  select * into f from filings where id = p_filing;
  select return_type into rt from entities where id = f.entity_id;
  return next_business_day(((f.tax_year + 1) || '-' || case when rt in ('1065', '1120-S') then '03-15' else '04-15' end)::date);
end $$;
grant execute on function filing_original_due_date(uuid) to authenticated, service_role;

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
         pl.department || ' ' || pl.tax_type || ' ' || to_char(pl.amount, 'FM$999,999,990') || ' will not be withdrawn: ' || pl.not_efw_reason || '.'
    from payment_lines pl
   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw'
     and not exists (select 1 from flags x where x.filing_id = f.id and x.payment_line_id = pl.id and x.check_code = 'not_efw' and x.status = 'approved');
  -- payment date in the past (final pull only)
  if j.kind = 'final_pull' then
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'date_past', pl.department || ' ' || pl.tax_type || ': payment date ' || to_char(pl.payment_date, 'MM/DD/YY') || ' is before today.'
      from payment_lines pl where pl.filing_id = f.id and pl.direction = 'due' and pl.payment_date < current_date;
  end if;
  -- blank date in UltraTax = debit on the original due date, which has already passed
  insert into flags (filing_id, payment_line_id, check_code, message)
  select f.id, pl.id, 'due_date_past',
         pl.department || ' ' || pl.tax_type || ': no withdrawal date in UltraTax, so it debits on the due date ' || to_char(pl.payment_date, 'MM/DD/YY') || ', which has passed.'
    from payment_lines pl
   where pl.filing_id = f.id and pl.direction = 'due' and pl.method = 'efw' and pl.date_from_due and pl.payment_date < current_date
     and not exists (select 1 from flags x where x.filing_id = f.id and x.payment_line_id = pl.id and x.check_code = 'due_date_past' and x.status = 'approved');
  -- bank differs from the last one used
  select last4 into last_bank from bank_accounts where entity_id = f.entity_id and last_used_at is not null order by last_used_at desc limit 1;
  if last_bank is not null then
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'bank_changed', pl.department || ' ' || pl.tax_type || ': UltraTax bank ••••' || pl.bank_last4 || ' differs from the last used bank ••••' || last_bank || '.'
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

-- re-apply the latest pull of each filing that isn't filed yet
select pull_apply(a.id) from agent_jobs a join filings f on f.id = a.filing_id
 where a.status = 'done' and a.kind in ('pull', 'final_pull') and f.status <> 'filed'
   and a.id = (select max(id) from agent_jobs x where x.filing_id = a.filing_id and x.status = 'done' and x.kind in ('pull', 'final_pull'));
