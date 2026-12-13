-- 0072: extension minimum-payment checks (spec "Checks - Extension only").
--  ext_min_payment: estimates + prior-year overpayment applied + extension payment >= 100% of last year's tax
--    1120 / 1120-S: NYS (CT-3 / CT-3-S), NYC, NJ (CBT-100 / CBT-100S) total tax
--    1065: NYC UBT tax; NJ filing fee + nonresident partner tax (CBT-1065)
--    1040: NJ total tax
--  nj_80: NJ individuals: the same payments >= 80% of the NJ-630 estimated tax; flag when no estimate is entered
--  py_nj_ext_missing (1065): also when last year had a filing fee > 0 / nonresident partner tax > 0 (not only filed = 1)
--  nj_elf_suppressed (1065): NJELF extension e-file suppressed while NJPmt is $0 (no payment line to carry the flag)
-- Estimates, overpayment applied and the NJ-630 estimate come from the agent: res->'minPay' =
--   {"NYS": {"estimates": n, "overpayment": n}, "NYC": {...}, "NJ": {"estimates": n, "overpayment": n, "nj630": n}}
-- The extension payment is this pull's payment lines for the department (or minPay.<dept>.extension when sent).
-- Nothing in minPay = the agent doesn't read them yet: these two checks don't run.

insert into check_settings (code, name, description, sort, fix_hint) values
  ('ext_min_payment', 'Extension payment below last year''s tax', 'Estimates + overpayment applied + extension payment are less than 100% of last year''s tax: the extension can be denied.', 26,
   'Fix: raise the extension payment in UltraTax and pull again, or Preparer approved'),
  ('nj_80', 'NJ payments below 80% of NJ-630', 'NJ estimates + overpayment applied + extension payment are less than 80% of the NJ-630 estimated tax, or no estimate is entered.', 27,
   'Fix: enter the NJ-630 estimate or raise the payment in UltraTax and pull again, or Preparer approved'),
  ('nj_elf_suppressed', 'NJ extension e-file suppressed', 'The NJ partnership extension e-file is suppressed (NJELF) and NJPmt is $0, so no extension will be filed.', 28,
   'Fix: turn off the suppression in NJELF and enter the payment in NJPmt, then pull again, or Preparer approved')
on conflict (code) do update set name = excluded.name, description = excluded.description, fix_hint = excluded.fix_hint, sort = excluded.sort;
update check_settings set description = 'Last year had a PART-200-T / CBT-206 (filed, or a filing fee / nonresident partner tax), but this year''s 1065 extension doesn''t have it.'
 where code = 'py_nj_ext_missing';

create or replace function fmt_money(n numeric) returns text language sql immutable as $$
  select to_char(round(coalesce(n, 0)), 'FM$999,999,999,990')
$$;

