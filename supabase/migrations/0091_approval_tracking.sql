-- Client approvals tracking: when the client opened the link, and who signed the DocuSign (each signer)
alter table client_links add column if not exists opened_at timestamptz;
alter table client_links add column if not exists last_opened_at timestamptz;
alter table client_links add column if not exists open_count int not null default 0;
alter table filings add column if not exists sign_signers jsonb;  -- [{ name, signed_at }] in signing order, kept by the ds function

-- the client page calls this when it opens; our own staff opening a link doesn't count
create or replace function portal_opened(p_token text) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if is_firm_user() then return; end if;
  update client_links set opened_at = coalesce(opened_at, now()), last_opened_at = now(), open_count = open_count + 1
   where token = p_token and cancelled_at is null;
end $$;
revoke all on function portal_opened(text) from public;
grant execute on function portal_opened(text) to anon, authenticated;
