-- 0035: Settings → Checks: turn each check on/off and set its fix hint
create table if not exists check_settings (
  code        text primary key,
  name        text not null,
  description text not null default '',
  enabled     boolean not null default true,
  fix_hint    text,            -- blank = the built-in hint
  sort        int not null default 0
);
alter table check_settings enable row level security;
drop policy if exists read_all on check_settings;
create policy read_all on check_settings for select using (is_firm_user());
drop policy if exists owner_write on check_settings;
create policy owner_write on check_settings for update using (is_owner()) with check (is_owner());
grant select, update on check_settings to authenticated;

insert into check_settings (code, name, description, sort) values
  ('not_efw',         'Payment not withdrawn',        'Pull: a payment is suppressed, not set for direct debit, marked credit card or has no date in UltraTax.', 1),
  ('bank_changed',    'Bank changed from last time',  'Pull: the UltraTax bank is not the bank this client used last.', 2),
  ('diagnostic',      'UltraTax diagnostic',          'Pull: an UltraTax diagnostic that blocks e-file or direct debit.', 3),
  ('bank_mismatch',   'Bank differs from client',     'Any time: the bank the client confirmed or gave is not the bank in UltraTax.', 4),
  ('stale_entry',     'Entered on an earlier day',    'Entered in UltraTax on an earlier day and not filed yet, so the date filed is old.', 5),
  ('final_efw',       'Direct debit turned off',      'Final pull: the client agreed to direct debit, but it is no longer set in UltraTax.', 6),
  ('final_still_efw', 'Direct debit still on',        'Final pull: the client pays by card or check, but direct debit is still on in UltraTax.', 7),
  ('final_amount',    'Amount changed',               'Final pull: the amount is not what the client agreed to.', 8),
  ('final_date',      'Date changed',                 'Final pull: the payment date is not what the client agreed to.', 9),
  ('final_new',       'Payment added after email',    'Final pull: a payment that was not in the email.', 10),
  ('final_gone',      'Payment no longer in UltraTax','Final pull: the client answered a payment that is no longer in UltraTax.', 11),
  ('final_bank',      'Final bank check',             'Final pull: the bank in UltraTax is not the bank the client agreed to.', 12),
  ('date_past',       'Payment date in the past',     'Final pull: a direct debit date is before today.', 13)
on conflict (code) do nothing;

-- a check that is off never creates a flag
create or replace function flags_check_enabled() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from check_settings where code = new.check_code and not enabled) then return null; end if;
  return new;
end $$;
drop trigger if exists flags_check_enabled on flags;
create trigger flags_check_enabled before insert on flags for each row execute function flags_check_enabled();

-- turning a check off clears its open flags
create or replace function check_settings_off() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.enabled and not new.enabled then delete from flags where check_code = new.code and status = 'open'; end if;
  return new;
end $$;
drop trigger if exists check_settings_off on check_settings;
create trigger check_settings_off after update on check_settings for each row execute function check_settings_off();
