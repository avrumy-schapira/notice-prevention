-- Link opened: our own staff opening a link still doesn't count, except on TEST clients (so it can be tested);
-- a link the client answered was opened, even if the open wasn't recorded
create or replace function portal_opened(p_token text) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if is_firm_user() and not exists (
    select 1 from client_links l join filings f on f.id = l.filing_id join entities e on e.id = f.entity_id
     where l.token = p_token and e.client_id ~ '^TEST[0-9A-Z]+$') then return; end if;
  update client_links set opened_at = coalesce(opened_at, now()), last_opened_at = now(), open_count = open_count + 1
   where token = p_token and cancelled_at is null;
end $$;
revoke all on function portal_opened(text) from public;
grant execute on function portal_opened(text) to anon, authenticated;
