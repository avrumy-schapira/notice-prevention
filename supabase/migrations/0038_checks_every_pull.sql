-- 0038: every pull (Update and Final pull) runs every check; once the client answered, each payment is compared
-- with what the client confirmed. If the checks can't run, the job shows an error (never silent).
do $do$
declare d text;
begin
  d := pg_get_functiondef('pull_apply(bigint)'::regprocedure);
  if position($a$  if j.kind = 'final_pull' then$a$ in d) > 0 then
    -- comparisons with the client's answer: on every pull once the email went out (they only look at answered payments)
    d := replace(d, $a$  if j.kind = 'final_pull' then$a$, $a$  if f.email_sent_at is not null then$a$);
    -- "will not be withdrawn" is not repeated when the client agreed to direct debit (the comparison flags it)
    if position($a$   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw' and not pl.manual_entry
     and not (pl.response = 'modified'$a$ in d) = 0 then raise exception 'pull_apply anchor missing'; end if;
    d := replace(d, $a$   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw' and not pl.manual_entry
     and not (pl.response = 'modified'$a$, $a$   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw' and not pl.manual_entry
     and not ((pl.response = 'modified' and pl.new_method = 'efw') or (pl.response = 'confirmed' and pl.sent_method = 'efw'))
     and not (pl.response = 'modified'$a$);
    execute d;
  end if;

  -- the checks failing must show on the page: the job becomes an error, the pull's partial changes are undone
  d := pg_get_functiondef('agent_finish_job(text, bigint, jsonb, text)'::regprocedure);
  if position('checks could not run' in d) = 0 then
    if position($a$    lines := pull_apply(j.id);$a$ in d) = 0 then raise exception 'agent_finish_job anchor missing'; end if;
    d := replace(d, $a$    lines := pull_apply(j.id);$a$, $a$    begin
      lines := pull_apply(j.id);
    exception when others then
      update agent_jobs set status = 'error', error = 'The pull worked, but the checks could not run: ' || sqlerrm where id = j.id;
      insert into activity_log (filing_id, actor, action, details)
      values (j.filing_id, j.created_by, 'checks_failed', jsonb_build_object('error', left(sqlerrm, 300)));
      return jsonb_build_object('ok', true, 'job_id', j.id, 'status', 'error');
    end;$a$);
    execute d;
  end if;
end $do$;

-- 1040 extension: the payment suppress box on the ELF screen (field 14) was not read
update pull_rules set pay_suppress = array_append(pay_suppress, 'ELF:14')
 where department = 'IRS' and stage = 'extension' and '1040' = any(return_types) and not ('ELF:14' = any(pay_suppress));
