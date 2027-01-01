-- 0111: the name clients see is set per email (app_settings 'email_sender_names': {"<email kind>": "<name>"}), and a Gmail account can be removed.
insert into app_settings (key, value, note) values ('email_sender_names',
  '{"review":"Schapira CPA, P.C.","update":"Tax Payments","link_resend":"Tax Payments","reminder":"Tax Payments","paid_check":"Tax Payments","plan_report":"Tax Payments","estimate_reminder":"Tax Payments","estimates_due":"Tax Payments"}',
  'The From name clients see on each email (Settings > Emails).')
on conflict (key) do nothing;

create or replace function mail_sender_for(p_kind text) returns table(email text, refresh_token text, display_name text)
language sql stable security definer set search_path = public, extensions as $$
  with pick as (select lower(((select value from app_settings where key = 'email_senders')::jsonb ->> p_kind)) e,
                       nullif(trim((select value from app_settings where key = 'email_sender_names')::jsonb ->> p_kind), '') n)
  select s.email, bank_dec(s.refresh_token_enc), coalesce((select n from pick), s.display_name) from mail_senders s
   where s.is_active
   order by (s.email = (select e from pick)) desc, ((case when p_kind = 'review' then 'review' else 'auto' end) = any(s.roles)) desc, s.connected_at desc
   limit 1
$$;
revoke all on function mail_sender_for(text) from public, anon, authenticated;

-- remove a Gmail account: not while an email is set to go from it, and not the last one
create or replace function mail_remove_sender(p_email text) returns void
language plpgsql security definer set search_path = public as $$
declare used text;
begin
  if not is_owner() then raise exception 'Only the owner can change this.'; end if;
  if (select count(*) from mail_senders where is_active) <= 1 then raise exception 'This is the only account. Connect another one first.'; end if;
  select string_agg(k, ', ') into used from jsonb_each_text((select value from app_settings where key = 'email_senders')::jsonb) j(k, v) where lower(v) = lower(p_email);
  if used is not null then raise exception 'USED:%', used; end if;
  update mail_senders set is_active = false, roles = '{}' where email = lower(p_email);
end $$;
revoke all on function mail_remove_sender(text) from public, anon;
grant execute on function mail_remove_sender(text) to authenticated;
