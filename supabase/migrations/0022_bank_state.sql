-- 0022: bank the client wants vs UltraTax is a check at every step; once UltraTax has the new bank only that bank shows
alter table bank_accounts add column if not exists retired_at timestamptz;

create or replace function sync_bank_state(p_filing uuid) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare f filings; new_hashes text[];
begin
  select * into f from filings where id = p_filing;
  -- a pull shows the client's new bank in UltraTax -> it is entered
  update payment_lines pl set entered_in_ultratax_at = now()
   where pl.filing_id = p_filing and pl.response = 'modified' and pl.new_method = 'efw' and pl.entered_in_ultratax_at is null
     and bank_dec(pl.bank_routing_enc) = bank_dec(pl.new_routing_enc) and bank_dec(pl.bank_account_enc) = bank_dec(pl.new_account_enc)
     and coalesce(pl.bank_type, 'checking') = coalesce(pl.new_account_type, 'checking');
  -- the old bank stays in the database (history) but is no longer shown for this client
  select array_agg(bank_hash(bank_dec(new_routing_enc), bank_dec(new_account_enc), coalesce(new_account_type, 'checking'))) into new_hashes
    from payment_lines where filing_id = p_filing and response = 'modified' and new_method = 'efw' and entered_in_ultratax_at is not null;
  if new_hashes is not null then
    update bank_accounts ba set retired_at = now()
     where ba.entity_id = f.entity_id and ba.retired_at is null and not (ba.bank_hash = any(new_hashes))
       -- still used on this return (another department / payment) -> keep showing it
       and ba.bank_hash not in (select bank_hash(bank_dec(x.bank_routing_enc), bank_dec(x.bank_account_enc), coalesce(x.bank_type, 'checking'))
                                  from payment_lines x where x.filing_id = p_filing and x.bank_account_enc is not null)
       and ba.bank_hash not in (select bank_hash(bank_dec(y.routing_enc), bank_dec(y.account_enc), coalesce(y.account_type, 'checking'))
                                  from filing_banks y where y.filing_id = p_filing and y.account_enc is not null and y.routing_enc is not null)
       and ba.bank_hash in (select bank_hash(bank_dec(pl.sent_routing_enc), bank_dec(pl.sent_account_enc), coalesce(pl.sent_bank_type, 'checking'))
                              from payment_lines pl
                             where pl.filing_id = p_filing and pl.response = 'modified' and pl.new_method = 'efw'
                               and pl.entered_in_ultratax_at is not null and pl.sent_account_enc is not null);
  end if;
  -- check: the bank the client confirmed or gave must be the bank in UltraTax (last 4 only)
  delete from flags where filing_id = p_filing and check_code = 'bank_mismatch' and status = 'open';
  insert into flags (filing_id, payment_line_id, check_code, message)
  select p_filing, x.id, 'bank_mismatch',
         line_name(x.department, x.tax_type) || ': the client ' || case when x.response = 'modified' then 'gave a new bank' else 'confirmed' end || ' ' ||
         coalesce(x.ag_type, 'checking') || ' ••••' || right(x.ag_ac, 4) || ', but UltraTax has ' ||
         coalesce(coalesce(x.cur_type, 'checking') || ' ••••' || right(x.cur_ac, 4), 'no bank') || '.'
    from (select pl.id, pl.department, pl.tax_type, pl.response,
                 bank_dec(pl.bank_routing_enc) cur_rt, bank_dec(pl.bank_account_enc) cur_ac, pl.bank_type cur_type,
                 case when pl.response = 'modified' then bank_dec(pl.new_routing_enc) else bank_dec(pl.sent_routing_enc) end ag_rt,
                 case when pl.response = 'modified' then bank_dec(pl.new_account_enc) else bank_dec(pl.sent_account_enc) end ag_ac,
                 case when pl.response = 'modified' then pl.new_account_type else pl.sent_bank_type end ag_type
            from payment_lines pl
           where pl.filing_id = p_filing
             and ((pl.response = 'modified' and pl.new_method = 'efw')
                  or (pl.response = 'confirmed' and (pl.sent_method = 'efw' or (pl.direction = 'refund' and pl.sent_bank_last4 is not null))))) x
   where x.ag_ac is not null
     and (x.cur_ac is distinct from x.ag_ac or x.cur_rt is distinct from x.ag_rt
          or coalesce(x.cur_type, 'checking') is distinct from coalesce(x.ag_type, 'checking'))
     and not exists (select 1 from flags z where z.filing_id = p_filing and z.payment_line_id = x.id and z.check_code = 'bank_mismatch' and z.status = 'approved');
