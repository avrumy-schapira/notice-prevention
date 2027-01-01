-- 0114: Bulk Email per client group. The tab shows on groups with more than N active clients (1040 / 1120 / 1120-S / 1065 / 1041;
-- not Schedule C / E or 8825); N = app_settings 'bulk_email_min' (Settings > General). The toggle is client_groups.bulk_email.
alter table client_groups add column if not exists bulk_email boolean not null default false;
insert into app_settings (key, value, note) values ('bulk_email_min', '15', 'Bulk Email tab: groups with more than this many active 1040 / 1120 / 1120-S / 1065 / 1041 clients.')
on conflict (key) do nothing;

create or replace function set_group_bulk_email(p_group uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (is_owner() or my_role() in ('admin', 'manager')) then raise exception 'Only the admin and managers can change this.'; end if;
  update client_groups set bulk_email = p_on where id = p_group;
  insert into activity_log (actor, action, details) values (auth.uid(), case when p_on then 'bulk_email_on' else 'bulk_email_off' end, jsonb_build_object('group_id', p_group));
end $$;
revoke all on function set_group_bulk_email(uuid, boolean) from public, anon;
grant execute on function set_group_bulk_email(uuid, boolean) to authenticated;
