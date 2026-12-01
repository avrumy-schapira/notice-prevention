-- 0051: once an Enter in UltraTax has run with the Fix in UT items, the next pull decides:
-- fixed → the check is gone; still there → the request is cleared and the check is open again (Fix in UT can be pressed again).
do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); begin
  if md5(s) <> 'a31fc5678647bc764674c09dbfebd62c' then raise exception 'pull_apply differs'; end if;
  if position($o$  delete from box_fix_requests bfr where bfr.filing_id = f.id
$o$ in s) = 0 then raise exception 'anchor'; end if;
  s := replace(s, $o$  delete from box_fix_requests bfr where bfr.filing_id = f.id
$o$, $n$  -- Fix in UT items already sent by an Enter in UltraTax that finished before this pull: this pull decides (no longer pending)
  update payment_lines set efw_on_requested_at = null, efw_on_requested_by = null, date_fix_requested_at = null, date_fix_requested_by = null
   where filing_id = f.id and (efw_on_requested_at is not null or date_fix_requested_at is not null)
     and greatest(coalesce(efw_on_requested_at, '-infinity'), coalesce(date_fix_requested_at, '-infinity'))
         < (select max(aj.created_at) from agent_jobs aj where aj.filing_id = f.id and aj.kind = 'enter_ultratax'
             and aj.status in ('done', 'error') and aj.finished_at <= j.created_at);
  delete from box_fix_requests bfr where bfr.filing_id = f.id
     and bfr.requested_at < (select max(aj.created_at) from agent_jobs aj where aj.filing_id = f.id and aj.kind = 'enter_ultratax'
                              and aj.status in ('done', 'error') and aj.finished_at <= j.created_at);
  delete from box_fix_requests bfr where bfr.filing_id = f.id
$n$);
  execute s;
end $d$;
