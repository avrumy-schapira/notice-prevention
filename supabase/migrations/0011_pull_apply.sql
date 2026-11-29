-- 0011: map each pull into payment lines + checks; stronger masking

---------------------------------------------------------------- masking
create or replace function pull_is_bank_label(l text) returns boolean language sql immutable as $$
  select coalesce(l, '') ilike 'routing transit number%' or coalesce(l, '') ilike '%account number%'
$$;
create or replace function pull_is_id_label(screen text, l text) returns boolean language sql immutable as $$
  select coalesce(screen, '') ilike '%IDAuth%' and (coalesce(l, '') ilike '%identification number%' or coalesce(l, '') ilike '%document number%')
$$;

-- returns {"masked": <result with bank and ID numbers cut to last 4>, "banks": {key: {dept, screen, screenNo, unit, routing, account, type}}}
create or replace function pull_mask(p_result jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare masked jsonb := p_result; bank jsonb := '{}'::jsonb; d record; i record; arr jsonb; k text; lbl text;
begin
  if jsonb_typeof(p_result->'departments') <> 'object' then return jsonb_build_object('masked', p_result, 'banks', bank); end if;
  for d in select key, value from jsonb_each(p_result->'departments') loop
    arr := '[]'::jsonb;
    for i in select value as v, ord from jsonb_array_elements(coalesce(d.value->'inputs', '[]'::jsonb)) with ordinality t(value, ord) order by ord loop
      lbl := i.v->>'label';
      k := d.key || '|' || coalesce(i.v->>'screen', '') || '|' || coalesce(i.v->>'unit', '');
      if pull_is_bank_label(lbl) and coalesce(i.v->>'value', '') <> '' then
        if (i.v->>'value') !~ '^•' then
          bank := jsonb_set(bank, array[k], coalesce(bank->k, jsonb_build_object('dept', d.key, 'screen', i.v->>'screen', 'screenNo', i.v->'screenNo', 'unit', i.v->'unit'))
                  || jsonb_build_object(case when lbl ilike 'routing%' then 'routing' else 'account' end, i.v->>'value'));
        end if;
        arr := arr || jsonb_set(i.v, '{value}', to_jsonb('••••' || right(i.v->>'value', 4)));
      elsif pull_is_id_label(i.v->>'screen', lbl) and coalesce(i.v->>'value', '') <> '' then
        arr := arr || jsonb_set(i.v, '{value}', to_jsonb('••••' || right(i.v->>'value', 4)));
      else
        if lbl ilike 'type of account%' and coalesce(i.v->>'value', '') <> '' then
          bank := jsonb_set(bank, array[k], coalesce(bank->k, jsonb_build_object('dept', d.key, 'screen', i.v->>'screen', 'screenNo', i.v->'screenNo', 'unit', i.v->'unit'))
                  || jsonb_build_object('type', i.v->>'value'));
        end if;
        arr := arr || i.v;
      end if;
    end loop;
    masked := jsonb_set(masked, array['departments', d.key, 'inputs'], arr);
  end loop;
  return jsonb_build_object('masked', masked, 'banks', bank);
end $$;

---------------------------------------------------------------- reading the pull
-- input value by screen NAME + field (+ unit)
create or replace function pr_in(p_res jsonb, p_ref text, p_unit int default 1) returns text
language sql immutable as $$
  select nullif(i->>'value', '')
    from jsonb_each(coalesce(p_res->'departments', '{}'::jsonb)) d, jsonb_array_elements(coalesce(d.value->'inputs', '[]'::jsonb)) i
   where i->>'screen' = split_part(p_ref, ':', 1) and i->>'field' = split_part(p_ref, ':', 2)
     and coalesce((i->>'unit')::int, 1) = coalesce(p_unit, 1)
   limit 1
$$;
-- calculated amount by name, first department in the list that has it
create or replace function pr_calc(p_res jsonb, p_depts text[], p_name text) returns numeric
language sql immutable as $$
  select (c->>'value')::numeric
    from unnest(p_depts) with ordinality u(dept, ord), jsonb_array_elements(coalesce(p_res->'departments'->u.dept->'calcs', '[]'::jsonb)) c
   where c->>'name' = p_name and c->>'value' ~ '^-?[0-9.]+$'
   order by u.ord limit 1
$$;
create or replace function pr_date(v text) returns date language plpgsql immutable as $$
begin
  if v ~ '^\d{2}/\d{2}/\d{2}$' then return to_date(v, 'MM/DD/YY'); end if;
  if v ~ '^\d{2}/\d{2}/\d{4}$' then return to_date(v, 'MM/DD/YYYY'); end if;
  return null;
exception when others then return null;
end $$;

---------------------------------------------------------------- rules (from Agent Map\Check Rules.csv)
create table if not exists pull_rules (
  id              serial primary key,
  return_types    text[] not null,
  stage           text not null check (stage in ('extension', 'return')),
  department      text not null,           -- IRS / NYS / NYC / NJ (site labels)
  tax_type        text not null,
  owner           text,                    -- T / S for 1040 NYC UBT
  unit            int not null default 1,
  calc_depts      text[] not null,
  amount_calc     text not null,
  refund_calc     text,                    -- negative value = refund
  efile_suppress  text[] not null default '{}',   -- any = X -> e-file suppressed
  required        text[] not null default '{}',   -- all must be filled for EFW
  pay_suppress    text[] not null default '{}',   -- any = X -> payment suppressed / not EFW
  date_field      text,
  blank_date_ok   boolean not null default false, -- blank date still withdraws (on acceptance / due date)
  method_field    text,
  method_efw      text[],                  -- values that mean EFW ('' = blank allowed)
  card_field      text,
  superseded_field text,
  bank_screens    text[] not null default '{}',   -- first one with a bank wins
  sort            int not null default 0
);
alter table pull_rules enable row level security;
drop policy if exists read_all on pull_rules;
create policy read_all on pull_rules for select using (is_firm_user());
grant select on pull_rules to authenticated;
grant all on pull_rules to service_role;

delete from pull_rules;
insert into pull_rules (return_types, stage, department, tax_type, owner, unit, calc_depts, amount_calc, refund_calc, efile_suppress, required, pay_suppress, date_field, blank_date_ok, method_field, method_efw, card_field, superseded_field, bank_screens, sort) values
-- 1040 return
('{1040}', 'return', 'IRS', 'Form 1040', null, 1, '{US}', 'ELFTaxDue', 'NetAmtDueOrRefnd', '{}', '{ELF:1}', '{ELF:14}', 'ELF:12', false, 'Bank:40', '{"",1}', null, null, '{Bank}', 1),
('{1040}', 'return', 'NYS', 'IT-201/203', null, 1, '{NY}', 'NYTLDue', 'EducOptRefDue', '{NYELF:7}', '{NYBank:3}', '{}', 'NYBank:4', true, null, null, null, null, '{NYBank,Bank}', 2),
('{1040}', 'return', 'NYC', 'NYC-202 UBT', 'T', 1, '{NYC,NY}', 'QVNYCTotDueTp', null, '{NYUBTElf:6}', '{NYUBTElf:5,NYUBTElf:7}', '{}', 'NYUBTElf:8', true, null, null, null, null, '{NYUBTBnk,Bank}', 3),
('{1040}', 'return', 'NYC', 'NYC-202 UBT', 'S', 2, '{NYC,NY}', 'QVNYCTotDueSp', null, '{NYUBTElf:6}', '{NYUBTElf:5,NYUBTElf:7}', '{}', 'NYUBTElf:8', true, null, null, null, null, '{NYUBTBnk,Bank}', 4),
('{1040}', 'return', 'NJ', 'NJ-1040', null, 1, '{NJ}', '*BalDueInclCont', null, '{NJELF:1}', '{NJBank:3}', '{}', 'NJBank:4', true, null, null, null, null, '{NJBank,Bank}', 5),
-- 1040 extension
('{1040}', 'extension', 'IRS', 'Form 4868', null, 1, '{US}', '*ExtPymt', null, '{}', '{ELF:43,ELF:45}', '{}', 'ELF:45', false, 'Ext:15', '{"",1}', null, null, '{Bank}', 1),
('{1040}', 'extension', 'NYS', 'IT-370', null, 1, '{NY}', 'NYExtAmt', null, '{NYELF:7}', '{NYBank:34}', '{}', 'NYBank:35', true, null, null, null, null, '{NYBank,Bank}', 2),
('{1040}', 'extension', 'NYC', 'NYC UBT extension', 'T', 1, '{NYC,NY}', 'TpNYCExtAmt', null, '{NYUBTElf:17}', '{NYUBTElf:18}', '{}', 'NYUBTElf:19', true, null, null, null, null, '{NYUBTBnk,Bank}', 3),
('{1040}', 'extension', 'NYC', 'NYC UBT extension', 'S', 2, '{NYC,NY}', 'SpNYCExtAmt', null, '{NYUBTElf:17}', '{NYUBTElf:18}', '{}', 'NYUBTElf:19', true, null, null, null, null, '{NYUBTBnk,Bank}', 4),
('{1040}', 'extension', 'NJ', 'NJ-630', null, 1, '{NJ}', 'ExtPmt', null, '{NJELF:1}', '{NJBank:20}', '{}', 'NJBank:21', true, null, null, null, null, '{NJBank,Bank}', 5),
-- 1065 return
('{1065}', 'return', 'NYS', 'IT-204-LL fee', null, 1, '{NY}', 'NYLLPayAmt', null, '{NYLLC:17,NYLLC:18}', '{}', '{}', 'NYLLC:24', false, null, null, null, null, '{NYBank,Bank}', 1),
('{1065}', 'return', 'NYC', 'NYC-204 UBT', null, 1, '{NYC,NY}', '*NYCNetDue', null, '{NYCELF:4}', '{}', '{}', 'NYCELF:7', false, null, null, null, null, '{NYBank,Bank}', 2),
('{1065}', 'return', 'NJ', 'NJ-1065 filing fee', null, 1, '{NJ}', 'NJBalanceDue', null, '{NJELF:1}', '{}', '{}', 'NJELF:2', false, null, null, null, null, '{NJBank,Bank}', 3),
('{1065}', 'return', 'NJ', 'NJ-CBT-1065 nonresident tax', null, 1, '{NJ}', 'NJCBTBalance', null, '{NJELF:4}', '{}', '{}', 'NJELF:5', false, null, null, null, null, '{NJBank,Bank}', 4),
-- 1065 extension
('{1065}', 'extension', 'NYC', 'NYC UBT extension', null, 1, '{NYC,NY}', '*NYCPaidWthExten', null, '{NYCELF:14}', '{}', '{}', 'NYCELF:16', false, null, null, null, null, '{NYBank,Bank}', 1),
('{1065}', 'extension', 'NJ', 'PART-200-T filing fee', null, 1, '{NJ}', 'AmountDueExt', null, '{NJELF:1}', '{}', '{}', 'NJELF:3', false, null, null, null, null, '{NJBank,Bank}', 2),
('{1065}', 'extension', 'NJ', 'CBT-206 nonresident tax', null, 1, '{NJ}', 'CBTExtPmt', null, '{NJELF:4}', '{}', '{}', 'NJELF:6', false, null, null, null, null, '{NJBank,Bank}', 3),
-- 1120 / 1120-S return
('{1120,1120-S}', 'return', 'IRS', 'Form 1120 / 1120-S', null, 1, '{US}', '*DBDue', null, '{ELF:2,ELF:3}', '{}', '{}', 'ELF:11', false, null, null, null, null, '{Bank}', 1),
('{1120,1120-S}', 'return', 'NYS', 'CT-3 / CT-3-S', null, 1, '{NY}', '*NYBalanceDue', null, '{NYELF:1,NYELF:2}', '{}', '{NYELF:12}', 'NYELF:6', false, null, null, null, null, '{NYBank,Bank}', 2),
('{1120,1120-S}', 'return', 'NYC', 'NYC-2 / NYC-4S', null, 1, '{NYC,NY}', '*YBalanceDue', null, '{NYNYCELF:1,NYNYCELF:2}', '{}', '{}', 'NYNYCELF:9', false, null, null, null, null, '{NYBank,Bank}', 3),
('{1120,1120-S}', 'return', 'NJ', 'CBT-100 / CBT-100S', null, 1, '{NJ}', 'QVBalDue', null, '{NJELF:1,NJELF:2}', '{}', '{}', 'NJELF:3', false, null, null, 'NJELF:6', null, '{NJBank,Bank}', 4),
-- 1120 / 1120-S extension
('{1120,1120-S}', 'extension', 'IRS', 'Form 7004', null, 1, '{US}', '*F7004BalDue', null, '{ELF:2,ELF:3}', '{ELF:21}', '{}', 'ELF:27', false, null, null, null, null, '{Bank}', 1),
('{1120,1120-S}', 'extension', 'NYS', 'CT-5 / CT-5.4', null, 1, '{NY}', 'NYExtPymt', null, '{}', '{}', '{}', 'NYELFExt:4', false, 'NYELFExt:2', '{2}', null, 'NYELFExt:5', '{NYBank,Bank}', 2),
('{1120,1120-S}', 'extension', 'NYC', 'NYC extension', null, 1, '{NYC,NY}', 'YExtBalDue', null, '{NYNYCELF:1,NYNYCELF:2}', '{}', '{}', 'NYNYCELF:23', false, null, null, null, null, '{NYBank,Bank}', 3),
('{1120,1120-S}', 'extension', 'NJ', 'CBT-200-T', null, 1, '{NJ}', '*ExtPymt', null, '{NJELF:1,NJELF:2}', '{}', '{}', 'NJELF:5', false, null, null, 'NJELF:7', null, '{NJBank,Bank}', 4);

---------------------------------------------------------------- apply a pull to the filing
alter table payment_lines add column if not exists rule_id int;
alter table payment_lines add column if not exists not_efw_reason text;
create unique index if not exists payment_lines_key on payment_lines (filing_id, department, tax_type, coalesce(owner, ''));

create or replace function pull_apply(p_job bigint) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare
  j agent_jobs; f filings; r pull_rules; res jsonb; amt numeric; refund numeric; reasons text[];
  dt date; mcode text; card boolean; sup boolean; is_efw boolean; b filing_banks; n int := 0; keep text[] := '{}'; ref text; fld text;
  diag record; last_bank text;
begin
  select * into j from agent_jobs where id = p_job;
  select * into f from filings where id = j.filing_id;
  res := j.result;
  if j.status <> 'done' or res is null then return 0; end if;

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
                               bank_routing_enc, bank_account_enc, bank_type, bank_last4, bank_source, not_efw_reason, pulled_at)
    values (f.id, r.id, r.department, r.tax_type, r.owner,
            case when amt > 0 then 'due' else 'refund' end, case when amt > 0 then amt else abs(refund) end,
            not ('e-file is suppressed' = any(reasons)), 'e-file is suppressed' = any(reasons), is_efw,
            mcode, case when amt <= 0 then null when card then 'credit_card' when is_efw then 'efw' else 'voucher' end,
            card, sup, dt,
            b.routing_enc, b.account_enc, b.account_type, b.last4, b.screen,
            case when is_efw or amt <= 0 then null else array_to_string(reasons, ', ') end, now())
    on conflict (filing_id, department, tax_type, coalesce(owner, '')) do update set
      rule_id = excluded.rule_id, direction = excluded.direction, amount = excluded.amount, efile_on = excluded.efile_on,
      efile_suppressed = excluded.efile_suppressed, efw_enabled = excluded.efw_enabled, method_code = excluded.method_code,
      method = excluded.method, credit_card_marked = excluded.credit_card_marked, payment_suppressed = excluded.payment_suppressed,
      payment_date = excluded.payment_date, bank_routing_enc = excluded.bank_routing_enc, bank_account_enc = excluded.bank_account_enc,
      bank_type = excluded.bank_type, bank_last4 = excluded.bank_last4, bank_source = excluded.bank_source,
      not_efw_reason = excluded.not_efw_reason, pulled_at = excluded.pulled_at;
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

