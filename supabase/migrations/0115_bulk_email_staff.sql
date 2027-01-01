-- 0115: staff can turn Bulk Email on / off too (any firm user)
create or replace function set_group_bulk_email(p_group uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_firm_user() then raise exception 'Sign in again.'; end if;
  update client_groups set bulk_email = p_on where id = p_group;
  insert into activity_log (actor, action, details) values (auth.uid(), case when p_on then 'bulk_email_on' else 'bulk_email_off' end, jsonb_build_object('group_id', p_group));
end $$;
