-- 0030: "client agreed to direct debit, but withdrawal is no longer set" (final_efw) gets the same two choices:
-- Preparer approved (stays approved at the next final pull) or Fix in UT (next Enter in UltraTax turns it on).
do $do$
declare d text;
begin
  d := pg_get_functiondef('request_efw_on(uuid, boolean)'::regprocedure);
  if position($a$fl.check_code <> 'not_efw'$a$ in d) > 0 then
    d := replace(d, $a$fl.check_code <> 'not_efw'$a$, $a$fl.check_code not in ('not_efw', 'final_efw')$a$);
    execute d;
  end if;
  d := pg_get_functiondef('pull_apply(bigint)'::regprocedure);
  if position('final_efw'' and x.status = ''approved''' in d) = 0 then
    if position($a$       and ((pl.response = 'modified' and pl.new_method = 'efw') or (pl.response = 'confirmed' and pl.sent_method = 'efw'));$a$ in d) = 0 then raise exception 'pull_apply anchor missing'; end if;
    d := replace(d, $a$       and ((pl.response = 'modified' and pl.new_method = 'efw') or (pl.response = 'confirmed' and pl.sent_method = 'efw'));$a$,
$a$       and ((pl.response = 'modified' and pl.new_method = 'efw') or (pl.response = 'confirmed' and pl.sent_method = 'efw'))
       and not exists (select 1 from flags x where x.filing_id = f.id and x.payment_line_id = pl.id and x.check_code = 'final_efw' and x.status = 'approved');$a$);
    execute d;
  end if;
end $do$;