do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); o text; begin
  if md5(s) <> 'c0bb91e7d669be6944950efea5efa037' then raise exception 'pull_apply differs'; end if;

  -- a) NJ form last year (filed, or an amount), none this year
  o := $o$    -- a) NJ form filed last year, none this year
    insert into flags (filing_id, check_code, message)
    select f.id, 'py_nj_ext_missing', 'NJ: ' || v.form || ' was filed last year (' || (f.tax_year - 1) || '), but this year''s extension has no ' || v.form || '.'
      from (values ('PART-200-T', 'PART-200-T filed', 'PART-200-T filing fee'), ('CBT-206', 'CBT-206 filed', 'CBT-206 nonresident tax')) v(form, prior_type, line_type)
     where exists (select 1 from prior_year_amounts a where a.entity_id = f.entity_id and a.tax_year = f.tax_year - 1 and a.department = 'NJ' and a.tax_type = v.prior_type and a.amount = 1)
       and not exists (select 1 from payment_lines pl where pl.filing_id = f.id and pl.department = 'NJ' and pl.tax_type = v.line_type and pl.amount > 0);$o$;
  if position(o in s) = 0 then raise exception 'anchor a'; end if;
  s := replace(s, o, $n$    -- a) NJ form last year (filed, or a filing fee / nonresident partner tax), none this year (NJPmt $0)
    insert into flags (filing_id, check_code, message)
    select f.id, 'py_nj_ext_missing',
           'NJ: last year (' || (f.tax_year - 1) || ') ' ||
           case when coalesce(pa.amount, 0) > 0 then 'had ' || v.what || ' of ' || fmt_money(pa.amount) else v.form || ' was filed' end ||
           ', but this year''s extension has no ' || v.form || ' (NJPmt is $0).'
      from (values ('PART-200-T', 'PART-200-T filed', 'PART-200-T filing fee', 'Filing fee', 'a filing fee'),
                   ('CBT-206', 'CBT-206 filed', 'CBT-206 nonresident tax', 'CBT-1065 tax', 'nonresident partner tax')) v(form, prior_type, line_type, amt_type, what)
      left join prior_year_amounts pf on pf.entity_id = f.entity_id and pf.tax_year = f.tax_year - 1 and pf.department = 'NJ' and pf.tax_type = v.prior_type
      left join prior_year_amounts pa on pa.entity_id = f.entity_id and pa.tax_year = f.tax_year - 1 and pa.department = 'NJ' and pa.tax_type = v.amt_type
     where (pf.amount = 1 or pa.amount > 0)
       and not exists (select 1 from payment_lines pl where pl.filing_id = f.id and pl.department = 'NJ' and pl.tax_type = v.line_type and pl.amount > 0);
    -- NJELF: extension e-file suppressed while NJPmt is $0 (with a payment, the payment's own flag shows it)
    insert into flags (filing_id, check_code, message)
    select distinct f.id, 'nj_elf_suppressed',
           'NJ: ' || split_part(pr.tax_type, ' ', 1) || ' extension e-file is suppressed in UltraTax (NJELF box ' || split_part(x.ref, ':', 2) || ') and NJPmt is $0, so no extension will be filed.'
      from pull_rules pr, unnest(pr.efile_suppress) x(ref)
     where '1065' = any(pr.return_types) and pr.stage = 'extension' and pr.department = 'NJ' and x.ref like 'NJELF:%'
       and pr_in(res, x.ref, pr.unit) = 'X'
       and not exists (select 1 from payment_lines pl where pl.filing_id = f.id and pl.department = 'NJ' and pl.tax_type = pr.tax_type and pl.amount > 0)
       and exists (select 1 from prior_year_amounts a where a.entity_id = f.entity_id and a.tax_year = f.tax_year - 1 and a.department = 'NJ'
                     and ((a.tax_type in ('PART-200-T filed', 'CBT-206 filed') and a.amount = 1) or (a.tax_type in ('Filing fee', 'CBT-1065 tax') and a.amount > 0)));$n$);

  -- minimum payment + NJ 80%: every return type, extension only
  o := $o$  -- Fix in UT requests for boxes that no longer have a check are done$o$;
  if position(o in s) = 0 then raise exception 'anchor b'; end if;
  s := replace(s, o, $n$  -- extension minimum payment: estimates + overpayment applied + extension payment >= 100% of last year's tax
  if j.stage = 'extension' and jsonb_typeof(res->'minPay') = 'object' then
    insert into flags (filing_id, check_code, message)
    select f.id, 'ext_min_payment',
           m.dept || ' minimum payment: estimates ' || fmt_money(m.est) || ' + overpayment applied ' || fmt_money(m.ovp) || ' + extension ' || fmt_money(m.ext) ||
           ' = ' || fmt_money(m.est + m.ovp + m.ext) || ', less than last year''s (' || (f.tax_year - 1) || ') ' || m.what || ' of ' || fmt_money(m.py) ||
           '. Short ' || fmt_money(m.py - (m.est + m.ovp + m.ext)) || '.'
      from (select v.dept, v.what, v.ord, py.amt py,
                   coalesce(pr_num(res->'minPay'->v.dept->>'estimates'), 0) est,
                   coalesce(pr_num(res->'minPay'->v.dept->>'overpayment'), 0) ovp,
                   coalesce(pr_num(res->'minPay'->v.dept->>'extension'),
                            (select sum(pl.amount) from payment_lines pl where pl.filing_id = f.id and pl.department = v.dept and pl.direction = 'due'), 0) ext
              from (values (1, '{1120,1120-S}'::text[], 'NYS', 'NYS tax', '{Total tax}'::text[]),
                           (2, '{1120,1120-S}', 'NYC', 'NYC tax', '{Total tax}'),
                           (3, '{1120,1120-S}', 'NJ', 'NJ tax', '{Total tax}'),
                           (2, '{1065}', 'NYC', 'NYC UBT tax', '{UBT tax}'),
                           (3, '{1065}', 'NJ', 'NJ filing fee + nonresident partner tax', '{Filing fee,CBT-1065 tax}'),
                           (3, '{1040}', 'NJ', 'NJ tax', '{Total tax}')) v(ord, rts, dept, what, types)
             cross join lateral (select sum(a.amount) amt from prior_year_amounts a
                                  where a.entity_id = f.entity_id and a.tax_year = f.tax_year - 1 and a.department = v.dept and a.tax_type = any(v.types)) py
             where j.return_type = any(v.rts)) m
     where m.py > 0 and m.est + m.ovp + m.ext < m.py
     order by m.ord;
    -- NJ individuals: the same payments >= 80% of the NJ-630 estimated tax
    if j.return_type = '1040' and res->'minPay' ? 'NJ' then
      insert into flags (filing_id, check_code, message)
      select f.id, 'nj_80',
             case when coalesce(nn.e630, 0) <= 0 then 'NJ-630: no estimated NJ tax is entered in UltraTax, so the 80% test can''t be checked.'
                  else 'NJ 80% (NJ-630): estimates ' || fmt_money(nn.est) || ' + overpayment applied ' || fmt_money(nn.ovp) || ' + extension ' || fmt_money(nn.ext) ||
                       ' = ' || fmt_money(nn.est + nn.ovp + nn.ext) || ', less than 80% of the NJ-630 estimated tax of ' || fmt_money(nn.e630) ||
                       ' (' || fmt_money(ceil(nn.e630 * 0.8)) || '). Short ' || fmt_money(ceil(nn.e630 * 0.8) - (nn.est + nn.ovp + nn.ext)) || '.' end
        from (select pr_num(res->'minPay'->'NJ'->>'nj630') e630,
                     coalesce(pr_num(res->'minPay'->'NJ'->>'estimates'), 0) est,
                     coalesce(pr_num(res->'minPay'->'NJ'->>'overpayment'), 0) ovp,
                     coalesce(pr_num(res->'minPay'->'NJ'->>'extension'),
                              (select sum(pl.amount) from payment_lines pl where pl.filing_id = f.id and pl.department = 'NJ' and pl.direction = 'due'), 0) ext) nn
       where coalesce(nn.e630, 0) <= 0 or nn.est + nn.ovp + nn.ext < ceil(nn.e630 * 0.8);
    end if;
  end if;

  -- Fix in UT requests for boxes that no longer have a check are done$n$);
  execute s;
end $d$;