---------------------------------------------------------------- finish: mask, store banks, apply
create or replace function agent_finish_job(p_secret text, p_job_id bigint, p_result jsonb, p_error text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  j agent_jobs; m jsonb; lines int := 0;
  failed boolean := p_error is not null or coalesce(p_result->>'status', '') = 'error';
begin
  if not agent_check(p_secret) then raise exception 'agent not authorized' using errcode = '28000'; end if;
  update agent_state set last_seen = now() where id = 1;
  select * into j from agent_jobs where id = p_job_id for update;
  if not found then raise exception 'job % not found', p_job_id; end if;
  if j.status <> 'running' then raise exception 'job % is %, not running', p_job_id, j.status; end if;

  m := pull_mask(p_result);
  update agent_jobs set status = case when failed then 'error' else 'done' end, finished_at = now(),
         result = m->'masked', error = case when failed then coalesce(p_error, p_result->>'error', 'error') end
   where id = j.id;

  if not failed then
    delete from filing_banks where filing_id = j.filing_id;
    insert into filing_banks (filing_id, department, screen, screen_no, unit, routing_enc, account_enc, account_type, last4)
    select j.filing_id, b->>'dept', b->>'screen', nullif(b->>'screenNo', '')::int, coalesce(nullif(b->>'unit', '')::int, 1),
           bank_enc(b->>'routing'), bank_enc(b->>'account'),
           case b->>'type' when '1' then 'savings' when '2' then 'checking' when '3' then 'ira' else b->>'type' end,
           right(b->>'account', 4)
      from jsonb_each(m->'banks') as e(k, b)
     where coalesce(b->>'routing', '') <> '' or coalesce(b->>'account', '') <> ''
    on conflict (filing_id, department, screen_no, unit) do nothing;

    update filings set
      last_pull_at = now(),
      final_pull_at = case when j.kind = 'final_pull' then now() else final_pull_at end,
      states_filed = (select array_agg(x) from jsonb_array_elements_text(coalesce(p_result->'statesFiled', '[]'::jsonb)) x),
      diagnostics = (select string_agg(dk.key || ': ' || (mm->>'message'), E'\n')
                       from jsonb_each(coalesce(p_result->'diagnostics', '{}'::jsonb)) dk, jsonb_array_elements(dk.value) mm),
      last_job_id = j.id
     where id = j.filing_id;
    lines := pull_apply(j.id);
    insert into activity_log (filing_id, actor, action, details)
    values (j.filing_id, j.created_by, case when j.kind = 'final_pull' then 'final_pull_done' else 'pull_done' end,
            jsonb_build_object('job', j.id, 'payment lines', lines));
  else
    insert into activity_log (filing_id, actor, action, details)
    values (j.filing_id, j.created_by, 'pull_failed', jsonb_build_object('job', j.id, 'error', left(coalesce(p_error, p_result->>'error'), 300)));
  end if;
  return jsonb_build_object('ok', true, 'job_id', j.id, 'status', case when failed then 'error' else 'done' end);
end $$;
revoke all on function agent_finish_job(text, bigint, jsonb, text) from public;
grant execute on function agent_finish_job(text, bigint, jsonb, text) to anon, authenticated;
revoke all on function pull_mask(jsonb) from public, anon, authenticated;
revoke all on function pr_in(jsonb, text, int) from public, anon, authenticated;
revoke all on function pr_calc(jsonb, text[], text) from public, anon, authenticated;
revoke all on function pr_date(text) from public, anon, authenticated;
revoke all on function pull_is_bank_label(text) from public, anon, authenticated;
revoke all on function pull_is_id_label(text, text) from public, anon, authenticated;

---------------------------------------------------------------- one-time: fix pulls already stored
do $$
declare j record; m jsonb;
begin
  for j in select * from agent_jobs where result is not null loop
    m := pull_mask(j.result);
    -- banks the old masking missed (e.g. "Routing transit number / Primary account:")
    update filing_banks fb set routing_enc = coalesce(fb.routing_enc, bank_enc(b->>'routing'))
      from jsonb_each(m->'banks') e(k, b)
     where fb.filing_id = j.filing_id and fb.screen = b->>'screen' and coalesce(fb.unit, 1) = coalesce(nullif(b->>'unit', '')::int, 1)
       and j.id = (select max(id) from agent_jobs x where x.filing_id = j.filing_id and x.status = 'done');
    insert into filing_banks (filing_id, department, screen, screen_no, unit, routing_enc, account_enc, account_type, last4)
    select j.filing_id, b->>'dept', b->>'screen', nullif(b->>'screenNo', '')::int, coalesce(nullif(b->>'unit', '')::int, 1),
           bank_enc(b->>'routing'), bank_enc(b->>'account'), b->>'type', right(b->>'account', 4)
      from jsonb_each(m->'banks') e(k, b)
     where j.status = 'done' and j.id = (select max(id) from agent_jobs x where x.filing_id = j.filing_id and x.status = 'done')
       and coalesce(b->>'account', '') <> ''
    on conflict (filing_id, department, screen_no, unit) do nothing;
    update agent_jobs set result = m->'masked' where id = j.id;
  end loop;
  update filing_banks set unit = 1 where unit is null;
  -- apply the latest pull of each filing
  perform pull_apply(id) from agent_jobs a where status = 'done' and id = (select max(id) from agent_jobs x where x.filing_id = a.filing_id and x.status = 'done');
end $$;
