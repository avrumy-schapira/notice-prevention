-- 0012: client email (Gmail), client links, client page answers

create table if not exists mail_senders (
  id                 uuid primary key default gen_random_uuid(),
  email              text not null unique,
  refresh_token_enc  text not null,
  connected_by       uuid references profiles(id),
  connected_at       timestamptz not null default now(),
  is_active          boolean not null default true
);
alter table mail_senders enable row level security;
drop policy if exists read_all on mail_senders;
create policy read_all on mail_senders for select using (is_firm_user());
grant select (id, email, connected_at, is_active) on mail_senders to authenticated;
grant all on mail_senders to service_role;

create table if not exists oauth_states (
  state       text primary key,
  user_id     uuid not null,
  created_at  timestamptz not null default now()
);
alter table oauth_states enable row level security;
grant all on oauth_states to service_role;

create table if not exists client_links (
  token       text primary key default encode(extensions.gen_random_bytes(24), 'hex'),
  filing_id   uuid not null references filings(id) on delete cascade,
  purpose     text not null check (purpose in ('review', 'paid_check')),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '30 days',
  used_at     timestamptz,
  test        boolean not null default false
);
alter table client_links enable row level security;
drop policy if exists read_all on client_links;
create policy read_all on client_links for select using (is_firm_user());
grant select on client_links to authenticated;
grant all on client_links to service_role;

create table if not exists email_log (
  id          bigint generated always as identity primary key,
  filing_id   uuid references filings(id) on delete cascade,
  kind        text not null,
  sent_to     text[] not null,
  subject     text not null,
  sender      text,
  sent_by     uuid references profiles(id),
  sent_at     timestamptz not null default now(),
  gmail_id    text,
  link_token  text,
  test        boolean not null default false
);
alter table email_log enable row level security;
drop policy if exists read_all on email_log;
create policy read_all on email_log for select using (is_firm_user());
grant select on email_log to authenticated;
grant all on email_log to service_role;
grant usage, select on all sequences in schema public to service_role;

---------------------------------------------------------------- client page (no login; the link token is the key)
create or replace function portal_get(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l client_links; f filings; e entities; st text; lines jsonb;
begin
  select * into l from client_links where token = p_token;
  if not found then return jsonb_build_object('state', 'not_found'); end if;
  select * into f from filings where id = l.filing_id;
  select * into e from entities where id = f.entity_id;
  st := case when f.status = 'filed' then 'filed' when l.used_at is not null then 'used' when l.expires_at < now() then 'expired' else 'open' end;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', pl.id, 'department', pl.department, 'tax_type', pl.tax_type, 'direction', pl.direction, 'amount', pl.amount,
           'method', pl.method, 'last4', pl.bank_last4, 'payment_date', pl.payment_date,
           'response', pl.response, 'new_method', pl.new_method, 'new_last4', pl.new_last4, 'paid', pl.client_paid_response)
         order by pl.direction, pl.department, pl.tax_type), '[]'::jsonb)
    into lines
    from payment_lines pl
   where pl.filing_id = f.id and (l.purpose = 'review' or (pl.direction = 'due' and pl.payment_status = 'pending'));
  return jsonb_build_object('state', st, 'purpose', l.purpose, 'client', e.name, 'tax_year', f.tax_year, 'stage', f.stage, 'lines', lines);
end $$;

