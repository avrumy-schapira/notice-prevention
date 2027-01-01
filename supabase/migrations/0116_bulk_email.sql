-- 0116: Bulk Email (a client group's review emails in batches)
--  filings.bulk_separate: the preparer / admin took this filing out of bulk (its own review email)
--  payment_lines.phone_confirmed_by/_at: the preparer confirmed the payments with the client on the phone
--  bulk_batches + bulk_batch_filings: each batch email; one client link (token 'b_…') opens every filing in it,
--    through a regular review link per filing (link_token) so confirming and signing use the same code as a single review
--  karbon_entity_status: each entity's latest tax work item in Karbon (for "Not ready")
alter table filings add column if not exists bulk_separate boolean not null default false;
alter table filings add column if not exists bulk_separate_by uuid references profiles(id);
alter table filings add column if not exists bulk_separate_at timestamptz;
alter table payment_lines add column if not exists phone_confirmed_by uuid references profiles(id);
alter table payment_lines add column if not exists phone_confirmed_at timestamptz;

create table if not exists bulk_batches (
  id bigserial primary key,
  group_id uuid not null references client_groups(id) on delete cascade,
  token text not null unique default ('b_' || encode(extensions.gen_random_bytes(24), 'hex')),
  signer_name text,
  sent_to text[] not null,
  cc text[] not null default '{}',
  subject text,
  sent_at timestamptz not null default now(),
  sent_by uuid references profiles(id),
  expires_at timestamptz not null,
  cancelled_at timestamptz,
  sender text, gmail_id text, thread_id text, message_id text,
  test boolean not null default false
);
create table if not exists bulk_batch_filings (
  batch_id bigint not null references bulk_batches(id) on delete cascade,
  filing_id uuid not null references filings(id) on delete cascade,
  link_token text,
  primary key (batch_id, filing_id)
);
alter table bulk_batches enable row level security;
alter table bulk_batch_filings enable row level security;
drop policy if exists read_all on bulk_batches;
create policy read_all on bulk_batches for select using (is_firm_user());
drop policy if exists read_all on bulk_batch_filings;
create policy read_all on bulk_batch_filings for select using (is_firm_user());
grant select on bulk_batches, bulk_batch_filings to authenticated;

create table if not exists karbon_entity_status (
  entity_id uuid primary key references entities(id) on delete cascade,
  tax_year int, work_type text, primary_status text, secondary_status text, title text, synced_at timestamptz not null default now()
);
alter table karbon_entity_status enable row level security;
drop policy if exists read_all on karbon_entity_status;
create policy read_all on karbon_entity_status for select using (is_firm_user());
grant select on karbon_entity_status to authenticated;

create or replace function karbon_set_status(p jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into karbon_entity_status (entity_id, tax_year, work_type, primary_status, secondary_status, title, synced_at)
  select e.id, nullif(x.value->>'year', '')::int, x.value->>'type', x.value->>'primary', x.value->>'secondary', x.value->>'title', now()
    from jsonb_each(p) x join entities e on e.karbon_key = x.key
  on conflict (entity_id) do update set tax_year = excluded.tax_year, work_type = excluded.work_type, primary_status = excluded.primary_status,
     secondary_status = excluded.secondary_status, title = excluded.title, synced_at = now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function karbon_set_status(jsonb) from public, anon, authenticated;
grant execute on function karbon_set_status(jsonb) to service_role;

-- Send separately / Back to bulk (any firm user)
create or replace function set_bulk_separate(p_filing uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_firm_user() then raise exception 'Sign in again.'; end if;
  update filings set bulk_separate = p_on, bulk_separate_by = case when p_on then auth.uid() end, bulk_separate_at = case when p_on then now() end where id = p_filing;
  insert into activity_log (filing_id, actor, action, details) values (p_filing, auth.uid(), case when p_on then 'bulk_separate' else 'bulk_back' end, '{}'::jsonb);
end $$;
revoke all on function set_bulk_separate(uuid, boolean) from public, anon;
grant execute on function set_bulk_separate(uuid, boolean) to authenticated;

-- the preparer confirmed the payments on the phone: every payment not answered yet is confirmed.
-- Already emailed (waiting on the client): the filing counts as answered, the open review link is closed.
create or replace function staff_confirm_payments(p_filing uuid) returns int
language plpgsql security definer set search_path = public as $$
declare f filings; n int;
begin
  if not is_firm_user() then raise exception 'Sign in again.'; end if;
  select * into f from filings where id = p_filing for update;
  if not found then raise exception 'Filing not found.'; end if;
  if f.status = 'filed' then raise exception 'This return was already filed.'; end if;
  update payment_lines set response = 'confirmed', responded_at = now(), phone_confirmed_by = auth.uid(), phone_confirmed_at = now()
   where filing_id = p_filing and coalesce(response, 'waiting') not in ('confirmed', 'modified');
  get diagnostics n = row_count;
  if f.status = 'emailed_waiting' and not exists (select 1 from payment_lines where filing_id = p_filing and coalesce(response, 'waiting') not in ('confirmed', 'modified')) then
    update filings set status = 'client_confirmed', client_responded_at = now() where id = p_filing;
    update client_links set used_at = now() where filing_id = p_filing and purpose = 'review' and used_at is null;
    perform sync_bank_state(p_filing);
  end if;
  insert into activity_log (filing_id, actor, action, details) values (p_filing, auth.uid(), 'payments_confirmed_by_phone', jsonb_build_object('payments', n));
  return n;
end $$;
revoke all on function staff_confirm_payments(uuid) from public, anon;
grant execute on function staff_confirm_payments(uuid) to authenticated;

-- the client's bulk link: the group, the signer and every filing of the batch with its own review link
create or replace function bulk_portal_get(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b bulk_batches; st text;
begin
  select * into b from bulk_batches where token = p_token;
  if not found then return jsonb_build_object('state', 'not_found'); end if;
  st := case when b.cancelled_at is not null then 'cancelled' when b.expires_at < now() then 'expired' else 'open' end;
  return jsonb_build_object('state', st, 'group', (select name from client_groups where id = b.group_id), 'signer', b.signer_name,
    'tax_year', (select max(f.tax_year) from bulk_batch_filings x join filings f on f.id = x.filing_id where x.batch_id = b.id),
    'filings', case when st = 'open' then (select coalesce(jsonb_agg(jsonb_build_object('token', x.link_token, 'name', e.name, 'stage', f.stage, 'tax_year', f.tax_year) order by e.name), '[]'::jsonb)
      from bulk_batch_filings x join filings f on f.id = x.filing_id join entities e on e.id = f.entity_id where x.batch_id = b.id) else '[]'::jsonb end);
end $$;
revoke all on function bulk_portal_get(text) from public;
grant execute on function bulk_portal_get(text) to anon, authenticated;
