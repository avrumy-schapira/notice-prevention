-- 0042: date in the past is checked on every pull (before the email too), and a date the client
-- agreed to that has passed can't be changed back, so the flag says so.
do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); begin
  if md5(s) <> '0ed92c522da8b6f3110675eb232f5943' then raise exception 'pull_apply differs from 0041'; end if;
  s := replace(s, $o1$    -- payment date in the past
    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'date_past', line_name(pl.department, pl.tax_type) || ': payment date ' || to_char(pl.payment_date, 'MM/DD/YY') || ' is before today.'
      from payment_lines pl where pl.filing_id = f.id and pl.direction = 'due' and pl.payment_date < current_date
       and pl.method = 'efw' and not pl.date_from_due and not (pl.response = 'modified' and pl.new_method in ('credit_card', 'check')); -- 0026
  end if;
$o1$, $n1$  end if;
  -- payment date in the past: any pull, so a past date never goes out in the email
  insert into flags (filing_id, payment_line_id, check_code, message)
  select f.id, pl.id, 'date_past', line_name(pl.department, pl.tax_type) || ': payment date ' || to_char(pl.payment_date, 'MM/DD/YY') || ' is before today.'
    from payment_lines pl where pl.filing_id = f.id and pl.direction = 'due' and pl.payment_date < current_date
     and pl.method = 'efw' and not pl.date_from_due and not (pl.response = 'modified' and pl.new_method in ('credit_card', 'check'));
$n1$);
  s := replace(s, $o2$', the client agreed to ' || coalesce(to_char(pl.sent_payment_date, 'MM/DD/YY'), 'blank') || '.'$o2$, $n2$', the client agreed to ' || coalesce(to_char(pl.sent_payment_date, 'MM/DD/YY'), 'blank') ||
           case when pl.sent_payment_date < current_date then ', which has passed.' else '.' end$n2$);
  execute s;
end $d$;
update check_settings set description = 'Any pull: a direct debit date is before today.' where code = 'date_past';
