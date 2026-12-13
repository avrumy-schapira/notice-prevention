-- 0071: 1065 extension checks against last year's return (prior_year_amounts, tax year - 1).
--  a) NJ: PART-200-T (or CBT-206) was filed last year (accepted e-file), this year's extension has none
--  b) NJ: this year's PART-200-T amount is less than last year's NJ-1065 filing fee
--  c) NY: this year's IT-204-LL fee with the extension (IT-370-PF) is less than last year's IT-204-LL fee (or there is none)
-- nj_part200t_due ('PART-200-T due') is not used.
insert into check_settings (code, name, description, sort, fix_hint) values
  ('py_nj_ext_missing', 'NJ extension form filed last year is missing', 'PART-200-T or CBT-206 was filed last year, but this year''s 1065 extension doesn''t have it.', 30,
   'Fix: add it in UltraTax and pull again, or Preparer approved'),
  ('py_nj_fee_low', 'NJ PART-200-T below last year''s filing fee', 'This year''s PART-200-T amount is less than last year''s NJ-1065 filing fee.', 31,
   'Fix: check the PART-200-T amount in UltraTax and pull again, or Preparer approved'),
  ('py_ny_llc_fee_low', 'NY IT-204-LL fee below last year', 'The IT-204-LL fee paid with the extension (IT-370-PF) is less than last year''s fee.', 32,
   'Fix: check the IT-204-LL fee in UltraTax and pull again, or Preparer approved')
on conflict (code) do update set name = excluded.name, description = excluded.description, fix_hint = excluded.fix_hint;

do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); begin
  if md5(s) <> 'f8d58ea9ae98674a6bdda266c10c30d4' then raise exception 'pull_apply differs'; end if;
  if position($o$  -- Fix in UT requests for boxes that no longer have a check are done$o$ in s) = 0 then raise exception 'pull_apply anchor'; end if;
  s := replace(s, $o$  -- Fix in UT requests for boxes that no longer have a check are done$o$,
$n$  -- 1065 extension vs last year's return
  if j.return_type = '1065' and j.stage = 'extension' then
    -- a) NJ form filed last year, none this year
    insert into flags (filing_id, check_code, message)
    select f.id, 'py_nj_ext_missing', 'NJ: ' || v.form || ' was filed last year (' || (f.tax_year - 1) || '), but this year''s extension has no ' || v.form || '.'
      from (values ('PART-200-T', 'PART-200-T filed', 'PART-200-T filing fee'), ('CBT-206', 'CBT-206 filed', 'CBT-206 nonresident tax')) v(form, prior_type, line_type)
     where exists (select 1 from prior_year_amounts a where a.entity_id = f.entity_id and a.tax_year = f.tax_year - 1 and a.department = 'NJ' and a.tax_type = v.prior_type and a.amount = 1)
       and not exists (select 1 from payment_lines pl where pl.filing_id = f.id and pl.department = 'NJ' and pl.tax_type = v.line_type and pl.amount > 0);
    -- b) NJ PART-200-T below last year's filing fee
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'py_nj_fee_low',
           'NJ PART-200-T: ' || to_char(pl.amount, 'FM$999,999,990') || ' this year, less than last year''s (' || (f.tax_year - 1) || ') NJ-1065 filing fee of ' || to_char(a.amount, 'FM$999,999,990') || '.'
      from payment_lines pl join prior_year_amounts a on a.entity_id = f.entity_id and a.tax_year = f.tax_year - 1 and a.department = 'NJ' and a.tax_type = 'Filing fee'
     where pl.filing_id = f.id and pl.department = 'NJ' and pl.tax_type = 'PART-200-T filing fee' and pl.amount > 0 and pl.amount < a.amount;
    -- c) NY IT-204-LL fee with the extension (IT-370-PF) below last year's fee
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'py_ny_llc_fee_low',
           'NY IT-204-LL fee with the extension (IT-370-PF): ' || coalesce(to_char(pl.amount, 'FM$999,999,990'), 'none') || ' this year, less than last year''s (' || (f.tax_year - 1) || ') fee of ' || to_char(a.amount, 'FM$999,999,990') || '.'
      from prior_year_amounts a
      left join payment_lines pl on pl.filing_id = f.id and pl.department = 'NYS' and pl.tax_type = 'IT-204-LL fee' and pl.direction = 'due'
     where a.entity_id = f.entity_id and a.tax_year = f.tax_year - 1 and a.department = 'NYS' and a.tax_type = 'IT-204-LL fee' and a.amount > 0
       and coalesce(pl.amount, 0) < a.amount;
  end if;

  -- Fix in UT requests for boxes that no longer have a check are done$n$);
  execute s;
end $d$;
