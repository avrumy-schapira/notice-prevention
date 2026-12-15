-- Confirm a payment went through (seen on the online transcript, or the client sees the transfer).
-- Anyone at the firm can confirm. Plan payments use confirmation_received, return payments 'verified'.
alter table recorded_payments add column if not exists confirmed_at timestamptz;
alter table recorded_payments add column if not exists confirmed_by uuid references profiles(id);
alter table plan_payments add column if not exists confirmed_at timestamptz;
alter table plan_payments add column if not exists confirmed_by uuid references profiles(id);

create or replace function confirm_payment(p_kind text, p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_firm_user() then raise exception 'not allowed'; end if;
  if p_kind = 'plan' then
    update plan_payments set confirmation_received = true, confirmed_at = now(), confirmed_by = auth.uid() where id = p_id and status = 'made';
  elsif p_kind = 'one_time' then
    update recorded_payments set confirmed_at = now(), confirmed_by = auth.uid() where id = p_id;
  elsif p_kind = 'line' then
    perform set_payment_status(p_id, 'verified');
  else
    raise exception 'bad kind';
  end if;
  if not found and p_kind <> 'line' then raise exception 'payment not found'; end if;
end $$;
revoke all on function confirm_payment(text, uuid) from public;
grant execute on function confirm_payment(text, uuid) to authenticated;
