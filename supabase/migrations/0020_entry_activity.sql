-- 0020: full UltraTax entry result goes to Activity (the page only shows 'Entered in UltraTax')
create or replace function agent_finish_job(p_secret text, p_job_id bigint, p_result jsonb, p_error text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  j agent_jobs; m jsonb; lines int := 0; ent uuid; bk record; deps text[];
  failed boolean := p_error is not null or coalesce(p_result->>'status', '') = 'error' or coalesce(p_result->>'ok', 'true') = 'false';
begin
  if not agent_check(p_secret) then raise exception 'agent not authorized' using errcode = '28000'; end if;
  update agent_state set last_seen = now() where id = 1;
  select * into j from agent_jobs where id = p_job_id for update;
  if not found then raise exception 'job % not found', p_job_id; end if;
  if j.status <> 'running' then raise exception 'job % is %, not running', p_job_id, j.status; end if;

  if j.kind in ('set_bank', 'set_date_filed', 'enter_ultratax') then
    update agent_jobs set status = case when failed then 'error' else 'done' end, finished_at = now(), payload_enc = null,
           result = pull_mask(p_result)->'masked',
           error = case when failed then coalesce(p_error, p_result->>'error', 'UltraTax entry stopped') end
     where id = j.id;
    if not failed and (j.kind = 'set_bank' or j.payload ? 'banks') then
      update payment_lines set entered_in_ultratax_at = now()
       where filing_id = j.filing_id and response = 'modified' and new_method = 'efw' and entered_in_ultratax_at is null;
    end if;
    -- entering does not mark the return filed: the admin presses "Mark as filed" after filing
    if not failed and j.kind in ('set_date_filed', 'enter_ultratax') then
      select array(select jsonb_array_elements_text(j.payload->'departments')) into deps;
      update filings set ultratax_entered_at = now(), date_return_filed = current_date, date_filed_departments = deps
       where id = j.filing_id;
    end if;
    insert into activity_log (filing_id, actor, action, details)
    values (j.filing_id, j.created_by,
            case when failed then 'ultratax_entry_failed' when j.kind = 'set_bank' then 'bank_entered_in_ultratax' else 'entered_in_ultratax' end,
            case when failed then jsonb_build_object('job', j.id, 'error', left(coalesce(p_error, p_result->>'error', ''), 300))
                 else jsonb_build_object('job', j.id,
                        'changed', coalesce((select string_agg((c->>'field') || ' ' || coalesce(nullif(c->>'from', ''), '(blank)') || ' → ' || coalesce(nullif(c->>'to', ''), '(blank)'), '; ')
                                               from jsonb_array_elements(coalesce(pull_mask(p_result)->'masked'->'changed', '[]'::jsonb)) c), 'nothing'),
                        'skipped', (select string_agg(x, ', ') from jsonb_array_elements_text(coalesce(p_result->'skipped', '[]'::jsonb)) x)) end);
    return jsonb_build_object('ok', true, 'job_id', j.id, 'status', case when failed then 'error' else 'done' end);
  end if;

  m := pull_mask(p_result);
  update agent_jobs set status = case when failed then 'error' else 'done' end, finished_at = now(),
         result = m->'masked', error = case when failed then coalesce(p_error, p_result->>'error', 'error') end
   where id = j.id;

  if not failed then
    delete from filing_banks where filing_id = j.filing_id;
    insert into filing_banks (filing_id, department, screen, screen_no, unit, routing_enc, account_enc, account_type, last4)
    select j.filing_id, b->>'dept', b->>'screen', nullif(b->>'screenNo', '')::int, coalesce(nullif(b->>'unit', '')::int, 1),
           bank_enc(b->>'routing'), bank_enc(b->>'account'),
           case b->>'type' when '1' then 'savings' when '2' then 'checking' when '3' then 'ira' else b->>'type' end,
           right(b->>'account', 4)
      from jsonb_each(m->'banks') as e(k, b)
     where coalesce(b->>'routing', '') <> '' or coalesce(b->>'account', '') <> ''
    on conflict (filing_id, department, screen_no, unit) do nothing;

    select entity_id into ent from filings where id = j.filing_id;
    for bk in select v->>'routing' r, v->>'account' a, case v->>'type' when '1' then 'savings' else 'checking' end t
               from jsonb_each(m->'banks') e(k, v) loop
      if valid_routing(bk.r) and coalesce(bk.a, '') ~ '^[0-9]{4,17}$' then perform upsert_bank(ent, bk.r, bk.a, bk.t, 'ultratax'); end if;
    end loop;

    update filings set
      last_pull_at = now(),
      final_pull_at = case when j.kind = 'final_pull' then now() else final_pull_at end,
      states_filed = (select array_agg(x) from jsonb_array_elements_text(coalesce(p_result->'statesFiled', '[]'::jsonb)) x),
      last_job_id = j.id
     where id = j.filing_id;
    lines := pull_apply(j.id);
    insert into activity_log (filing_id, actor, action, details)
    values (j.filing_id, j.created_by, case when j.kind = 'final_pull' then 'final_pull_done' else 'pull_done' end,
            jsonb_build_object('job', j.id, 'payment lines', lines));
  else
    insert into activity_log (filing_id, actor, action, details)
    values (j.filing_id, j.created_by, 'pull_failed', jsonb_build_object('job', j.id, 'error', left(coalesce(p_error, p_result->>'error'), 300)));
  end if;
  return jsonb_build_object('ok', true, 'job_id', j.id, 'status', case when failed then 'error' else 'done' end);
end $$;
revoke all on function agent_finish_job(text, bigint, jsonb, text) from public;
grant execute on function agent_finish_job(text, bigint, jsonb, text) to anon, authenticated;
