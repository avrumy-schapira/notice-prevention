-- 0059: TEST clients only: the admin can create an extension or a return for a year (no Karbon needed)
create or replace function create_test_filing(p_entity uuid, p_year int, p_stage text) returns uuid
language plpgsql security definer set search_path = public as $$
declare e entities; fid uuid;
begin
  if my_role() is distinct from 'admin' then raise exception 'Only the admin can do this.'; end if;
  select * into e from entities where id = p_entity;
  if not found or coalesce(e.client_id, '') !~ '^TEST[0-9A-Z]+$' then raise exception 'Only for TEST clients.'; end if;
  if p_stage not in ('extension', 'return') then raise exception 'Bad stage'; end if;
  select id into fid from filings where entity_id = p_entity and tax_year = p_year and stage = p_stage;
  if fid is not null then return fid; end if;
  insert into filings (entity_id, tax_year, stage) values (p_entity, p_year, p_stage) returning id into fid;
  insert into activity_log (filing_id, entity_id, actor, action, details) values (fid, p_entity, auth.uid(), 'test_filing_created', jsonb_build_object('stage', p_stage, 'year', p_year));
  return fid;
end $$;
revoke all on function create_test_filing(uuid, int, text) from public, anon;
grant execute on function create_test_filing(uuid, int, text) to authenticated;
