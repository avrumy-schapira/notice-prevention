-- "Extension filed" flags for next year's checks, from the site's own records (2025 came from UltraTax's e-file report).
-- When an extension is marked filed: Extension filed (NYS / NYC / NJ), and for a 1065 PART-200-T filed / CBT-206 filed,
-- each 1 or 0, for that entity and tax year. A department counts as filed when the extension has an e-filed line for it
-- (or, for NYS / NJ, the state is in the states UltraTax e-filed).
create or replace function ext_filed_flags(p_filing uuid) returns void
language plpgsql security definer set search_path = public as $$
declare f filings; rt text; d text; v int;
begin
  select * into f from filings where id = p_filing;
  if not found or f.stage <> 'extension' then return; end if;
  select return_type into rt from entities where id = f.entity_id;
  foreach d in array array['NYS', 'NYC', 'NJ'] loop
    v := case when exists (select 1 from payment_lines l where l.filing_id = f.id and l.department = d and coalesce(l.efile_on, true) and not coalesce(l.efile_suppressed, false))
                or (d = 'NYS' and 'NY' = any(coalesce(f.states_filed, '{}'))) or (d = 'NJ' and 'NJ' = any(coalesce(f.states_filed, '{}'))) then 1 else 0 end;
    insert into prior_year_amounts (entity_id, tax_year, department, tax_type, amount, source)
    values (f.entity_id, f.tax_year, d, 'Extension filed', v, 'site')
    on conflict (entity_id, tax_year, department, tax_type) do update set amount = excluded.amount, source = 'site';
  end loop;
  if rt = '1065' then
    insert into prior_year_amounts (entity_id, tax_year, department, tax_type, amount, source)
    select f.entity_id, f.tax_year, 'NJ', t.flag,
           case when exists (select 1 from payment_lines l where l.filing_id = f.id and l.department = 'NJ' and l.tax_type ilike t.form || '%'
                                and coalesce(l.efile_on, true) and not coalesce(l.efile_suppressed, false)) then 1 else 0 end, 'site'
      from (values ('PART-200-T', 'PART-200-T filed'), ('CBT-206', 'CBT-206 filed')) t(form, flag)
    on conflict (entity_id, tax_year, department, tax_type) do update set amount = excluded.amount, source = 'site';
  end if;
end $$;
revoke all on function ext_filed_flags(uuid) from public, anon, authenticated;

create or replace function filings_ext_filed() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.stage = 'extension' and new.status = 'filed' and old.status is distinct from 'filed' then perform ext_filed_flags(new.id); end if;
  return new;
end $$;
drop trigger if exists filings_ext_filed on filings;
create trigger filings_ext_filed after update of status on filings for each row execute function filings_ext_filed();

-- extensions already marked filed on the site
select ext_filed_flags(id) from filings where stage = 'extension' and status = 'filed';
