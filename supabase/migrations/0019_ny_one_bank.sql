-- 0019: 1065 / 1120 / 1120-S: New York State and New York City share one bank in UltraTax (NYBank). 1040 keeps them separate.
create or replace function bank_dept(p_dept text, p_ny_one boolean) returns text language sql immutable as $$
  select case when p_ny_one and p_dept in ('NYS', 'NYC') then 'NY' else ut_dept(p_dept) end
$$;

create or replace function new_bank_plan(p_filing uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare r record; us_bank uuid; banks jsonb := '{}'::jsonb; masked jsonb := '{}'::jsonb; rt text; ny_one boolean;
begin
  select e.return_type into rt from filings f join entities e on e.id = f.entity_id where f.id = p_filing;
  ny_one := rt in ('1065', '1120', '1120-S');   -- NY State + NYC share NYBank in UltraTax
  if ny_one and (select count(distinct new_bank_id) from payment_lines
                  where filing_id = p_filing and department in ('NYS', 'NYC') and response = 'modified' and new_method = 'efw' and entered_in_ultratax_at is null) > 1 then
    raise exception 'New York State and New York City use one bank in UltraTax, but the client gave two different banks.';
  end if;
  select new_bank_id into us_bank from payment_lines
   where filing_id = p_filing and department = 'IRS' and response = 'modified' and new_method = 'efw' and entered_in_ultratax_at is null
   order by direction limit 1;
  for r in select distinct on (bank_dept(pl.department, ny_one)) bank_dept(pl.department, ny_one) d, pl.new_bank_id b,
                  bank_dec(pl.new_routing_enc) rt, bank_dec(pl.new_account_enc) ac, pl.new_account_type t, pl.new_last4 l4
             from payment_lines pl
            where pl.filing_id = p_filing and pl.response = 'modified' and pl.new_method = 'efw' and pl.entered_in_ultratax_at is null
            order by bank_dept(pl.department, ny_one), pl.direction loop
    if r.rt is null or r.ac is null then raise exception 'The new bank for % is missing its numbers.', r.d; end if;
    if r.d <> 'US' and us_bank is not null and r.b = us_bank then
      banks := banks || jsonb_build_object(r.d, 'same');
      masked := masked || jsonb_build_object(r.d, 'Same as federal' || case when ny_one and r.d = 'NY' then ' (NY State and NYC)' else '' end);
    else
      banks := banks || jsonb_build_object(r.d, jsonb_build_object('routing', r.rt, 'account', r.ac, 'type', case when r.t = 'savings' then '1' else '2' end));
      masked := masked || jsonb_build_object(r.d, initcap(coalesce(r.t, 'checking')) || ' ending ' || r.l4 || case when ny_one and r.d = 'NY' then ' (NY State and NYC)' else '' end);
    end if;
  end loop;
  return jsonb_build_object('banks', banks, 'masked', masked);
end $$;
revoke all on function new_bank_plan(uuid) from public, anon, authenticated;

create or replace function portal_get(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l client_links; f filings; e entities; st text; lines jsonb;
begin
  select * into l from client_links where token = p_token;
  if not found then return jsonb_build_object('state', 'not_found'); end if;
  select * into f from filings where id = l.filing_id;
  select * into e from entities where id = f.entity_id;
  st := case when f.status = 'filed' then 'filed' when l.used_at is not null then 'used' when l.expires_at < now() then 'expired' else 'open' end;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', pl.id, 'department', pl.department, 'tax_type', pl.tax_type, 'direction', pl.direction, 'amount', pl.amount,
           'method', pl.method, 'last4', pl.bank_last4, 'payment_date', pl.payment_date,
           'response', pl.response, 'new_method', pl.new_method, 'new_last4', pl.new_last4, 'paid', pl.client_paid_response)
         order by pl.direction, pl.department, pl.tax_type), '[]'::jsonb)
    into lines
    from payment_lines pl
   where pl.filing_id = f.id and (l.purpose = 'review' or (pl.direction = 'due' and pl.payment_status = 'pending'));
  return jsonb_build_object('state', st, 'purpose', l.purpose, 'client', e.name, 'return_type', e.return_type, 'tax_year', f.tax_year, 'stage', f.stage, 'lines', lines);
end $$;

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
  insert into activity_log (filing_id, action, details)
  values (f.id, 'client_answered', jsonb_build_object('result', case when ach then 'new bank' when meth then 'new method' else 'confirmed' end, 'test', l.test));
  return jsonb_build_object('ok', true);
end $$;
revoke all on function portal_submit(text, jsonb) from public;
grant execute on function portal_submit(text, jsonb) to anon, authenticated;
