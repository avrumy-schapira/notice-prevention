-- 0023: payments to the same state that use one bank screen in UltraTax get one bank (e.g. NJ PART-200-T + CBT-206).
-- 1065 / 1120 / 1120-S: NY State + NYC are one group. 1040 NYC UBT taxpayer / spouse stay separate.
create or replace function bank_group(p_dept text, p_owner text, p_rt text) returns text language sql immutable as $$
  select bank_dept(p_dept, p_rt in ('1065', '1120', '1120-S')) || coalesce('|' || p_owner, '')
$$;
create or replace function bank_group_name(p_group text) returns text language sql immutable as $$
  select case split_part(p_group, '|', 1) when 'NY' then 'New York State and New York City' when 'NJ' then 'New Jersey'
              when 'NYC' then 'New York City' when 'US' then 'IRS' else split_part(p_group, '|', 1) end
$$;

-- the client's answers: payments in one group must end up with one bank
create or replace function bank_group_conflict(p_filing uuid) returns text
language sql stable security definer set search_path = public as $$
  select bank_group_name(g) from (
    select bank_group(pl.department, pl.owner, e.return_type) g,
           count(distinct pl.new_bank_id) filter (where pl.response = 'modified' and pl.new_method = 'efw') n_new,
           bool_or(pl.response = 'modified' and pl.new_method = 'efw') any_new,
           bool_or(pl.response = 'confirmed' and pl.method = 'efw') any_old
      from payment_lines pl join filings f on f.id = pl.filing_id join entities e on e.id = f.entity_id
     where pl.filing_id = p_filing
     group by 1) x
   where n_new > 1 or (any_new and any_old)
   limit 1
$$;
revoke all on function bank_group_conflict(uuid) from public, anon, authenticated;

do $do$
declare d text;
begin
  d := pg_get_functiondef('portal_submit(text, jsonb)'::regprocedure);
  if position('  -- 1065 / 1120 / 1120-S: New York State and New York City use ONE bank screen' in d) = 0 then raise exception 'portal_submit anchor missing'; end if;
  d := regexp_replace(d, '  -- 1065 / 1120 / 1120-S: New York State and New York City use ONE bank screen.*?    end if;\n  end if;\n',
    $r$  -- payments to the same state use ONE bank screen in UltraTax (1065 / 1120 / 1120-S: NY State + NYC together)
  if bank_group_conflict(f.id) is not null then
    raise exception '% payments use one bank. Please give the same bank for all of them.', bank_group_conflict(f.id);
  end if;
$r$);
  execute d;

  d := pg_get_functiondef('new_bank_plan(uuid)'::regprocedure);
  if position('  if ny_one and (select count(distinct new_bank_id)' in d) = 0 then raise exception 'new_bank_plan anchor missing'; end if;
  d := regexp_replace(d, '  if ny_one and \(select count\(distinct new_bank_id\).*?  end if;\n',
    $r$  if (select count(distinct pl.new_bank_id) > 1 from payment_lines pl
       where pl.filing_id = p_filing and pl.response = 'modified' and pl.new_method = 'efw' and pl.entered_in_ultratax_at is null
       group by bank_group(pl.department, pl.owner, rt) order by 1 desc limit 1) then
    raise exception 'Payments to the same state use one bank in UltraTax, but the client gave different banks.';
  end if;
$r$);
  execute d;
end $do$;

-- portal_get: owner, so the client page can tell taxpayer / spouse banks apart
do $do$
declare d text;
begin
  d := pg_get_functiondef('portal_get(text)'::regprocedure);
  if position($a$'tax_type', pl.tax_type, 'direction'$a$ in d) = 0 then raise exception 'portal_get anchor missing'; end if;
  d := replace(d, $a$'tax_type', pl.tax_type, 'direction'$a$, $a$'tax_type', pl.tax_type, 'owner', pl.owner, 'direction'$a$);
  execute d;
end $do$;
