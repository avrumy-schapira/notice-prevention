-- Client tax info on Bank & info: SSN / EIN, filing status, date of birth (1040), address. From UltraTax Data Mining.
-- SSN / EIN and date of birth are stored encrypted (like bank numbers); the screen shows the last 4 and a logged reveal.
alter table entities add column if not exists tin_enc text;
alter table entities add column if not exists tin_last4 text;
alter table entities add column if not exists dob_enc text;
alter table entities add column if not exists filing_status text;
alter table entities add column if not exists address text;
alter table entities add column if not exists tax_info_from text;
alter table entities add column if not exists tax_info_at timestamptz;

create or replace function reveal_tax_info(p_entity uuid, p_field text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare v text;
begin
  if not is_firm_user() then raise exception 'not allowed'; end if;
  if p_field = 'tin' then select bank_dec(tin_enc) into v from entities where id = p_entity;
  elsif p_field = 'dob' then select bank_dec(dob_enc) into v from entities where id = p_entity;
  else raise exception 'bad field'; end if;
  insert into activity_log (entity_id, actor, action, details) values (p_entity, auth.uid(), 'tax_info_revealed', jsonb_build_object('field', p_field));
  return v;
end $$;
revoke all on function reveal_tax_info(uuid, text) from public, anon;
grant execute on function reveal_tax_info(uuid, text) to authenticated;

-- load rows from a Data Mining export: [{client_id, tin, address, filing_status, dob}]; matched by UltraTax client ID
create or replace function import_tax_info(p_rows jsonb, p_source text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r record; n int; matched int := 0; missing text[] := '{}';
begin
  if coalesce(my_role()::text, '') <> 'admin' and auth.uid() is not null then raise exception 'not allowed'; end if;
  for r in select * from jsonb_to_recordset(p_rows) as x(client_id text, tin text, address text, filing_status text, dob text) loop
    update entities set
      tin_enc = case when nullif(trim(r.tin), '') is not null then bank_enc(trim(r.tin)) else tin_enc end,
      tin_last4 = case when nullif(trim(r.tin), '') is not null then right(regexp_replace(r.tin, '\D', '', 'g'), 4) else tin_last4 end,
      address = coalesce(nullif(trim(r.address), ''), address),
      filing_status = coalesce(nullif(trim(r.filing_status), ''), filing_status),
      dob_enc = case when nullif(trim(r.dob), '') is not null then bank_enc(trim(r.dob)) else dob_enc end,
      tax_info_from = p_source, tax_info_at = now()
     where upper(trim(client_id)) = upper(trim(r.client_id));
    get diagnostics n = row_count;
    if n > 0 then matched := matched + 1; else missing := missing || r.client_id; end if;
  end loop;
  return jsonb_build_object('matched', matched, 'not_found', missing);
end $$;
revoke all on function import_tax_info(jsonb, text) from public, anon;
grant execute on function import_tax_info(jsonb, text) to authenticated;
