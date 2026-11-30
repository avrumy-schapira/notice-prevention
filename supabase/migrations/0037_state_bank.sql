-- 0037: a manual state payment (agent doesn't read that state) with a new bank from the client:
-- same bank as federal → UltraTax copies it, nothing to do; different → flag to enter it in UltraTax by hand.
insert into check_settings (code, name, description, sort) values
  ('state_bank', 'State bank to enter by hand', 'The client gave a new bank for a state the agent doesn''t enter, and it''s not the federal bank.', 16)
on conflict (code) do nothing;

-- the client's new bank is used on the site right away; whether UltraTax needs it is decided by sync_bank_state
create or replace function manual_line_answer() returns trigger language plpgsql as $$
begin
  if new.manual_entry and new.response = 'modified' and (old.response is distinct from 'modified' or old.new_bank_id is distinct from new.new_bank_id) then
    if new.new_method = 'efw' then
      new.bank_routing_enc := new.new_routing_enc; new.bank_account_enc := new.new_account_enc;
      new.bank_type := new.new_account_type; new.bank_last4 := new.new_last4; new.method := 'efw';
      new.entered_in_ultratax_at := null;
    elsif new.new_method in ('credit_card', 'check') then
      new.method := new.new_method; new.bank_routing_enc := null; new.bank_account_enc := null; new.bank_type := null; new.bank_last4 := null;
    end if;
  end if;
  return new;
end $$;

-- the federal bank the client agreed to (their new bank, or the one in UltraTax)
create or replace function federal_bank(p_filing uuid) returns table (rt text, ac text, typ text)
language sql stable security definer set search_path = public, extensions as $$
  select case when pl.response = 'modified' and pl.new_method = 'efw' then bank_dec(pl.new_routing_enc) else bank_dec(pl.bank_routing_enc) end,
         case when pl.response = 'modified' and pl.new_method = 'efw' then bank_dec(pl.new_account_enc) else bank_dec(pl.bank_account_enc) end,
         coalesce(case when pl.response = 'modified' and pl.new_method = 'efw' then pl.new_account_type else pl.bank_type end, 'checking')
    from payment_lines pl
   where pl.filing_id = p_filing and pl.department = 'IRS' and not pl.manual_entry
     and (pl.bank_account_enc is not null or (pl.response = 'modified' and pl.new_method = 'efw'))
   order by pl.direction, pl.created_at limit 1
$$;

do $do$
declare d text;
begin
  d := pg_get_functiondef('sync_bank_state(uuid)'::regprocedure);
  if position('entered_in_ultratax_at is null and not pl.manual_entry' in d) = 0 then
    -- a manual payment's bank is copied from the client right away: that's not "in UltraTax"
    if position($a$   where pl.filing_id = p_filing and pl.response = 'modified' and pl.new_method = 'efw' and pl.entered_in_ultratax_at is null
     and bank_dec(pl.bank_routing_enc)$a$ in d) = 0 then raise exception 'sync_bank_state anchor 0 missing'; end if;
    d := replace(d, $a$   where pl.filing_id = p_filing and pl.response = 'modified' and pl.new_method = 'efw' and pl.entered_in_ultratax_at is null
     and bank_dec(pl.bank_routing_enc)$a$, $a$   where pl.filing_id = p_filing and pl.response = 'modified' and pl.new_method = 'efw' and pl.entered_in_ultratax_at is null and not pl.manual_entry
     and bank_dec(pl.bank_routing_enc)$a$);
    execute d;
  end if;
  d := pg_get_functiondef('sync_bank_state(uuid)'::regprocedure);
  if position('state_bank' in d) = 0 then
    if position($a$z.check_code = 'bank_mismatch' and z.status = 'approved');
end$a$ in d) = 0 then raise exception 'sync_bank_state anchor missing'; end if;
    d := replace(d, $a$z.check_code = 'bank_mismatch' and z.status = 'approved');
end$a$, $a$z.check_code = 'bank_mismatch' and z.status = 'approved');
  -- manual state payments with a new bank: same as federal → nothing to enter; different → flag
  update payment_lines pl set entered_in_ultratax_at = now()
   where pl.filing_id = p_filing and pl.manual_entry and pl.response = 'modified' and pl.new_method = 'efw' and pl.entered_in_ultratax_at is null
     and exists (select 1 from federal_bank(p_filing) fb
                  where fb.rt = bank_dec(pl.new_routing_enc) and fb.ac = bank_dec(pl.new_account_enc) and fb.typ = coalesce(pl.new_account_type, 'checking'));
  delete from flags where filing_id = p_filing and check_code = 'state_bank' and status = 'open';
  insert into flags (filing_id, payment_line_id, check_code, message)
  select p_filing, pl.id, 'state_bank',
         pl.department || ': the client gave a new bank (' || coalesce(pl.new_account_type, 'checking') || ' ••••' || pl.new_last4 ||
         '), not the federal bank. Enter it in UltraTax by hand.'
    from payment_lines pl
   where pl.filing_id = p_filing and pl.manual_entry and pl.response = 'modified' and pl.new_method = 'efw' and pl.entered_in_ultratax_at is null;
end$a$);
    execute d;
  end if;
end $do$;

-- admin: the state bank was entered in UltraTax by hand
create or replace function state_bank_entered(p_line uuid) returns void
language plpgsql security definer set search_path = public as $$
declare pl payment_lines;
begin
  if coalesce(my_role()::text, '') <> 'admin' then raise exception 'Only the admin can do this.'; end if;
  update payment_lines set entered_in_ultratax_at = now() where id = p_line and manual_entry returning * into pl;
  if not found then raise exception 'Payment not found.'; end if;
  delete from flags where payment_line_id = p_line and check_code = 'state_bank' and status = 'open';
  insert into activity_log (filing_id, actor, action, details)
  values (pl.filing_id, auth.uid(), 'state_bank_entered', jsonb_build_object('state', pl.department, 'bank', '••••' || pl.bank_last4));
end $$;
revoke all on function state_bank_entered(uuid) from public, anon;
grant execute on function state_bank_entered(uuid) to authenticated;