end $$;
revoke all on function sync_bank_state(uuid) from public, anon, authenticated;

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

  -- bank the client wants vs the bank in UltraTax (any pull)
  perform sync_bank_state(f.id);

  -- move the filing to the right step (only before the email goes out)
  if f.status in ('not_started', 'pulled_flags_open', 'ready_to_email') then
    update filings set status = case when exists (select 1 from flags where filing_id = f.id and status = 'open') then 'pulled_flags_open' else 'ready_to_email' end::filing_status
     where id = f.id;
  end if;
  return n;
end $$;
revoke all on function pull_apply(bigint) from public, anon, authenticated;

create or replace function portal_submit(p_token text, p_answers jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare l client_links; f filings; a jsonb; pl payment_lines; ach boolean := false; meth boolean := false; n int := 0; bid uuid; t text;
begin
  select * into l from client_links where token = p_token for update;
  if not found or l.purpose <> 'review' then raise exception 'This link is not valid.'; end if;
  select * into f from filings where id = l.filing_id;
  if f.status = 'filed' then raise exception 'This return was already filed. Please call us.'; end if;
  if l.used_at is not null then raise exception 'These payments were already answered.'; end if;
  if l.expires_at < now() then raise exception 'This link has expired. Please call us.'; end if;

  for a in select * from jsonb_array_elements(p_answers) loop
    select * into pl from payment_lines where id = (a->>'id')::uuid and filing_id = f.id;
    if not found then raise exception 'Unknown payment.'; end if;
    if a->>'action' = 'confirm' then
      update payment_lines set response = 'confirmed', responded_at = now() where id = pl.id;
    elsif a->>'action' = 'modify' then
      if coalesce(a->>'method', 'efw') = 'efw' then
        if not valid_routing(a->>'routing') then raise exception 'The routing number for % is not valid.', pl.department; end if;
        if coalesce(a->>'account', '') !~ '^[0-9]{4,17}$' then raise exception 'The account number for % must be 4 to 17 digits.', pl.department; end if;
        t := case when a->>'account_type' = 'savings' then 'savings' else 'checking' end;
        bid := upsert_bank(f.entity_id, a->>'routing', a->>'account', t, 'client_modify');
        update payment_lines set response = 'modified', responded_at = now(), new_method = 'efw', new_bank_id = bid,
               new_routing_enc = bank_enc(a->>'routing'), new_account_enc = bank_enc(a->>'account'),
               new_account_type = t, new_last4 = right(a->>'account', 4)
         where id = pl.id;
        ach := true;
      elsif pl.direction = 'due' and a->>'method' in ('credit_card', 'check') then
        update payment_lines set response = 'modified', responded_at = now(), new_method = a->>'method', new_bank_id = null where id = pl.id;
        meth := true;
      else
        raise exception 'Unknown change for %.', pl.department;
      end if;
    else
      raise exception 'Every payment needs an answer.';
    end if;
    n := n + 1;
  end loop;
  if n < (select count(*) from payment_lines where filing_id = f.id) then raise exception 'Every payment needs an answer.'; end if;
  -- 1065 / 1120 / 1120-S: New York State and New York City use ONE bank screen in UltraTax (NYBank)
  if (select return_type from entities where id = f.entity_id) in ('1065', '1120', '1120-S') then
    if (select count(distinct new_bank_id) from payment_lines
         where filing_id = f.id and department in ('NYS', 'NYC') and response = 'modified' and new_method = 'efw') > 1
       or (exists (select 1 from payment_lines where filing_id = f.id and department in ('NYS', 'NYC') and response = 'modified' and new_method = 'efw')
           and exists (select 1 from payment_lines where filing_id = f.id and department in ('NYS', 'NYC') and response = 'confirmed' and method = 'efw')) then
      raise exception 'New York State and New York City use one bank. Please give the same bank for both.';
    end if;
  end if;

  update client_links set used_at = now() where token = p_token;
  update filings set client_responded_at = now(),
         status = case when ach then 'client_modified_ach' when meth then 'client_modified_method' else 'client_confirmed' end::filing_status
   where id = f.id;
  perform sync_bank_state(f.id);
  insert into activity_log (filing_id, action, details)
  values (f.id, 'client_answered', jsonb_build_object('result', case when ach then 'new bank' when meth then 'new method' else 'confirmed' end, 'test', l.test));
  return jsonb_build_object('ok', true);
end $$;
revoke all on function portal_submit(text, jsonb) from public;
grant execute on function portal_submit(text, jsonb) to anon, authenticated;

create or replace function agent_finish_job(p_secret text, p_job_id bigint, p_result jsonb, p_error text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  j agent_jobs; m jsonb; lines int := 0; ent uuid; bk record; deps text[]; pb jsonb; nb jsonb;
  failed boolean := p_error is not null or coalesce(p_result->>'status', '') = 'error' or coalesce(p_result->>'ok', 'true') = 'false';
begin
  if not agent_check(p_secret) then raise exception 'agent not authorized' using errcode = '28000'; end if;
  update agent_state set last_seen = now() where id = 1;
  select * into j from agent_jobs where id = p_job_id for update;
  if not found then raise exception 'job % not found', p_job_id; end if;
  if j.status <> 'running' then raise exception 'job % is %, not running', p_job_id, j.status; end if;

  if j.kind in ('set_bank', 'set_date_filed', 'enter_ultratax') then
    update agent_jobs set status = case when failed then 'error' else 'done' end, finished_at = now(), payload_enc = null,
           result = pull_mask(p_result)->'masked',
           error = case when failed then coalesce(p_error, p_result->>'error', 'UltraTax entry stopped') end
     where id = j.id;
    if not failed and (j.kind = 'set_bank' or j.payload ? 'banks') then
      -- UltraTax now has the client's new bank: the site shows only that bank from here on
      update payment_lines set entered_in_ultratax_at = now(),
             bank_routing_enc = new_routing_enc, bank_account_enc = new_account_enc, bank_type = new_account_type, bank_last4 = new_last4
       where filing_id = j.filing_id and response = 'modified' and new_method = 'efw' and entered_in_ultratax_at is null;
      if j.payload_enc is not null then
        pb := bank_dec(j.payload_enc)::jsonb->'banks';
        for bk in select key d, value v from jsonb_each(pb) loop
          nb := case when jsonb_typeof(bk.v) = 'object' then bk.v else pb->'US' end;
          if jsonb_typeof(nb) = 'object' then
            update filing_banks set routing_enc = bank_enc(nb->>'routing'), account_enc = bank_enc(nb->>'account'),
                   account_type = case nb->>'type' when '1' then 'savings' else 'checking' end, last4 = right(nb->>'account', 4)
             where filing_id = j.filing_id and department = bk.d;
          end if;
        end loop;
      end if;
      perform sync_bank_state(j.filing_id);
    end if;
    -- entering does not mark the return filed: the admin presses "Mark as filed" after filing
    if not failed and j.kind in ('set_date_filed', 'enter_ultratax') then
      select array(select jsonb_array_elements_text(j.payload->'departments')) into deps;
      update filings set ultratax_entered_at = now(), date_return_filed = current_date, date_filed_departments = deps
       where id = j.filing_id;
    end if;
    insert into activity_log (filing_id, actor, action, details)
    values (j.filing_id, j.created_by,
            case when failed then 'ultratax_entry_failed' when j.kind = 'set_bank' then 'bank_entered_in_ultratax' else 'entered_in_ultratax' end,
            case when failed then jsonb_build_object('job', j.id, 'error', left(coalesce(p_error, p_result->>'error', ''), 300))
                 else jsonb_build_object('job', j.id,
                        'changed', coalesce((select string_agg((c->>'field') || ' ' || coalesce(nullif(c->>'from', ''), '(blank)') || ' → ' || coalesce(nullif(c->>'to', ''), '(blank)'), '; ')
                                               from jsonb_array_elements(coalesce(pull_mask(p_result)->'masked'->'changed', '[]'::jsonb)) c), 'nothing'),
                        'skipped', (select string_agg(x, ', ') from jsonb_array_elements_text(coalesce(p_result->'skipped', '[]'::jsonb)) x)) end);
    return jsonb_build_object('ok', true, 'job_id', j.id, 'status', case when failed then 'error' else 'done' end);
  end if;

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

    select entity_id into ent from filings where id = j.filing_id;
    for bk in select v->>'routing' r, v->>'account' a, case v->>'type' when '1' then 'savings' else 'checking' end t
               from jsonb_each(m->'banks') e(k, v) loop
      if valid_routing(bk.r) and coalesce(bk.a, '') ~ '^[0-9]{4,17}$' then perform upsert_bank(ent, bk.r, bk.a, bk.t, 'ultratax'); end if;
    end loop;

    update filings set
      last_pull_at = now(),
      final_pull_at = case when j.kind = 'final_pull' then now() else final_pull_at end,
      states_filed = (select array_agg(x) from jsonb_array_elements_text(coalesce(p_result->'statesFiled', '[]'::jsonb)) x),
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

-- run it once for every return that isn't filed
select sync_bank_state(id) from filings where status <> 'filed';
