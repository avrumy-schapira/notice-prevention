-- 0110: Settings > Emails: the name clients see per Gmail account, and which account sends each email.
--  mail_senders.display_name: the "From" name (blank = Schapira CPA, P.C.)
--  app_settings 'email_senders': {"<email kind>": "<account email>"}; kinds: review, update, link_resend, reminder,
--    paid_check, plan_report, estimate_reminder, estimates_due. Missing / not connected = the old rule (review: the review account, the rest: the automatic one).
alter table mail_senders add column if not exists display_name text;
update mail_senders set display_name = 'Tax Payments' where email = 'taxpayments@schapiracpa.com' and display_name is null;

insert into app_settings (key, value, note) values ('email_senders',
  '{"review":"avrumy@schapiracpa.com","update":"taxpayments@schapiracpa.com","link_resend":"taxpayments@schapiracpa.com","reminder":"taxpayments@schapiracpa.com","paid_check":"taxpayments@schapiracpa.com","plan_report":"taxpayments@schapiracpa.com","estimate_reminder":"taxpayments@schapiracpa.com","estimates_due":"taxpayments@schapiracpa.com"}',
  'Which Gmail account sends each email (Settings > Emails).')
on conflict (key) do nothing;

create or replace function mail_sender_for(p_kind text) returns table(email text, refresh_token text, display_name text)
language sql stable security definer set search_path = public, extensions as $$
  with pick as (select lower(((select value from app_settings where key = 'email_senders')::jsonb ->> p_kind)) e)
  select s.email, bank_dec(s.refresh_token_enc), s.display_name from mail_senders s
   where s.is_active
   order by (s.email = (select e from pick)) desc, ((case when p_kind = 'review' then 'review' else 'auto' end) = any(s.roles)) desc, s.connected_at desc
   limit 1
$$;
revoke all on function mail_sender_for(text) from public, anon, authenticated;

create or replace function mail_set_display_name(p_email text, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_owner() then raise exception 'Only the owner can change this.'; end if;
  update mail_senders set display_name = nullif(trim(p_name), '') where email = lower(p_email);
end $$;
revoke all on function mail_set_display_name(text, text) from public, anon;
grant execute on function mail_set_display_name(text, text) to authenticated;
