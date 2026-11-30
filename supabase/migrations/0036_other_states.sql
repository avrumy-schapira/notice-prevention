-- 0036: states the agent doesn't read (pull result "otherStates", e.g. CA, CT).
-- Each one needs a decision: a payment entered by hand, or "Nothing due". Until then it's a flag.
create table if not exists filing_other_states (
  filing_id   uuid not null references filings(id) on delete cascade,
  state       text not null,
  status      text not null default 'pending' check (status in ('pending', 'manual', 'nothing_due')),
  decided_by  uuid references profiles(id),
  decided_at  timestamptz,
  gone_at     timestamptz,          -- no longer in UltraTax's states filed
  created_at  timestamptz not null default now(),
  primary key (filing_id, state)
);
alter table filing_other_states enable row level security;
drop policy if exists read_all on filing_other_states;
create policy read_all on filing_other_states for select using (is_firm_user());
grant select on filing_other_states to authenticated;

-- a payment entered by hand (the agent doesn't read it): pulls never touch it
alter table payment_lines add column if not exists manual_entry boolean not null default false;
-- any state code (was IRS / NYS / NYC / NJ only)
alter table payment_lines drop constraint if exists payment_lines_department_check;
alter table payment_lines add constraint payment_lines_department_check check (department ~ '^[A-Z]{2,4}$');

insert into check_settings (code, name, description, sort) values
  ('new_state',  'New state',             'Pull: a state was added in UltraTax that the agent doesn''t read. Enter its payment by hand or mark nothing due.', 14),
  ('state_gone', 'State no longer filed', 'Pull: a state that was on this return is no longer in UltraTax''s states filed.', 15)
on conflict (code) do nothing;

do $do$
declare d text;
begin
  -- pull: keep manual payments, record other states, flag them
  d := pg_get_functiondef('pull_apply(bigint)'::regprocedure);
  if position('manual_entry' in d) = 0 then
    if position($a$  delete from payment_lines pl where pl.filing_id = f.id and pl.response = 'waiting'
     and not ((pl.department$a$ in d) = 0 then raise exception 'pull_apply anchor 1 missing'; end if;
    d := replace(d, $a$  delete from payment_lines pl where pl.filing_id = f.id and pl.response = 'waiting'
     and not ((pl.department$a$, $a$  delete from payment_lines pl where pl.filing_id = f.id and pl.response = 'waiting' and not pl.manual_entry
     and not ((pl.department$a$);
    if position($a$   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw'
     and not (pl.response = 'modified'$a$ in d) = 0 then raise exception 'pull_apply anchor 2 missing'; end if;
    d := replace(d, $a$   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw'
     and not (pl.response = 'modified'$a$, $a$   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw' and not pl.manual_entry
     and not (pl.response = 'modified'$a$);
    if position($a$     where pl.filing_id = f.id and pl.response <> 'waiting'
       and not ((pl.department$a$ in d) = 0 then raise exception 'pull_apply anchor 3 missing'; end if;
    d := replace(d, $a$     where pl.filing_id = f.id and pl.response <> 'waiting'
       and not ((pl.department$a$, $a$     where pl.filing_id = f.id and pl.response <> 'waiting' and not pl.manual_entry
       and not ((pl.department$a$);
    if position($a$  delete from flags where filing_id = f.id and status = 'open';
$a$ in d) = 0 then raise exception 'pull_apply anchor 4 missing'; end if;
    d := replace(d, $a$  delete from flags where filing_id = f.id and status = 'open';
$a$, $a$  delete from flags where filing_id = f.id and status = 'open';
  -- states the agent doesn't read: new ones wait for a decision; ones no longer filed are marked
  insert into filing_other_states (filing_id, state)
  select f.id, s from jsonb_array_elements_text(coalesce(res->'otherStates', '[]'::jsonb)) s
  on conflict (filing_id, state) do update set gone_at = null;
  update filing_other_states set gone_at = coalesce(gone_at, now())
   where filing_id = f.id and jsonb_typeof(res->'otherStates') = 'array'
     and not (state in (select jsonb_array_elements_text(res->'otherStates')));
  insert into flags (filing_id, check_code, message)
  select f.id, 'new_state', 'New state ' || s.state || ': enter the payment or mark nothing due.'
    from filing_other_states s where s.filing_id = f.id and s.status = 'pending' and s.gone_at is null;
  insert into flags (filing_id, check_code, message)
  select f.id, 'state_gone', s.state || ' is no longer in the states filed in UltraTax' ||
         case s.status when 'manual' then ', but a payment was entered for it.' else '.' end
    from filing_other_states s where s.filing_id = f.id and s.gone_at is not null
     and not exists (select 1 from flags x where x.filing_id = f.id and x.check_code = 'state_gone' and x.status = 'approved' and x.message like s.state || ' %');
$a$);
    execute d;
  end if;

  -- Enter in UltraTax: manual payments are not in UltraTax's payment screens
  d := pg_get_functiondef('request_enter_ultratax(uuid, text[], boolean)'::regprocedure);
  if position('manual_entry' in d) = 0 then
    d := replace(d, $a$and new_method in ('credit_card', 'check');$a$, $a$and new_method in ('credit_card', 'check') and not manual_entry;$a$);
    d := replace(d, $a$and efw_on_requested_at is not null and method is distinct from 'efw'$a$, $a$and efw_on_requested_at is not null and method is distinct from 'efw' and not manual_entry$a$);
    if position('manual_entry' in d) = 0 then raise exception 'request_enter_ultratax anchor missing'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('new_bank_plan(uuid)'::regprocedure);
  if position('manual_entry' in d) = 0 then
    d := replace(d, $a$pl.response = 'modified' and pl.new_method = 'efw'$a$, $a$pl.response = 'modified' and pl.new_method = 'efw' and not pl.manual_entry$a$);
    if position('manual_entry' in d) = 0 then raise exception 'new_bank_plan anchor missing'; end if;
    execute d;
  end if;
end $do$;

-- the client changes the bank / method of a manual payment: nothing to enter in UltraTax, use it as is
create or replace function manual_line_answer() returns trigger language plpgsql as $$
begin
  if new.manual_entry and new.response = 'modified' and (old.response is distinct from 'modified' or old.new_bank_id is distinct from new.new_bank_id) then
    if new.new_method = 'efw' then
      new.bank_routing_enc := new.new_routing_enc; new.bank_account_enc := new.new_account_enc;
      new.bank_type := new.new_account_type; new.bank_last4 := new.new_last4; new.method := 'efw';
      new.entered_in_ultratax_at := now();
    elsif new.new_method in ('credit_card', 'check') then
      new.method := new.new_method; new.bank_routing_enc := null; new.bank_account_enc := null; new.bank_type := null; new.bank_last4 := null;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists manual_line_answer on payment_lines;
create trigger manual_line_answer before update on payment_lines for each row execute function manual_line_answer();

-- admin: a payment entered by hand for a state (new or edit)
create or replace function save_manual_payment(p_filing uuid, p_state text, p_amount numeric, p_date date, p_method text, p_bank uuid)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare b bank_accounts; f filings; v_id uuid;
begin
  if coalesce(my_role()::text, '') <> 'admin' then raise exception 'Only the admin can do this.'; end if;
  if p_method not in ('efw', 'credit_card', 'check') then raise exception 'Choose a payment method.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the amount.'; end if;
  select * into f from filings where id = p_filing;
  if p_method = 'efw' then
    select * into b from bank_accounts where id = p_bank and entity_id = f.entity_id;
    if not found then raise exception 'Choose the bank account.'; end if;
  end if;
  insert into payment_lines (filing_id, department, tax_type, direction, amount, payment_date, method, efw_enabled, efile_on, manual_entry,
                             bank_routing_enc, bank_account_enc, bank_type, bank_last4, bank_source, pulled_at)
  values (p_filing, p_state, p_state || ' payment', 'due', p_amount, p_date, p_method, p_method = 'efw', true, true,
          case when p_method = 'efw' then b.routing_enc end, case when p_method = 'efw' then b.account_enc end,
          case when p_method = 'efw' then b.account_type end, case when p_method = 'efw' then b.last4 end,
          case when p_method = 'efw' then 'manual' end, now())
  on conflict (filing_id, department, tax_type, coalesce(owner, '')) do update set
    amount = excluded.amount, payment_date = excluded.payment_date, method = excluded.method, efw_enabled = excluded.efw_enabled,
    bank_routing_enc = excluded.bank_routing_enc, bank_account_enc = excluded.bank_account_enc, bank_type = excluded.bank_type,
    bank_last4 = excluded.bank_last4, bank_source = excluded.bank_source
  returning id into v_id;
  insert into filing_other_states (filing_id, state, status, decided_by, decided_at) values (p_filing, p_state, 'manual', auth.uid(), now())
  on conflict (filing_id, state) do update set status = 'manual', decided_by = auth.uid(), decided_at = now();
  delete from flags where filing_id = p_filing and check_code = 'new_state' and status = 'open' and message like 'New state ' || p_state || ':%';
  insert into activity_log (filing_id, entity_id, actor, action, details)
  values (p_filing, f.entity_id, auth.uid(), 'manual_payment_saved',
          jsonb_build_object('state', p_state, 'amount', to_char(p_amount, 'FM$999,999,990.00'), 'method', p_method));
  return v_id;
end $$;
revoke all on function save_manual_payment(uuid, text, numeric, date, text, uuid) from public, anon;
grant execute on function save_manual_payment(uuid, text, numeric, date, text, uuid) to authenticated;

-- admin: nothing due / undo / remove a state
create or replace function set_other_state(p_filing uuid, p_state text, p_action text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(my_role()::text, '') <> 'admin' then raise exception 'Only the admin can do this.'; end if;
  if p_action = 'nothing_due' then
    delete from payment_lines where filing_id = p_filing and department = p_state and manual_entry;
    update filing_other_states set status = 'nothing_due', decided_by = auth.uid(), decided_at = now() where filing_id = p_filing and state = p_state;
    delete from flags where filing_id = p_filing and check_code = 'new_state' and status = 'open' and message like 'New state ' || p_state || ':%';
  elsif p_action = 'undo' then
    delete from payment_lines where filing_id = p_filing and department = p_state and manual_entry;
    update filing_other_states set status = 'pending', decided_by = null, decided_at = null where filing_id = p_filing and state = p_state;
    insert into flags (filing_id, check_code, message) values (p_filing, 'new_state', 'New state ' || p_state || ': enter the payment or mark nothing due.');
  elsif p_action = 'remove' then
    delete from payment_lines where filing_id = p_filing and department = p_state and manual_entry;
    delete from filing_other_states where filing_id = p_filing and state = p_state;
    delete from flags where filing_id = p_filing and check_code in ('new_state', 'state_gone') and status = 'open' and message like '%' || p_state || ' %';
  else
    raise exception 'Unknown action.';
  end if;
  insert into activity_log (filing_id, actor, action, details)
  values (p_filing, auth.uid(), 'state_' || p_action, jsonb_build_object('state', p_state));
end $$;
revoke all on function set_other_state(uuid, text, text) from public, anon;
grant execute on function set_other_state(uuid, text, text) to authenticated;
