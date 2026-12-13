-- 0076: 1065 / 1120 / 1120-S return pulls bring result.safeHarbor with the prior-year file's column names.
-- Saved as that tax year's amounts (same departments / tax types as the 2025 data-mining loads), then next year's plans are checked
-- (plan_safe_harbor_check: the same "raise the plan" check as 1040).
do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); o text; begin
  if md5(s) <> '817ebeb64dabbe3cf13bdb6f39498fd9' then raise exception 'pull_apply differs'; end if;
  o := $o$    perform plan_safe_harbor_check(f.entity_id, f.tax_year);
  end if;
  -- move the filing to the right step (only before the email goes out)$o$;
  if position(o in s) = 0 then raise exception 'anchor'; end if;
  s := replace(s, o, $n$    perform plan_safe_harbor_check(f.entity_id, f.tax_year);
  end if;
  -- this year's amounts (1065 / 1120 / 1120-S return): next year's payment plans are checked against them
  if j.return_type in ('1065', '1120', '1120-S') and j.stage = 'return' and jsonb_typeof(res->'safeHarbor') = 'object' then
    insert into prior_year_amounts (entity_id, tax_year, department, tax_type, amount, source)
    select f.entity_id, f.tax_year, v.d, v.t, (res->'safeHarbor'->>v.k)::numeric, 'UltraTax pull'
      from (values ('1065', 'NYC', 'UBT tax', 'nyc_ubt_tax'), ('1065', 'NYC', 'Extension payment', 'nyc_ext_paid'), ('1065', 'NYS', 'IT-204-LL fee', 'ny_llc_fee'),
                   ('1065', 'NJ', 'Filing fee', 'nj_filing_fee'), ('1065', 'NJ', 'CBT-1065 tax', 'nj_cbt_tax'), ('1065', 'NJ', 'CBT-206 paid', 'nj_cbt206_paid'),
                   ('1065', 'NJ', 'Nonresident partners', 'nj_nonres_partners'),
                   ('corp', 'NYS', 'Total tax', 'ny_tax'), ('corp', 'NYC', 'Total tax', 'nyc_tax'), ('corp', 'NYS', 'Extension payment', 'ny_ext_paid'),
                   ('corp', 'NYC', 'Extension payment', 'nyc_ext_paid'), ('corp', 'NJ', 'Total tax', 'nj_tax')) v(rt, d, t, k)
     where v.rt = case when j.return_type = '1065' then '1065' else 'corp' end
       and res->'safeHarbor'->>v.k ~ '^-?[0-9]+(\.[0-9]+)?$'
    on conflict (entity_id, tax_year, department, tax_type) do update set amount = excluded.amount, source = excluded.source;
    -- 1120 / 1120-S: the return type, when the site doesn't have one yet
    update entities set return_type = case res->'safeHarbor'->>'return_type' when '1120S' then '1120-S' else res->'safeHarbor'->>'return_type' end
     where id = f.entity_id and return_type is null and res->'safeHarbor'->>'return_type' in ('1120', '1120S', '1120-S');
    perform plan_safe_harbor_check(f.entity_id, f.tax_year);
  end if;
  -- move the filing to the right step (only before the email goes out)$n$);
  execute s;
end $d$;
