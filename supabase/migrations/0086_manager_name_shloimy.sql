-- "Officer" is called Manager; Shloimy (sroth@) added as a preparer
create or replace function set_user_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_owner() then raise exception 'Only the owner can change users.'; end if;
  if p_role not in ('owner', 'admin', 'manager', 'officer', 'staff', 'viewer') then raise exception 'Unknown role.'; end if;
  if p_user = auth.uid() and p_role <> 'owner' then raise exception 'You can’t remove your own owner access.'; end if;
  update profiles set role = case p_role when 'owner' then 'admin' when 'admin' then 'admin' when 'manager' then 'manager' when 'officer' then 'manager' else 'staff' end::app_role,
         is_owner = (p_role = 'owner')
   where id = p_user;
  insert into activity_log (actor, action, details)
  values (auth.uid(), 'user_role_changed', jsonb_build_object('user', (select email from profiles where id = p_user), 'role', p_role));
end $$;

create or replace function save_user_invite(p_email text, p_name text, p_role text, p_title text) returns void
language plpgsql security definer set search_path = public as $$
declare e text := lower(trim(p_email)); r app_role;
begin
  if not is_owner() then raise exception 'Only the owner can change users.'; end if;
  if e !~ '^[^@\s]+@schapiracpa\.com$' then raise exception 'Use a schapiracpa.com email.'; end if;
  if p_role not in ('owner', 'admin', 'manager', 'officer', 'staff') then raise exception 'Unknown role.'; end if;
  r := case p_role when 'manager' then 'manager' when 'officer' then 'manager' when 'staff' then 'staff' else 'admin' end::app_role;
  insert into user_invites (email, full_name, role, is_owner, title) values (e, nullif(trim(p_name), ''), r, p_role = 'owner', nullif(trim(p_title), ''))
  on conflict (email) do update set full_name = excluded.full_name, role = excluded.role, is_owner = excluded.is_owner, title = excluded.title;
  update profiles set role = r, is_owner = (p_role = 'owner'), full_name = coalesce(nullif(trim(p_name), ''), full_name), title = nullif(trim(p_title), '')
   where email = e and id <> auth.uid();
  insert into activity_log (actor, action, details) values (auth.uid(), 'user_invite_saved', jsonb_build_object('email', e, 'role', p_role));
end $$;

update user_invites set title = 'Manager' where title = 'Officer';
update profiles set title = 'Manager' where title = 'Officer';
insert into user_invites (email, full_name, role, is_owner, title) values ('sroth@schapiracpa.com', 'Shloimy', 'staff', false, 'Preparer')
on conflict (email) do update set full_name = excluded.full_name, role = excluded.role, title = excluded.title;
update profiles p set role = i.role, title = i.title, full_name = coalesce(p.full_name, i.full_name) from user_invites i where i.email = p.email and p.email = 'sroth@schapiracpa.com';
