-- 0113: entity type from Karbon's tax work items (latest one per client): 1065, 1040, 1120-S, 1120, 1041, 990, Schedule E, Schedule C, 8825.
--  entities.karbon_type: that type; return_type is filled from it when empty and it's a return type.
alter table entities add column if not exists karbon_type text;
grant select (karbon_type) on entities to authenticated;

create or replace function karbon_set_types(p jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update entities e set karbon_type = x.value,
         return_type = case when e.return_type is null and x.value in ('1040', '1041', '1065', '1120', '1120-S', '990') then x.value else e.return_type end
    from jsonb_each_text(p) x
   where e.karbon_key = x.key
     and (e.karbon_type is distinct from x.value or (e.return_type is null and x.value in ('1040', '1041', '1065', '1120', '1120-S', '990')));
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function karbon_set_types(jsonb) from public, anon, authenticated;
grant execute on function karbon_set_types(jsonb) to service_role;
