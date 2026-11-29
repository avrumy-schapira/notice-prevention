-- 0015: agent enters into UltraTax: one enter_ultratax job on filing day (client's new bank, if any, + date filed)

alter table agent_jobs drop constraint if exists agent_jobs_kind_check;
alter table agent_jobs add constraint agent_jobs_kind_check check (kind in ('pull', 'final_pull', 'set_bank', 'set_date_filed', 'enter_ultratax'));
-- real bank numbers for a set_bank job: encrypted, only decrypted when the agent claims the job, cleared when it finishes
alter table agent_jobs add column if not exists payload_enc text;
alter table filings add column if not exists date_filed_departments text[];

-- site department -> UltraTax department
create or replace function ut_dept(d text) returns text language sql immutable as $$
  select case d when 'IRS' then 'US' when 'NYS' then 'NY' else d end
$$;

-- The client's NEW bank per UltraTax department: {"banks": real numbers, "masked": for the screen}. Empty when the client gave no new bank.
-- Lines where the client confirmed the bank already in UltraTax are never included.
create or replace function new_bank_plan(p_filing uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare r record; us_bank uuid; banks jsonb := '{}'::jsonb; masked jsonb := '{}'::jsonb;
begin
  select new_bank_id into us_bank from payment_lines
   where filing_id = p_filing and department = 'IRS' and response = 'modified' and new_method = 'efw' and entered_in_ultratax_at is null
   order by direction limit 1;
  for r in select distinct on (ut_dept(pl.department)) ut_dept(pl.department) d, pl.new_bank_id b,
                  bank_dec(pl.new_routing_enc) rt, bank_dec(pl.new_account_enc) ac, pl.new_account_type t, pl.new_last4 l4
             from payment_lines pl
            where pl.filing_id = p_filing and pl.response = 'modified' and pl.new_method = 'efw' and pl.entered_in_ultratax_at is null
            order by ut_dept(pl.department), pl.direction loop
    if r.rt is null or r.ac is null then raise exception 'The new bank for % is missing its numbers.', r.d; end if;
    if r.d <> 'US' and us_bank is not null and r.b = us_bank then
      banks := banks || jsonb_build_object(r.d, 'same');
      masked := masked || jsonb_build_object(r.d, 'Same as federal');
    else
      banks := banks || jsonb_build_object(r.d, jsonb_build_object('routing', r.rt, 'account', r.ac, 'type', case when r.t = 'savings' then '1' else '2' end));
      masked := masked || jsonb_build_object(r.d, initcap(coalesce(r.t, 'checking')) || ' ending ' || r.l4);
    end if;
  end loop;
  return jsonb_build_object('banks', banks, 'masked', masked);
end $$;
revoke all on function new_bank_plan(uuid) from public, anon, authenticated;

-- "Enter in UltraTax" (filing day): ONE job that enters the client's new bank (if any) and the date filed for these departments.
-- p_create = false returns what will be entered (masked) for the Proceed window.
create or replace function request_enter_ultratax(p_filing uuid, p_departments text[], p_create boolean default false) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare f filings; e entities; plan jsonb; pay jsonb; v_job bigint;
begin
  if coalesce(my_role()::text, '') <> 'admin' then raise exception 'Only the admin can do this.'; end if;
  select * into f from filings where filings.id = p_filing;
  select * into e from entities where entities.id = f.entity_id;
  plan := new_bank_plan(p_filing);
  if not p_create then return jsonb_build_object('banks', plan->'masked'); end if;
  if coalesce(cardinality(p_departments), 0) = 0 then raise exception 'Choose at least one department.'; end if;
  if e.client_id is null or e.client_id ~ ' - ' then raise exception 'This entity has no UltraTax client ID.'; end if;
  pay := jsonb_build_object('departments', to_jsonb(p_departments));
  insert into agent_jobs (filing_id, client_id, return_type, stage, kind, payload, payload_enc, created_by)
  values (f.id, e.client_id, e.return_type, f.stage, 'enter_ultratax',
          case when plan->'banks' = '{}'::jsonb then pay else pay || jsonb_build_object('banks', plan->'masked') end,
          case when plan->'banks' = '{}'::jsonb then null else bank_enc((pay || jsonb_build_object('banks', plan->'banks'))::text) end,
          auth.uid())
  returning agent_jobs.id into v_job;
  insert into activity_log (filing_id, entity_id, actor, action, details)
  values (f.id, f.entity_id, auth.uid(), 'ultratax_entry_requested',
          jsonb_build_object('departments', array_to_string(p_departments, ', '), 'new bank', case when plan->'banks' = '{}'::jsonb then 'no' else 'yes' end));
  return jsonb_build_object('job', v_job);
end $$;
revoke all on function request_enter_ultratax(uuid, text[], boolean) from public, anon;
grant execute on function request_enter_ultratax(uuid, text[], boolean) to authenticated;

-- claim: hand the agent the real bank numbers for set_bank
create or replace function agent_claim_job(p_secret text, p_machine text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare j agent_jobs;
begin
  if not agent_check(p_secret) then raise exception 'agent not authorized' using errcode = '28000'; end if;
  update agent_state set last_seen = now(), machine = p_machine where id = 1;
  -- a job stuck in running for 5 minutes goes back to the queue
  update agent_jobs set status = 'waiting', started_at = null, agent_machine = null
   where status = 'running' and started_at < now() - interval '5 minutes';
  select * into j from agent_jobs where status = 'waiting' order by created_at limit 1 for update skip locked;
  if not found then return null; end if;
  update agent_jobs set status = 'running', started_at = now(), agent_machine = p_machine where agent_jobs.id = j.id;
  return jsonb_build_object('job_id', j.id, 'filing_id', j.filing_id, 'client_id', j.client_id, 'return_type', j.return_type,
                            'stage', j.stage, 'kind', j.kind,
                            'payload', case when j.payload_enc is not null then bank_dec(j.payload_enc)::jsonb else j.payload end,
                            'created_at', j.created_at);
end $$;
revoke all on function agent_claim_job(text, text) from public;
grant execute on function agent_claim_job(text, text) to anon, authenticated;

-- finish: pulls as before; entry jobs store the (masked) result and update the filing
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
    if not failed and j.kind in ('set_date_filed', 'enter_ultratax') then
      select array(select jsonb_array_elements_text(j.payload->'departments')) into deps;
      update filings set status = 'filed', filed_at = now(), filed_by = j.created_by, client_link_expires_at = now(),
             date_return_filed = current_date, date_filed_departments = deps
       where id = j.filing_id;
      update client_links set expires_at = now() where filing_id = j.filing_id and used_at is null;
    end if;
    insert into activity_log (filing_id, actor, action, details)
    values (j.filing_id, j.created_by,
            case when failed then 'ultratax_entry_failed' when j.kind = 'set_bank' then 'bank_entered_in_ultratax' else 'entered_in_ultratax_marked_filed' end,
            case when failed then jsonb_build_object('job', j.id, 'error', left(coalesce(p_error, p_result->>'error', ''), 300))
                 else jsonb_build_object('job', j.id, 'fields changed', jsonb_array_length(coalesce(p_result->'changed', '[]'::jsonb))) end);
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
