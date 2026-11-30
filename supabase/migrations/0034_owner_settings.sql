-- 0034: Owner (Avrumy) = everything + Settings. Admin = all work + emails, no Settings. Everyone else: no Work, no Settings.
alter table profiles add column if not exists is_owner boolean not null default false;
update profiles set is_owner = true, role = 'admin' where lower(email) = 'avrumy@schapiracpa.com';

create or replace function is_owner() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_owner from profiles where id = auth.uid()), false)
$$;
grant execute on function is_owner() to authenticated;

-- Settings data: only the owner changes it
drop policy if exists admin_write on app_settings;
drop policy if exists owner_write on app_settings;
create policy owner_write on app_settings for all using (is_owner()) with check (is_owner());
drop policy if exists admin_write on email_templates;
drop policy if exists owner_write on email_templates;
create policy owner_write on email_templates for update using (is_owner()) with check (is_owner());
drop policy if exists admin_roles on profiles;
drop policy if exists owner_write on pull_rules;
create policy owner_write on pull_rules for all using (is_owner()) with check (is_owner());
grant insert, update, delete on pull_rules to authenticated;
grant usage, select on sequence pull_rules_id_seq to authenticated;

-- Users tab: owner / admin / viewer
create or replace function set_user_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_owner() then raise exception 'Only the owner can change users.'; end if;
  if p_role not in ('owner', 'admin', 'viewer') then raise exception 'Unknown role.'; end if;
  if p_user = auth.uid() and p_role <> 'owner' then raise exception 'You can’t remove your own owner access.'; end if;
  update profiles set role = case when p_role = 'viewer' then 'staff' else 'admin' end::app_role,
         is_owner = (p_role = 'owner')
   where id = p_user;
  insert into activity_log (actor, action, details)
  values (auth.uid(), 'user_role_changed', jsonb_build_object('user', (select email from profiles where id = p_user), 'role', p_role));
end $$;
revoke all on function set_user_role(uuid, text) from public, anon;
grant execute on function set_user_role(uuid, text) to authenticated;

-- automatic email timing as settings (was fixed at 3 days before / 7 days after)
insert into app_settings (key, value, note) values
  ('reminder_days_before', '3', 'Automatic reminder: days before the payment date'),
  ('check_days_after', '7', 'Automatic "did it go through": days after the payment date')
on conflict (key) do nothing;
create or replace function app_int(p_key text, p_default int) returns int language sql stable security definer set search_path = public as $$
  select coalesce((select nullif(regexp_replace(value, '[^0-9]', '', 'g'), '')::int from app_settings where key = p_key), p_default)
$$;
do $do$
declare d text;
begin
  d := pg_get_functiondef('auto_email_schedule(uuid)'::regprocedure);
  if position('app_int' in d) = 0 then
    d := replace(d, 'filing_due_date(pl.filing_id)) - 3,', 'filing_due_date(pl.filing_id)) - app_int(''reminder_days_before'', 3),');
    d := replace(d, 'filing_due_date(pl.filing_id)) + 7,', 'filing_due_date(pl.filing_id)) + app_int(''check_days_after'', 7),');
    if position('app_int' in d) = 0 then raise exception 'auto_email_schedule anchor missing'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('auto_emails_due()'::regprocedure);
  if position('app_int' in d) = 0 then
    d := replace(d, 'l.pd - today.d between 0 and 3', 'l.pd - today.d between 0 and app_int(''reminder_days_before'', 3)');
    d := replace(d, 'today.d - l.pd between 7 and 21', 'today.d - l.pd between app_int(''check_days_after'', 7) and app_int(''check_days_after'', 7) + 14');
    if position('app_int' in d) = 0 then raise exception 'auto_emails_due anchor missing'; end if;
    execute d;
  end if;
end $do$;
