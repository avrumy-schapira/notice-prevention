-- 0027: the 1040 NYC UBT bank screen (NYUBTBnk) is New York City, not New York State
update filing_banks set department = 'NYC' where screen ilike 'NYUBT%' and department <> 'NYC';
do $do$
declare d text;
begin
  d := pg_get_functiondef('agent_finish_job(text, bigint, jsonb, text)'::regprocedure);
  if position($a$case when b->>'screen' ilike 'NYUBT%'$a$ in d) > 0 then return; end if;
  if position($a$    select j.filing_id, b->>'dept', b->>'screen',$a$ in d) = 0 then raise exception 'agent_finish_job anchor missing'; end if;
  d := replace(d, $a$    select j.filing_id, b->>'dept', b->>'screen',$a$,
                  $a$    select j.filing_id, case when b->>'screen' ilike 'NYUBT%' then 'NYC' else b->>'dept' end, b->>'screen',$a$);
  execute d;
end $do$;
