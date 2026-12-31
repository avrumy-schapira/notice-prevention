-- 0109: 1065 plan department 'NJ NR' = NJ nonresident tax (nonresident partner tax, NJ-CBT-1065).
--  Quarterly 25% installments: Apr 15, Jun 15, Sep 15, Jan 15 (schedule 'individual'; NJ TB-55).
--  Minimum = last year's NJ 'CBT-1065 tax' (prior_year_amounts).
do $d$ declare s text; o text; begin
  s := pg_get_functiondef('plan_min_from(uuid,text,int,boolean)'::regprocedure);
  o := $o$when p_department in ('NJ', 'NJ CBT') then 'NJ'$o$;
  if position(o in s) = 0 then raise exception 'anchor 1'; end if;
  s := replace(s, o, $n$when p_department in ('NJ', 'NJ CBT', 'NJ NR') then 'NJ'$n$);
  o := $o$case when p_department = 'NYC UBT' then 'UBT tax' else 'Total tax' end tt$o$;
  if position(o in s) = 0 then raise exception 'anchor 2'; end if;
  s := replace(s, o, $n$case when p_department = 'NYC UBT' then 'UBT tax' when p_department = 'NJ NR' then 'CBT-1065 tax' else 'Total tax' end tt$n$);
  execute s;

  s := pg_get_functiondef('plan_safe_harbor_check(uuid,int)'::regprocedure);
  o := $o$'NJ CBT', 'NYC UBT')$o$;
  if position(o in s) = 0 then raise exception 'anchor 3'; end if;
  s := replace(s, o, $n$'NJ CBT', 'NYC UBT', 'NJ NR')$n$);
  execute s;
end $d$;
