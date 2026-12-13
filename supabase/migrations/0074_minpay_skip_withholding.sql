-- 0074: minimum-payment checks
--  * a department missing from res->'minPay' is skipped (the agent couldn't read it), not counted as $0
--  * withholding (minPay.<dept>.withholding, sent for 1040 NJ) counts in both the 100% and the NJ 80% tests:
--    withholding + estimates + overpayment + extension payment
do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); o text; begin
  if md5(s) <> 'cf5f5447df021a37c4b754b9beb31e9f' then raise exception 'pull_apply differs'; end if;

  -- 100% check: withholding + skip a missing department
  o := $o$           m.dept || ' minimum payment: estimates ' || fmt_money(m.est) || ' + overpayment applied ' || fmt_money(m.ovp) || ' + extension ' || fmt_money(m.ext) ||
           ' = ' || fmt_money(m.est + m.ovp + m.ext) || ', less than last year''s (' || (f.tax_year - 1) || ') ' || m.what || ' of ' || fmt_money(m.py) ||
           '. Short ' || fmt_money(m.py - (m.est + m.ovp + m.ext)) || '.'
      from (select v.dept, v.what, v.ord, py.amt py,
                   coalesce(pr_num(res->'minPay'->v.dept->>'estimates'), 0) est,$o$;
  if position(o in s) = 0 then raise exception 'anchor 1'; end if;
  s := replace(s, o, $n$           m.dept || ' minimum payment: ' || case when m.wh > 0 then 'withholding ' || fmt_money(m.wh) || ' + ' else '' end ||
           'estimates ' || fmt_money(m.est) || ' + overpayment applied ' || fmt_money(m.ovp) || ' + extension ' || fmt_money(m.ext) ||
           ' = ' || fmt_money(m.wh + m.est + m.ovp + m.ext) || ', less than last year''s (' || (f.tax_year - 1) || ') ' || m.what || ' of ' || fmt_money(m.py) ||
           '. Short ' || fmt_money(m.py - (m.wh + m.est + m.ovp + m.ext)) || '.'
      from (select v.dept, v.what, v.ord, py.amt py,
                   coalesce(pr_num(res->'minPay'->v.dept->>'withholding'), 0) wh,
                   coalesce(pr_num(res->'minPay'->v.dept->>'estimates'), 0) est,$n$);
  o := $o$             where j.return_type = any(v.rts)) m
     where m.py > 0 and m.est + m.ovp + m.ext < m.py$o$;
  if position(o in s) = 0 then raise exception 'anchor 2'; end if;
  s := replace(s, o, $n$             where j.return_type = any(v.rts) and jsonb_typeof(res->'minPay'->v.dept) = 'object') m
     where m.py > 0 and m.wh + m.est + m.ovp + m.ext < m.py$n$);

  -- NJ 80%: withholding
  o := $o$                  else 'NJ 80% (NJ-630): estimates ' || fmt_money(nn.est) || ' + overpayment applied ' || fmt_money(nn.ovp) || ' + extension ' || fmt_money(nn.ext) ||
                       ' = ' || fmt_money(nn.est + nn.ovp + nn.ext) || ', less than 80% of the NJ-630 estimated tax of ' || fmt_money(nn.e630) ||
                       ' (' || fmt_money(ceil(nn.e630 * 0.8)) || '). Short ' || fmt_money(ceil(nn.e630 * 0.8) - (nn.est + nn.ovp + nn.ext)) || '.' end
        from (select pr_num(res->'minPay'->'NJ'->>'nj630') e630,$o$;
  if position(o in s) = 0 then raise exception 'anchor 3'; end if;
  s := replace(s, o, $n$                  else 'NJ 80% (NJ-630): withholding ' || fmt_money(nn.wh) || ' + estimates ' || fmt_money(nn.est) || ' + overpayment applied ' || fmt_money(nn.ovp) ||
                       ' + extension ' || fmt_money(nn.ext) || ' = ' || fmt_money(nn.wh + nn.est + nn.ovp + nn.ext) || ', less than 80% of the NJ-630 estimated tax of ' || fmt_money(nn.e630) ||
                       ' (' || fmt_money(ceil(nn.e630 * 0.8)) || '). Short ' || fmt_money(ceil(nn.e630 * 0.8) - (nn.wh + nn.est + nn.ovp + nn.ext)) || '.' end
        from (select pr_num(res->'minPay'->'NJ'->>'nj630') e630,
                     coalesce(pr_num(res->'minPay'->'NJ'->>'withholding'), 0) wh,$n$);
  o := $o$       where coalesce(nn.e630, 0) <= 0 or nn.est + nn.ovp + nn.ext < ceil(nn.e630 * 0.8);$o$;
  if position(o in s) = 0 then raise exception 'anchor 4'; end if;
  s := replace(s, o, $n$       where coalesce(nn.e630, 0) <= 0 or nn.wh + nn.est + nn.ovp + nn.ext < ceil(nn.e630 * 0.8);$n$);
  o := $o$    if j.return_type = '1040' and res->'minPay' ? 'NJ' then$o$;
  if position(o in s) = 0 then raise exception 'anchor 5'; end if;
  s := replace(s, o, $n$    if j.return_type = '1040' and jsonb_typeof(res->'minPay'->'NJ') = 'object' then$n$);
  execute s;
end $d$;
