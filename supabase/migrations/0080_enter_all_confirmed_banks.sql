-- 0080: Enter in UltraTax sends the client-confirmed bank for EVERY department with a bank payment,
-- not only the departments the client changed: a new bank the client gave, else the bank he confirmed (as emailed).
-- So pressing Enter in UltraTax again always puts back any department that doesn't match.
-- The bank check says "Press Enter in UltraTax again" once an Enter in UltraTax already ran.

do $d$ begin
  if md5(pg_get_functiondef('new_bank_plan'::regproc)) <> 'cd080a5beed35f8ce26151ccffb883fd' then raise exception 'new_bank_plan differs'; end if;
  if md5(pg_get_functiondef('sync_bank_state'::regproc)) <> '152271e92dbb97f3a4f4f14cb471c64a' then raise exception 'sync_bank_state differs'; end if;
end $d$;

create or replace function new_bank_plan(p_filing uuid) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions as $$
declare r record; banks jsonb := '{}'::jsonb; masked jsonb := '{}'::jsonb; rt text; ny_one boolean; us_rt text; us_ac text; us_t text;
begin
  select e.return_type into rt from filings f join entities e on e.id = f.entity_id where f.id = p_filing;
  ny_one := rt in ('1065', '1120', '1120-S');   -- NY State + NYC share NYBank in UltraTax
  if (select count(distinct pl.new_bank_id) > 1 from payment_lines pl
       where pl.filing_id = p_filing and pl.response = 'modified' and pl.new_method = 'efw' and (not pl.manual_entry or pl.department in ('NYS', 'NYC', 'NJ'))
       group by bank_group(pl.department, pl.owner, rt) order by 1 desc limit 1) then
    raise exception 'Payments to the same state use one bank in UltraTax, but the client gave different banks.';
  end if;
  create temp table if not exists _nbp (d text, rt text, ac text, t text, l4 text, pri int, dir text) on commit drop;
  truncate _nbp;
  -- the new bank the client gave (first), else the bank he confirmed
  insert into _nbp
  select bank_dept(pl.department, ny_one), bank_dec(pl.new_routing_enc), bank_dec(pl.new_account_enc), coalesce(pl.new_account_type, 'checking'), pl.new_last4, 0, pl.direction
    from payment_lines pl
   where pl.filing_id = p_filing and pl.response = 'modified' and pl.new_method = 'efw' and (not pl.manual_entry or pl.department in ('NYS', 'NYC', 'NJ'))
  union all
  select bank_dept(pl.department, ny_one), bank_dec(pl.sent_routing_enc), bank_dec(pl.sent_account_enc), coalesce(pl.sent_bank_type, 'checking'),
         right(bank_dec(pl.sent_account_enc), 4), 1, pl.direction
    from payment_lines pl
   where pl.filing_id = p_filing and pl.response = 'confirmed' and pl.sent_account_enc is not null and pl.sent_routing_enc is not null
     and (pl.sent_method = 'efw' or (pl.direction = 'refund' and pl.sent_bank_last4 is not null))
     and (not pl.manual_entry or pl.department in ('NYS', 'NYC', 'NJ'));
  select x.rt, x.ac, x.t into us_rt, us_ac, us_t from _nbp x where x.d = 'US' order by x.pri, x.dir limit 1;
  for r in select distinct on (x.d) x.* from _nbp x order by x.d, x.pri, x.dir loop
    if r.rt is null or r.ac is null then raise exception 'The bank for % is missing its numbers.', r.d; end if;
    if r.d <> 'US' and us_ac is not null and r.rt = us_rt and r.ac = us_ac and r.t = us_t then
      banks := banks || jsonb_build_object(r.d, 'same');
      masked := masked || jsonb_build_object(r.d, 'Same as federal' || case when ny_one and r.d = 'NY' then ' (NY State and NYC)' else '' end);
    else
      banks := banks || jsonb_build_object(r.d, jsonb_build_object('routing', r.rt, 'account', r.ac, 'type', case when r.t = 'savings' then '1' else '2' end));
      masked := masked || jsonb_build_object(r.d, initcap(r.t) || ' ending ' || r.l4 || case when r.pri = 1 then ' (confirmed)' else ' (new)' end
                                                   || case when ny_one and r.d = 'NY' then ' (NY State and NYC)' else '' end);
    end if;
  end loop;
  return jsonb_build_object('banks', banks, 'masked', masked);
end $$;

do $d$ declare s text := pg_get_functiondef('sync_bank_state'::regproc); o text; begin
  o := $o$coalesce(coalesce(x.cur_type, 'checking') || ' ••••' || right(x.cur_ac, 4), 'no bank') || '.'$o$;
  if position(o in s) = 0 then raise exception 'anchor'; end if;
  s := replace(s, o, $n$coalesce(coalesce(x.cur_type, 'checking') || ' ••••' || right(x.cur_ac, 4), 'no bank') || '.'
         || case when exists (select 1 from agent_jobs aj where aj.filing_id = p_filing and aj.kind = 'enter_ultratax' and aj.status in ('done', 'error'))
                 then ' Press Enter in UltraTax again.' else '' end$n$);
  execute s;
end $d$;
