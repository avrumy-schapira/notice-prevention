-- 0043: a skipped date check stays skipped on later pulls, until the date changes again.
do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); begin
  if md5(s) <> '8f76feead729740fa7dc70520097a627' then raise exception 'pull_apply differs from 0042'; end if;
  if position($o$       and pl.payment_date is distinct from pl.sent_payment_date and pl.payment_date is not null and not pl.date_from_due and not (pl.response = 'modified' and pl.new_method in ('credit_card', 'check'));
$o$ in s) = 0 then raise exception 'final_date check not found'; end if;
  execute replace(s, $o$       and pl.payment_date is distinct from pl.sent_payment_date and pl.payment_date is not null and not pl.date_from_due and not (pl.response = 'modified' and pl.new_method in ('credit_card', 'check'));
$o$, $n$       and pl.payment_date is distinct from pl.sent_payment_date and pl.payment_date is not null and not pl.date_from_due and not (pl.response = 'modified' and pl.new_method in ('credit_card', 'check'))
       and not exists (select 1 from flags x where x.filing_id = f.id and x.payment_line_id = pl.id and x.check_code = 'final_date' and x.status = 'approved'
                         and x.message = line_name(pl.department, pl.tax_type) || ': payment date is ' || coalesce(to_char(pl.payment_date, 'MM/DD/YY'), 'blank') || ', the client agreed to ' || coalesce(to_char(pl.sent_payment_date, 'MM/DD/YY'), 'blank') ||
                                         case when pl.sent_payment_date < current_date then ', which has passed.' else '.' end);
$n$);
end $d$;
