-- 0044: an approved or skipped check goes away on the next pull once it no longer applies
-- (date or amount changed again, payment gone). Activity keeps the record.
do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); begin
  if md5(s) <> '593a4c2ea28ef472630793745530f172' then raise exception 'pull_apply differs from 0043'; end if;
  if position($o0$  diag record; last_bank text; lbl text; from_due boolean; orig_due date;
$o0$ in s) = 0 then raise exception 'part 0 not found'; end if;
  s := replace(s, $o0$  diag record; last_bank text; lbl text; from_due boolean; orig_due date;
$o0$, $n0$  diag record; last_bank text; lbl text; from_due boolean; orig_due date; kept jsonb;
$n0$);
  if position($o1$  delete from flags where filing_id = f.id and status = 'open';
$o1$ in s) = 0 then raise exception 'part 1 not found'; end if;
  s := replace(s, $o1$  delete from flags where filing_id = f.id and status = 'open';
$o1$, $n1$  -- approved / skipped checks are decided again: one stays only if the same check comes back with the same message
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into kept from flags x where x.filing_id = f.id and x.status = 'approved';
  delete from flags where filing_id = f.id;
$n1$);
  if position($o2$  perform sync_bank_state(f.id);
$o2$ in s) = 0 then raise exception 'part 2 not found'; end if;
  s := replace(s, $o2$  perform sync_bank_state(f.id);
$o2$, $n2$  perform sync_bank_state(f.id);
  update flags fl set status = 'approved', preparer_name = k.preparer_name, approved_by = k.approved_by, approved_at = k.approved_at
    from jsonb_populate_recordset(null::flags, kept) k
   where fl.filing_id = f.id and fl.status = 'open' and fl.check_code = k.check_code
     and fl.payment_line_id is not distinct from k.payment_line_id
     and replace(fl.message, ', which has passed.', '.') = replace(k.message, ', which has passed.', '.');
$n2$);
  execute s;
end $d$;
