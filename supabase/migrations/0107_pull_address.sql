-- Every pull also brings the client's current address from UltraTax (pull result key "clientAddress",
-- e.g. "12 MAIN ST Apt. 3-B\nBROOKLYN, NY  11230"). It updates Bank & info only, nothing on the filing.
create or replace function pull_address(p_job bigint, p_result jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare a text := nullif(trim(regexp_replace(coalesce(p_result->>'clientAddress', ''), '[ \t]+', ' ', 'g')), '');
        ent uuid; old text;
begin
  if a is null then return; end if;
  select f.entity_id, e.address into ent, old from agent_jobs j join filings f on f.id = j.filing_id join entities e on e.id = f.entity_id where j.id = p_job;
  if ent is null or old is not distinct from a then return; end if;
  update entities set address = a, tax_info_at = now() where id = ent;
  insert into activity_log (entity_id, action, details) values (ent, 'address_updated', jsonb_build_object('from', old, 'to', a, 'source', 'UltraTax pull', 'job', p_job));
end $$;
revoke all on function pull_address(bigint, jsonb) from public, anon, authenticated;

do $do$
declare s text;
begin
  s := pg_get_functiondef('agent_finish_job(text,bigint,jsonb,text)'::regprocedure);
  if position('pull_address(' in s) > 0 then return; end if;
  if position('lines := pull_apply(j.id);' in s) = 0 then raise exception 'agent_finish_job anchor'; end if;
  execute replace(s, 'lines := pull_apply(j.id);', 'lines := pull_apply(j.id);
    perform pull_address(j.id, p_result);');
end $do$;