-- answers = [{ "id": line, "action": "confirm"|"modify", "method": "efw"|"credit_card"|"check", "routing", "account", "account_type" }]
create or replace function portal_submit(p_token text, p_answers jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare l client_links; f filings; a jsonb; pl payment_lines; ach boolean := false; meth boolean := false; n int := 0;
begin
  select * into l from client_links where token = p_token for update;
  if not found or l.purpose <> 'review' then raise exception 'This link is not valid.'; end if;
  select * into f from filings where id = l.filing_id;
  if f.status = 'filed' then raise exception 'This return was already filed. Please call us.'; end if;
  if l.used_at is not null then raise exception 'These payments were already answered.'; end if;
  if l.expires_at < now() then raise exception 'This link has expired. Please call us.'; end if;

  for a in select * from jsonb_array_elements(p_answers) loop
    select * into pl from payment_lines where id = (a->>'id')::uuid and filing_id = f.id;
    if not found then raise exception 'Unknown payment.'; end if;
    if a->>'action' = 'confirm' then
      update payment_lines set response = 'confirmed', responded_at = now() where id = pl.id;
    elsif a->>'action' = 'modify' then
      if coalesce(a->>'method', 'efw') = 'efw' then
        if not valid_routing(a->>'routing') then raise exception 'The routing number for % is not valid.', pl.department; end if;
        if coalesce(a->>'account', '') !~ '^[0-9]{4,17}$' then raise exception 'The account number for % must be 4 to 17 digits.', pl.department; end if;
        update payment_lines set response = 'modified', responded_at = now(), new_method = 'efw',
               new_routing_enc = bank_enc(a->>'routing'), new_account_enc = bank_enc(a->>'account'),
               new_account_type = case when a->>'account_type' = 'savings' then 'savings' else 'checking' end, new_last4 = right(a->>'account', 4)
         where id = pl.id;
        insert into bank_accounts (entity_id, routing_enc, account_enc, account_type, last4, source)
        values (f.entity_id, bank_enc(a->>'routing'), bank_enc(a->>'account'), case when a->>'account_type' = 'savings' then 'savings' else 'checking' end,
                right(a->>'account', 4), 'client_modify');
        ach := true;
      elsif pl.direction = 'due' and a->>'method' in ('credit_card', 'check') then
        update payment_lines set response = 'modified', responded_at = now(), new_method = a->>'method' where id = pl.id;
        meth := true;
      else
        raise exception 'Unknown change for %.', pl.department;
      end if;
    else
      raise exception 'Every payment needs an answer.';
    end if;
    n := n + 1;
  end loop;
  if n < (select count(*) from payment_lines where filing_id = f.id) then raise exception 'Every payment needs an answer.'; end if;

  update client_links set used_at = now() where token = p_token;
  update filings set client_responded_at = now(),
         status = case when ach then 'client_modified_ach' when meth then 'client_modified_method' else 'client_confirmed' end::filing_status
   where id = f.id;
  insert into activity_log (filing_id, action, details)
  values (f.id, 'client_answered', jsonb_build_object('result', case when ach then 'new bank' when meth then 'new method' else 'confirmed' end, 'test', l.test));
  return jsonb_build_object('ok', true);
end $$;

-- answers = [{ "id": line, "paid": true|false }]
create or replace function portal_paid(p_token text, p_answers jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l client_links; a jsonb; notpaid int := 0;
begin
  select * into l from client_links where token = p_token for update;
  if not found or l.purpose <> 'paid_check' then raise exception 'This link is not valid.'; end if;
  if l.used_at is not null then raise exception 'Thank you, we already have your answer.'; end if;
  if l.expires_at < now() then raise exception 'This link has expired. Please call us.'; end if;
  for a in select * from jsonb_array_elements(p_answers) loop
    update payment_lines set client_paid_response = case when (a->>'paid')::boolean then 'paid' else 'not_paid' end,
           client_paid_at = now(), manual_payment_needed = not (a->>'paid')::boolean
     where id = (a->>'id')::uuid and filing_id = l.filing_id;
    if not (a->>'paid')::boolean then notpaid := notpaid + 1; end if;
  end loop;
  update client_links set used_at = now() where token = p_token;
  insert into activity_log (filing_id, action, details)
  values (l.filing_id, 'client_paid_answer', jsonb_build_object('not paid', notpaid, 'test', l.test));
  return jsonb_build_object('ok', true);
end $$;

revoke all on function portal_get(text) from public;
revoke all on function portal_submit(text, jsonb) from public;
revoke all on function portal_paid(text, jsonb) from public;
grant execute on function portal_get(text), portal_submit(text, jsonb), portal_paid(text, jsonb) to anon, authenticated;
grant execute on function valid_routing(text) to service_role;

-- used by the gmail-oauth function (service role only)
create or replace function mail_save_sender(p_email text, p_refresh text, p_user uuid) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  update mail_senders set is_active = false where email <> p_email;
  insert into mail_senders (email, refresh_token_enc, connected_by, is_active) values (p_email, bank_enc(p_refresh), p_user, true)
  on conflict (email) do update set refresh_token_enc = excluded.refresh_token_enc, connected_by = excluded.connected_by, connected_at = now(), is_active = true;
end $$;
create or replace function mail_sender_token() returns table (email text, refresh_token text)
language sql security definer set search_path = public, extensions as $$
  select email, bank_dec(refresh_token_enc) from mail_senders where is_active order by connected_at desc limit 1
$$;
revoke all on function mail_save_sender(text, text, uuid) from public, anon, authenticated;
revoke all on function mail_sender_token() from public, anon, authenticated;
grant execute on function mail_save_sender(text, text, uuid), mail_sender_token() to service_role;
