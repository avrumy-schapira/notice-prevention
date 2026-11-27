-- 0010: agent secret set from the agent PC as a hash (nobody sees the secret)
-- Stored format: lowercase hex SHA-256 of the UTF-8 secret (64 chars). bcrypt hashes from agent_new_secret() still work.

create or replace function agent_check(p_secret text) returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select coalesce((
    select case
             when secret_hash ~ '^[0-9a-f]{64}$'
               then encode(extensions.digest(convert_to(coalesce(p_secret, ''), 'UTF8'), 'sha256'), 'hex') = secret_hash
             when secret_hash like '$2%'
               then extensions.crypt(coalesce(p_secret, ''), secret_hash) = secret_hash
             else false
           end
      from agent_state where id = 1), false)
$$;

create or replace function agent_set_secret_hash(p_hash text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if p_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Expected lowercase hex SHA-256 (64 characters 0-9 a-f)';
  end if;
  update agent_state set secret_hash = p_hash where id = 1;
  return 'Agent secret updated';
end $$;

revoke all on function agent_check(text) from public, anon, authenticated;
revoke all on function agent_set_secret_hash(text) from public, anon, authenticated;
