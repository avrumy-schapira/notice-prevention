-- 0108: 1065 NJ minimum payment, filing fee and nonresident partner tax checked separately
--  (separate extensions: PART-200-T and CBT-206; one can't cover the other)
--  minPay.NJFee {estimates, overpayment (prior-year installment), extension (AmountDueExt)} vs last year's NJ 'Filing fee'
--  minPay.NJNR  {estimates, overpayment, extension (CBTExtPmt)} vs last year's NJ 'CBT-1065 tax'
--  Without extension, the fallback is this pull's NJ payment line of that form only.
--  1040 / 1120 unchanged (minPay.<dept>).
do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); o text; begin
  if md5(s) <> '2f0a806fac8a06dcb8bde32ac7c0acca' then raise exception 'pull_apply differs'; end if;

  -- message: own wording for the two NJ 1065 forms
  o := $o$           m.dept || ' minimum payment: ' || case when m.wh > 0 then 'withholding ' || fmt_money(m.wh) || ' + ' else '' end ||$o$;
  if position(o in s) = 0 then raise exception 'anchor 1'; end if;
  s := replace(s, o, $n$           case when m.k = 'NJFee' then
             'NJ PART-200-T is ' || fmt_money(m.py - (m.wh + m.est + m.ovp + m.ext)) || ' short of last year''s (' || (f.tax_year - 1) || ') filing fee of ' || fmt_money(m.py) ||
             ': ' || case when m.est > 0 then 'estimates ' || fmt_money(m.est) || ' + ' else '' end ||
             'installment applied ' || fmt_money(m.ovp) || ' + extension ' || fmt_money(m.ext) || ' = ' || fmt_money(m.wh + m.est + m.ovp + m.ext) || '.'
           when m.k = 'NJNR' then
             'NJ CBT-206 is ' || fmt_money(m.py - (m.wh + m.est + m.ovp + m.ext)) || ' short of last year''s (' || (f.tax_year - 1) || ') nonresident partner tax of ' || fmt_money(m.py) ||
             ': estimates ' || fmt_money(m.est) || ' + overpayment applied ' || fmt_money(m.ovp) || ' + extension ' || fmt_money(m.ext) || ' = ' || fmt_money(m.wh + m.est + m.ovp + m.ext) || '.'
           else
           m.dept || ' minimum payment: ' || case when m.wh > 0 then 'withholding ' || fmt_money(m.wh) || ' + ' else '' end ||$n$);
  o := $o$           '. Short ' || fmt_money(m.py - (m.wh + m.est + m.ovp + m.ext)) || '.'
      from (select v.dept, v.what, v.ord, py.amt py,$o$;
  if position(o in s) = 0 then raise exception 'anchor 2'; end if;
  s := replace(s, o, $n$           '. Short ' || fmt_money(m.py - (m.wh + m.est + m.ovp + m.ext)) || '.' end
      from (select v.dept, v.k, v.what, v.ord, py.amt py,$n$);

  -- minPay key per row (v.k) instead of the department
  if position($o$res->'minPay'->v.dept$o$ in s) = 0 then raise exception 'anchor 3'; end if;
  s := replace(s, $o$res->'minPay'->v.dept$o$, $n$res->'minPay'->v.k$n$);

  -- extension fallback: only that form's payment line
  o := $o$pl.department = v.dept and pl.direction = 'due'$o$;
  if position(o in s) = 0 then raise exception 'anchor 4'; end if;
  s := replace(s, o, $n$pl.department = v.dept and (v.lt is null or pl.tax_type = v.lt) and pl.direction = 'due'$n$);

  -- rows
  o := $o$              from (values (1, '{1120,1120-S}'::text[], 'NYS', 'NYS tax', '{Total tax}'::text[]),
                           (2, '{1120,1120-S}', 'NYC', 'NYC tax', '{Total tax}'),
                           (3, '{1120,1120-S}', 'NJ', 'NJ tax', '{Total tax}'),
                           (2, '{1065}', 'NYC', 'NYC UBT tax', '{UBT tax}'),
                           (3, '{1065}', 'NJ', 'NJ filing fee + nonresident partner tax', '{Filing fee,CBT-1065 tax}'),
                           (3, '{1040}', 'NJ', 'NJ tax', '{Total tax}')) v(ord, rts, dept, what, types)$o$;
  if position(o in s) = 0 then raise exception 'anchor 5'; end if;
  s := replace(s, o, $n$              from (values (1, '{1120,1120-S}'::text[], 'NYS', 'NYS', 'NYS tax', '{Total tax}'::text[], null::text),
                           (2, '{1120,1120-S}', 'NYC', 'NYC', 'NYC tax', '{Total tax}', null),
                           (3, '{1120,1120-S}', 'NJ', 'NJ', 'NJ tax', '{Total tax}', null),
                           (2, '{1065}', 'NYC', 'NYC', 'NYC UBT tax', '{UBT tax}', null),
                           (3, '{1065}', 'NJ', 'NJFee', 'NJ filing fee', '{Filing fee}', 'PART-200-T filing fee'),
                           (4, '{1065}', 'NJ', 'NJNR', 'NJ nonresident partner tax', '{CBT-1065 tax}', 'CBT-206 nonresident tax'),
                           (3, '{1040}', 'NJ', 'NJ', 'NJ tax', '{Total tax}', null)) v(ord, rts, dept, k, what, types, lt)$n$);
  execute s;
end $d$;
