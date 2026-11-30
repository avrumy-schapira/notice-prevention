-- 0024: Enter in UltraTax always sends the client's new bank (even if entered before); the agent only types fields that differ
do $do$
declare d text; n int;
begin
  d := pg_get_functiondef('new_bank_plan(uuid)'::regprocedure);
  n := (length(d) - length(replace(d, ' and entered_in_ultratax_at is null', ''))) / length(' and entered_in_ultratax_at is null')
     + (length(d) - length(replace(d, ' and pl.entered_in_ultratax_at is null', ''))) / length(' and pl.entered_in_ultratax_at is null');
  if n = 0 then raise exception 'new_bank_plan anchor missing'; end if;
  d := replace(replace(d, ' and pl.entered_in_ultratax_at is null', ''), ' and entered_in_ultratax_at is null', '');
  execute d;

  d := pg_get_functiondef('agent_finish_job(text, bigint, jsonb, text)'::regprocedure);
  if position($a$       where filing_id = j.filing_id and response = 'modified' and new_method = 'efw' and entered_in_ultratax_at is null;$a$ in d) = 0 then raise exception 'agent_finish_job anchor missing'; end if;
  d := replace(d, $a$       where filing_id = j.filing_id and response = 'modified' and new_method = 'efw' and entered_in_ultratax_at is null;$a$,
                  $a$       where filing_id = j.filing_id and response = 'modified' and new_method = 'efw';$a$);
  execute d;
end $do$;
