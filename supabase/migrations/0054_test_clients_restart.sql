-- 0054: test clients TEST1041 (1041) and TEST1120 (1120), and "Restart test" for TEST clients only.

insert into entities (name, client_id, return_type, assigned_preparer, client_group_id)
select v.name, v.cid, v.rt, e.assigned_preparer, e.client_group_id
  from (values ('Test Trust', 'TEST1041', '1041'), ('Test Corporation Inc', 'TEST1120', '1120')) v(name, cid, rt)
  join entities e on e.client_id = 'TEST1065'
 where not exists (select 1 from entities x where x.client_id = v.cid);
insert into filings (entity_id, tax_year, stage)
select e.id, 2025, 'extension' from entities e
 where e.client_id in ('TEST1041', 'TEST1120')
   and not exists (select 1 from filings f where f.entity_id = e.id and f.tax_year = 2025 and f.stage = 'extension');

-- Restart test: everything the site has for this filing goes back to Not started (UltraTax is not touched).
-- Only client IDs like TEST1065 (no suffix), never a real client.
create or replace function reset_test_filing(p_filing uuid) returns void
language plpgsql security definer set search_path = public as $$
declare cid text;
begin
  if coalesce(my_role()::text, '') <> 'admin' then raise exception 'Only the admin can do this.'; end if;
  select e.client_id into cid from filings f join entities e on e.id = f.entity_id where f.id = p_filing;
  if cid is null or cid !~ '^TEST[0-9A-Z]+$' then raise exception 'Only test clients can be restarted.'; end if;
  if exists (select 1 from agent_jobs where filing_id = p_filing and status in ('waiting', 'running')) then
    raise exception 'A job for this return is still running. Wait for it to finish.';
  end if;
  delete from flags where filing_id = p_filing;
  delete from box_fix_requests where filing_id = p_filing;
  delete from payment_lines where filing_id = p_filing;
  delete from client_links where filing_id = p_filing;
  delete from email_log where filing_id = p_filing;
  delete from filing_banks where filing_id = p_filing;
  delete from filing_other_states where filing_id = p_filing;
  delete from agent_jobs where filing_id = p_filing;
  delete from activity_log where filing_id = p_filing;
  update filings set status = 'not_started', last_pull_at = null, diagnostics = null, date_return_filed = null,
         email_sent_at = null, email_sent_by = null, client_link_token = null, client_link_expires_at = null,
         client_responded_at = null, final_pull_at = null, filed_at = null, filed_by = null, states_filed = null,
         last_job_id = null, date_filed_departments = null, ultratax_entered_at = null
   where id = p_filing;
  insert into activity_log (filing_id, actor, action, details) values (p_filing, auth.uid(), 'test_restarted', '{}'::jsonb);
end $$;
revoke all on function reset_test_filing(uuid) from public, anon;
grant execute on function reset_test_filing(uuid) to authenticated;
