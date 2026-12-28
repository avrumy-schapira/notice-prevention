-- A payment we make, due today, saved after the morning run (14:17 UTC): email Richelle right away ("Added for today").
-- The email lists every payment due today not yet sent to her (staff_notice_at), so nothing goes twice.
create or replace function plan_payments_added_today() returns trigger
language plpgsql security definer set search_path = public as $$
declare ny date := (now() at time zone 'America/New_York')::date;
begin
  if now() < ((ny::timestamp + time '14:17') at time zone 'UTC') then return null; end if;  -- the morning run will include it
  if not exists (
    select 1 from new_rows n join payment_plans pl on pl.id = n.plan_id
     where n.status = 'scheduled' and n.due_date = ny and n.staff_notice_at is null
       and coalesce(n.who_pays, pl.who_pays) = 'richelle') then return null; end if;
  perform net.http_post(
    url := 'https://rowhrgwrdxdfuaoxwjxo.supabase.co/functions/v1/send-email',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'x-cron-key', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_key')),
    body := '{"auto": true, "only": "estimates_due"}'::jsonb);
  return null;
end $$;
revoke all on function plan_payments_added_today() from public, anon, authenticated;

drop trigger if exists plan_payments_added_today_ins on plan_payments;
create trigger plan_payments_added_today_ins after insert on plan_payments
  referencing new table as new_rows for each statement execute function plan_payments_added_today();
drop trigger if exists plan_payments_added_today_upd on plan_payments;
create trigger plan_payments_added_today_upd after update on plan_payments
  referencing new table as new_rows for each statement execute function plan_payments_added_today();
