-- 0026: payments the client will pay by credit card / check: only check is "electronic withdrawal is off".
-- Never flag a blank withdrawal date or a due date in the past.
do $do$
declare d text; cc text := $c$ and not (pl.response = 'modified' and pl.new_method in ('credit_card', 'check'))$c$;
begin
  d := pg_get_functiondef('pull_apply(bigint)'::regprocedure);
  if position('-- 0026' in d) > 0 then return; end if;

  if position($a$where pl.filing_id = f.id and pl.response <> 'waiting' and pl.sent_amount is not null and pl.amount is distinct from pl.sent_amount;$a$ in d) = 0 then raise exception 'anchor amount'; end if;
  d := replace(d, $a$where pl.filing_id = f.id and pl.response <> 'waiting' and pl.sent_amount is not null and pl.amount is distinct from pl.sent_amount;$a$,
                  $a$where pl.filing_id = f.id and pl.response <> 'waiting' and pl.sent_amount is not null and pl.amount is distinct from pl.sent_amount$a$ || cc || ';');

  if position($a$       and pl.payment_date is distinct from pl.sent_payment_date;$a$ in d) = 0 then raise exception 'anchor date'; end if;
  d := replace(d, $a$       and pl.payment_date is distinct from pl.sent_payment_date;$a$,
                  $a$       and pl.payment_date is distinct from pl.sent_payment_date and pl.payment_date is not null and not pl.date_from_due$a$ || cc || ';');

  if position($a$from payment_lines pl where pl.filing_id = f.id and pl.direction = 'due' and pl.payment_date < current_date;$a$ in d) = 0 then raise exception 'anchor past'; end if;
  d := replace(d, $a$from payment_lines pl where pl.filing_id = f.id and pl.direction = 'due' and pl.payment_date < current_date;$a$,
                  $a$from payment_lines pl where pl.filing_id = f.id and pl.direction = 'due' and pl.payment_date < current_date
       and pl.method = 'efw' and not pl.date_from_due$a$ || cc || '; -- 0026');
  execute d;
end $do$;
