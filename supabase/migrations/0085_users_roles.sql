-- Users: Owner (everything + Settings), Admin (Work and all its actions, the agent), Officer (sees Work, no actions),
-- Staff (preparers and Richelle: clients, year pages, payments). Access is set ahead by email and applied at first sign-in.
create table if not exists user_invites (
  email      text primary key check (email = lower(email) and email like '%@schapiracpa.com'),
  full_name  text,
  role       app_role not null default 'staff',
  is_owner   boolean not null default false,
  title      text,
  created_at timestamptz not null default now()
);
alter table user_invites enable row level security;
drop policy if exists read_all on user_invites;
create policy read_all on user_invites for select using (is_firm_user());
alter table profiles add column if not exists title text;

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare i user_invites;
begin
  if lower(new.email) not like '%@schapiracpa.com' then
    raise exception 'Only schapiracpa.com accounts can sign in';
  end if;
  select * into i from user_invites where email = lower(new.email);
  insert into profiles (id, email, full_name, role, is_owner, title)
  values (new.id, lower(new.email), coalesce(i.full_name, new.raw_user_meta_data->>'full_name'), coalesce(i.role, 'staff'), coalesce(i.is_owner, false), i.title);
  return new;
end $$;

-- roles in Settings: owner / admin / officer / staff
create or replace function set_user_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_owner() then raise exception 'Only the owner can change users.'; end if;
  if p_role not in ('owner', 'admin', 'officer', 'staff', 'viewer') then raise exception 'Unknown role.'; end if;
  if p_user = auth.uid() and p_role <> 'owner' then raise exception 'You can’t remove your own owner access.'; end if;
  update profiles set role = case p_role when 'owner' then 'admin' when 'admin' then 'admin' when 'officer' then 'manager' else 'staff' end::app_role,
         is_owner = (p_role = 'owner')
   where id = p_user;
  insert into activity_log (actor, action, details)
  values (auth.uid(), 'user_role_changed', jsonb_build_object('user', (select email from profiles where id = p_user), 'role', p_role));
end $$;
revoke all on function set_user_role(uuid, text) from public, anon;
grant execute on function set_user_role(uuid, text) to authenticated;

-- add or change someone before (or after) they sign in
create or replace function save_user_invite(p_email text, p_name text, p_role text, p_title text) returns void
language plpgsql security definer set search_path = public as $$
declare e text := lower(trim(p_email)); r app_role;
begin
  if not is_owner() then raise exception 'Only the owner can change users.'; end if;
  if e !~ '^[^@\s]+@schapiracpa\.com$' then raise exception 'Use a schapiracpa.com email.'; end if;
  if p_role not in ('owner', 'admin', 'officer', 'staff') then raise exception 'Unknown role.'; end if;
  r := case p_role when 'officer' then 'manager' when 'staff' then 'staff' else 'admin' end::app_role;
  insert into user_invites (email, full_name, role, is_owner, title) values (e, nullif(trim(p_name), ''), r, p_role = 'owner', nullif(trim(p_title), ''))
  on conflict (email) do update set full_name = excluded.full_name, role = excluded.role, is_owner = excluded.is_owner, title = excluded.title;
  -- already signed in: the access changes now (never the owner's own)
  update profiles set role = r, is_owner = (p_role = 'owner'), full_name = coalesce(nullif(trim(p_name), ''), full_name), title = nullif(trim(p_title), '')
   where email = e and id <> auth.uid();
  insert into activity_log (actor, action, details) values (auth.uid(), 'user_invite_saved', jsonb_build_object('email', e, 'role', p_role));
end $$;
revoke all on function save_user_invite(text, text, text, text) from public, anon;
grant execute on function save_user_invite(text, text, text, text) to authenticated;

create or replace function delete_user_invite(p_email text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_owner() then raise exception 'Only the owner can change users.'; end if;
  delete from user_invites where email = lower(trim(p_email));
end $$;
revoke all on function delete_user_invite(text) from public, anon;
grant execute on function delete_user_invite(text) to authenticated;

-- the firm's people
insert into user_invites (email, full_name, role, is_owner, title) values
  ('avrumy@schapiracpa.com', 'Avrumy Derbaremdiger', 'admin', true, 'Preparer'),
  ('mendel@schapiracpa.com', 'Mendel Schapira', 'manager', false, 'Officer'),
  ('shragy@schapiracpa.com', 'Shragy', 'manager', false, 'Officer'),
  ('luzer@schapiracpa.com', 'Luzer', 'staff', false, 'Preparer'),
  ('richelle@schapiracpa.com', 'Richelle', 'staff', false, 'CEC'),
  ('admin@schapiracpa.com', 'Mikee', 'admin', false, 'Admin')
on conflict (email) do update set full_name = excluded.full_name, role = excluded.role, is_owner = excluded.is_owner, title = excluded.title;
update profiles p set role = i.role, is_owner = i.is_owner, title = i.title, full_name = coalesce(p.full_name, i.full_name)
  from user_invites i where i.email = p.email;
