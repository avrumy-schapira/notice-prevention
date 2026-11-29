-- 0013: editable email templates, sender roles, automatic emails, one bank record per account, primary bank only

---------------------------------------------------------------- masking: first routing/account/type on a screen wins (primary account)
create or replace function pull_mask(p_result jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare masked jsonb := p_result; bank jsonb := '{}'::jsonb; d record; i record; arr jsonb; k text; lbl text; part text; cur jsonb;
begin
  if jsonb_typeof(p_result->'departments') <> 'object' then return jsonb_build_object('masked', p_result, 'banks', bank); end if;
  for d in select key, value from jsonb_each(p_result->'departments') loop
    arr := '[]'::jsonb;
    for i in select value as v, ord from jsonb_array_elements(coalesce(d.value->'inputs', '[]'::jsonb)) with ordinality t(value, ord) order by ord loop
      lbl := i.v->>'label';
      k := d.key || '|' || coalesce(i.v->>'screen', '') || '|' || coalesce(i.v->>'unit', '');
      part := case when pull_is_bank_label(lbl) then (case when lbl ilike 'routing%' then 'routing' else 'account' end)
                   when lbl ilike 'type of account%' then 'type' end;
      if part is not null and coalesce(i.v->>'value', '') <> '' and (i.v->>'value') !~ '^•' then
        cur := coalesce(bank->k, jsonb_build_object('dept', d.key, 'screen', i.v->>'screen', 'screenNo', i.v->'screenNo', 'unit', i.v->'unit'));
        if not cur ? part then bank := jsonb_set(bank, array[k], cur || jsonb_build_object(part, i.v->>'value')); end if;
      end if;
      if pull_is_bank_label(lbl) and coalesce(i.v->>'value', '') <> '' then
        arr := arr || jsonb_set(i.v, '{value}', to_jsonb('••••' || right(i.v->>'value', 4)));
      elsif pull_is_id_label(i.v->>'screen', lbl) and coalesce(i.v->>'value', '') <> '' then
        arr := arr || jsonb_set(i.v, '{value}', to_jsonb('••••' || right(i.v->>'value', 4)));
      else
        arr := arr || i.v;
      end if;
    end loop;
    masked := jsonb_set(masked, array['departments', d.key, 'inputs'], arr);
  end loop;
  return jsonb_build_object('masked', masked, 'banks', bank);
end $$;
revoke all on function pull_mask(jsonb) from public, anon, authenticated;

---------------------------------------------------------------- one bank record per routing + account + type
alter table bank_accounts add column if not exists bank_hash text;
alter table bank_accounts add column if not exists sources text[] not null default '{}';
alter table payment_lines add column if not exists new_bank_id uuid references bank_accounts(id) on delete set null;

create or replace function bank_hash(p_routing text, p_account text, p_type text) returns text
language sql stable security definer set search_path = public, extensions as $$
  select encode(extensions.hmac(p_routing || '|' || p_account || '|' || coalesce(p_type, 'checking'), bank_key(), 'sha256'), 'hex')
$$;
revoke all on function bank_hash(text, text, text) from public, anon, authenticated;

-- returns the one record for this account (creates it the first time)
create or replace function upsert_bank(p_entity uuid, p_routing text, p_account text, p_type text, p_source text,
                                       p_label text default null, p_bank_name text default null, p_user uuid default null)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare h text; v uuid; t text := case when p_type in ('checking', 'savings') then p_type else 'checking' end;
begin
  h := bank_hash(p_routing, p_account, t);
  select id into v from bank_accounts where entity_id = p_entity and bank_hash = h;
  if v is null then
    insert into bank_accounts (entity_id, label, bank_name, routing_enc, account_enc, account_type, last4, source, sources, created_by, bank_hash)
    values (p_entity, nullif(p_label, ''), nullif(p_bank_name, ''), bank_enc(p_routing), bank_enc(p_account), t, right(p_account, 4), p_source, array[p_source], p_user, h)
    returning id into v;
  else
    update bank_accounts set sources = (select array_agg(distinct s) from unnest(sources || p_source) s),
           label = coalesce(nullif(p_label, ''), label), bank_name = coalesce(nullif(p_bank_name, ''), bank_name)
     where id = v;
  end if;
  return v;
end $$;
revoke all on function upsert_bank(uuid, text, text, text, text, text, text, uuid) from public, anon, authenticated;

-- merge the duplicates that exist now
update bank_accounts set bank_hash = bank_hash(bank_dec(routing_enc), bank_dec(account_enc), account_type), sources = array[source] where bank_hash is null;
do $$
declare d record;
begin
  for d in select id, first_value(id) over (partition by entity_id, bank_hash order by created_at) keep_id from bank_accounts loop
    if d.id <> d.keep_id then
      update bank_accounts k set sources = (select array_agg(distinct s) from unnest(k.sources || (select sources from bank_accounts where id = d.id)) s),
             label = coalesce(k.label, (select label from bank_accounts where id = d.id)),
             last_used_at = greatest(k.last_used_at, (select last_used_at from bank_accounts where id = d.id))
       where k.id = d.keep_id;
      update payment_plans set bank_account_id = d.keep_id where bank_account_id = d.id;
      update bank_reveals set bank_account_id = d.keep_id where bank_account_id = d.id;
      delete from bank_accounts where id = d.id;
    end if;
  end loop;
end $$;
create unique index if not exists bank_accounts_one on bank_accounts (entity_id, bank_hash);

-- staff "Add bank account" now uses the same record if it already exists
create or replace function save_bank_account(p_entity uuid, p_label text, p_bank_name text, p_routing text, p_account text, p_type text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare v_id uuid;
begin
  if not is_firm_user() then raise exception 'not allowed'; end if;
  if not valid_routing(p_routing) then raise exception 'Routing number is not valid'; end if;
  if p_account !~ '^[0-9]{4,17}$' then raise exception 'Account number must be 4 to 17 digits'; end if;
  v_id := upsert_bank(p_entity, p_routing, p_account, p_type, 'staff', p_label, p_bank_name, auth.uid());
  insert into activity_log (entity_id, actor, action, details)
  values (p_entity, auth.uid(), 'bank_account_added', jsonb_build_object('last4', right(p_account, 4), 'type', p_type));
  return v_id;
end $$;

-- banks already pulled from UltraTax go into the entity's list
do $$
declare b record;
begin
  for b in select f.entity_id, bank_dec(fb.routing_enc) r, bank_dec(fb.account_enc) a, fb.account_type t
             from filing_banks fb join filings f on f.id = fb.filing_id
            where fb.routing_enc is not null and fb.account_enc is not null loop
    if valid_routing(b.r) and b.a ~ '^[0-9]{4,17}$' then perform upsert_bank(b.entity_id, b.r, b.a, b.t, 'ultratax'); end if;
  end loop;
end $$;

---------------------------------------------------------------- agent finish: also add UltraTax banks to the entity's list
create or replace function agent_finish_job(p_secret text, p_job_id bigint, p_result jsonb, p_error text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  j agent_jobs; m jsonb; lines int := 0; ent uuid; bk record;
  failed boolean := p_error is not null or coalesce(p_result->>'status', '') = 'error';
begin
  if not agent_check(p_secret) then raise exception 'agent not authorized' using errcode = '28000'; end if;
  update agent_state set last_seen = now() where id = 1;
  select * into j from agent_jobs where id = p_job_id for update;
  if not found then raise exception 'job % not found', p_job_id; end if;
  if j.status <> 'running' then raise exception 'job % is %, not running', p_job_id, j.status; end if;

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

---------------------------------------------------------------- client answers: one bank record for all payments that use it
create or replace function portal_submit(p_token text, p_answers jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare l client_links; f filings; a jsonb; pl payment_lines; ach boolean := false; meth boolean := false; n int := 0; bid uuid; t text;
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
        t := case when a->>'account_type' = 'savings' then 'savings' else 'checking' end;
        bid := upsert_bank(f.entity_id, a->>'routing', a->>'account', t, 'client_modify');
        update payment_lines set response = 'modified', responded_at = now(), new_method = 'efw', new_bank_id = bid,
               new_routing_enc = bank_enc(a->>'routing'), new_account_enc = bank_enc(a->>'account'),
               new_account_type = t, new_last4 = right(a->>'account', 4)
         where id = pl.id;
        ach := true;
      elsif pl.direction = 'due' and a->>'method' in ('credit_card', 'check') then
        update payment_lines set response = 'modified', responded_at = now(), new_method = a->>'method', new_bank_id = null where id = pl.id;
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
revoke all on function portal_submit(text, jsonb) from public;
grant execute on function portal_submit(text, jsonb) to anon, authenticated;

---------------------------------------------------------------- email templates (editable in Settings)
create table if not exists email_templates (
  kind        text primary key check (kind in ('review', 'reminder', 'paid_check')),
  subject     text not null,
  body        text not null,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references profiles(id)
);
alter table email_templates enable row level security;
drop policy if exists read_all on email_templates;
create policy read_all on email_templates for select using (is_firm_user());
drop policy if exists admin_write on email_templates;
create policy admin_write on email_templates for update using (my_role() = 'admin') with check (my_role() = 'admin');
grant select, update on email_templates to authenticated;
grant all on email_templates to service_role;

insert into email_templates (kind, subject, body) values
('review', 'Your {filing}: please review your payments', $t$Dear {client},

Your {filing} is ready to file. Before we file, please review the payments below, and confirm them or tell us what to change.

{payments}

{pay_yourself}

Please click below to confirm each payment, or to change the bank account or payment method.

{button}

{attachment}

If you have any questions, just reply to this email.

Thank you,
Schapira CPA, P.C.$t$),
('reminder', 'Reminder: tax payment on {date}', $t$Dear {client},

This is a reminder about your tax payment on {date}:

{payments}

{reminder_notes}

Thank you,
Schapira CPA, P.C.$t$),
('paid_check', 'Please confirm your tax payments went through', $t$Dear {client},

The tax payments below were due recently. Please let us know whether each one went through, so we can fix anything that didn't before more penalties are added.

{payments}

{button}

Thank you,
Schapira CPA, P.C.$t$)
on conflict (kind) do nothing;

---------------------------------------------------------------- senders: review emails (Mendel) and automatic emails (payments@)
alter table mail_senders add column if not exists roles text[] not null default '{}';
alter table oauth_states add column if not exists role text;
update mail_senders set roles = '{review,auto}' where is_active and roles = '{}';
grant select (id, email, connected_at, is_active, roles) on mail_senders to authenticated;

drop function if exists mail_save_sender(text, text, uuid);
create or replace function mail_save_sender(p_email text, p_refresh text, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  update mail_senders set roles = array_remove(roles, p_role) where email <> p_email;
  insert into mail_senders (email, refresh_token_enc, connected_by, is_active, roles) values (p_email, bank_enc(p_refresh), p_user, true, array[p_role])
  on conflict (email) do update set refresh_token_enc = excluded.refresh_token_enc, connected_by = excluded.connected_by, connected_at = now(), is_active = true,
     roles = (select array_agg(distinct r) from unnest(mail_senders.roles || p_role) r);
end $$;
drop function if exists mail_sender_token();
-- the sender for this role; until one is connected for it, any connected account (for testing)
create or replace function mail_sender_token(p_role text) returns table (email text, refresh_token text)
language sql security definer set search_path = public, extensions as $$
  select email, bank_dec(refresh_token_enc) from mail_senders where is_active
   order by (p_role = any(roles)) desc, connected_at desc limit 1
$$;
revoke all on function mail_save_sender(text, text, uuid, text) from public, anon, authenticated;
revoke all on function mail_sender_token(text) from public, anon, authenticated;
grant execute on function mail_save_sender(text, text, uuid, text), mail_sender_token(text) to service_role;

---------------------------------------------------------------- automatic emails
alter table filings add column if not exists auto_emails boolean not null default true;
insert into app_settings (key, value, note) values
  ('auto_emails', 'off', 'Automatic reminder and "did it go through" emails to clients (on / off)')
on conflict (key) do nothing;

-- holiday check for deadlines (weekends handled separately): fixed federal holidays + DC Emancipation Day, with observed days
create or replace function is_tax_holiday(d date) returns boolean language sql immutable as $$
  select exists (
    select 1 from (values (1,1),(4,16),(6,19),(7,4),(11,11),(12,25)) h(m, dd)
     where (extract(month from d) = h.m and extract(day from d) = h.dd)
        or (extract(dow from d) = 5 and extract(month from d + 1) = h.m and extract(day from d + 1) = h.dd)
        or (extract(dow from d) = 1 and extract(month from d - 1) = h.m and extract(day from d - 1) = h.dd))
$$;
create or replace function next_business_day(d date) returns date language plpgsql immutable as $$
begin
  while extract(dow from d) in (0, 6) or is_tax_holiday(d) loop d := d + 1; end loop;
  return d;
end $$;

-- due date of a return / extension (extended due date when an extension exists for that year)
create or replace function filing_due_date(p_filing uuid) returns date
language plpgsql stable security definer set search_path = public as $$
declare f filings; rt text; y int; ext boolean; md text;
begin
  select * into f from filings where id = p_filing;
  select return_type into rt from entities where id = f.entity_id;
  y := f.tax_year + 1;
  ext := f.stage = 'return' and exists (select 1 from filings x where x.entity_id = f.entity_id and x.tax_year = f.tax_year and x.stage = 'extension');
  md := case
    when rt in ('1065', '1120-S') then case when ext then '09-15' else '03-15' end
    when rt = '1041' then case when ext then '09-30' else '04-15' end
    else case when ext then '10-15' else '04-15' end end;
  return next_business_day((y || '-' || md)::date);
end $$;
grant execute on function filing_due_date(uuid) to authenticated, service_role;

-- per payment: the date used, and when each automatic email goes out
create or replace function auto_email_schedule(p_filing uuid)
returns table (line_id uuid, pay_date date, reminder_on date, check_on date, reminder_sent_at timestamptz, check_sent_at timestamptz)
language sql stable security definer set search_path = public as $$
  select pl.id, coalesce(pl.payment_date, filing_due_date(pl.filing_id)),
         coalesce(pl.payment_date, filing_due_date(pl.filing_id)) - 3, coalesce(pl.payment_date, filing_due_date(pl.filing_id)) + 7,
         pl.reminder_sent_at, pl.confirmation_sent_at
    from payment_lines pl where pl.filing_id = p_filing and pl.direction = 'due'
$$;
grant execute on function auto_email_schedule(uuid) to authenticated, service_role;

-- what the daily run sends today (US Eastern date)
create or replace function auto_emails_due()
returns table (filing_id uuid, kind text, pay_date date, line_ids uuid[])
language sql stable security definer set search_path = public as $$
  with today as (select (now() at time zone 'America/New_York')::date d),
  l as (
    select pl.*, coalesce(pl.payment_date, filing_due_date(pl.filing_id)) pd
      from payment_lines pl join filings f on f.id = pl.filing_id
     where pl.direction = 'due' and pl.payment_status = 'pending' and f.auto_emails and f.email_sent_at is not null
       and f.status not in ('not_started', 'pulled_flags_open', 'ready_to_email')
  )
  select l.filing_id, 'reminder', l.pd, array_agg(l.id) from l, today
   where l.reminder_sent_at is null and l.pd - today.d between 0 and 3 group by 1, 3
  union all
  select l.filing_id, 'paid_check', l.pd, array_agg(l.id) from l, today
   where l.confirmation_sent_at is null and l.client_paid_response is null and today.d - l.pd between 7 and 21 group by 1, 3
$$;
revoke all on function auto_emails_due() from public, anon, authenticated;
grant execute on function auto_emails_due() to service_role;

-- daily run: pg_cron calls the send-email function with a key kept in Vault
create extension if not exists pg_cron;
create extension if not exists pg_net;
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'cron_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(24), 'hex'), 'cron_key', 'Lets the daily job call the send-email function');
  end if;
end $$;
create or replace function cron_key_ok(p text) returns boolean
language sql stable security definer set search_path = public as $$
  select p is not null and p = (select decrypted_secret from vault.decrypted_secrets where name = 'cron_key')
$$;
revoke all on function cron_key_ok(text) from public, anon, authenticated;
grant execute on function cron_key_ok(text) to service_role;

select cron.unschedule(jobid) from cron.job where jobname = 'auto-emails';
select cron.schedule('auto-emails', '17 14 * * *', $c$
  select net.http_post(
    url := 'https://rowhrgwrdxdfuaoxwjxo.supabase.co/functions/v1/send-email',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'x-cron-key', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_key')),
    body := '{"auto": true}'::jsonb)
$c$);
