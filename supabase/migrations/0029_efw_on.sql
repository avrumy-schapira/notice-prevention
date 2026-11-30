-- 0029: suppressed payments — the preparer decides: approved (intentional) or "Turn on in UltraTax".
-- "Turn on" only marks the payment; the next Enter in UltraTax sends it in efw_on and the agent turns withdrawal on.

alter table payment_lines add column if not exists efw_on_requested_at timestamptz;
alter table payment_lines add column if not exists efw_on_requested_by uuid references profiles(id);

-- admin: mark / unmark a suppressed payment to be turned on at the next Enter in UltraTax
create or replace function request_efw_on(p_flag uuid, p_on boolean default true) returns void
language plpgsql security definer set search_path = public as $$
declare fl flags; pl payment_lines;
begin
  if coalesce(my_role()::text, '') <> 'admin' then raise exception 'Only the admin can do this.'; end if;
  select * into fl from flags where id = p_flag;
  if not found or fl.check_code <> 'not_efw' or fl.status <> 'open' then raise exception 'This check can’t be turned on in UltraTax.'; end if;
  select * into pl from payment_lines where id = fl.payment_line_id;
  if pl.efile_suppressed then raise exception 'E-file is suppressed for this return. The agent can’t turn e-file on yet: fix it in UltraTax by hand.'; end if;
  if pl.response = 'modified' and pl.new_method in ('credit_card', 'check') then raise exception 'The client said they pay this by %.', replace(pl.new_method, '_', ' '); end if;
  update payment_lines set efw_on_requested_at = case when p_on then now() end, efw_on_requested_by = case when p_on then auth.uid() end where id = pl.id;
  insert into activity_log (filing_id, actor, action, details)
  values (fl.filing_id, auth.uid(), case when p_on then 'turn_on_requested' else 'turn_on_cancelled' end,
          jsonb_build_object('payment', line_name(pl.department, pl.tax_type) || ' ' || to_char(pl.amount, 'FM$999,999,990')));
end $$;
revoke all on function request_efw_on(uuid, boolean) from public, anon;
grant execute on function request_efw_on(uuid, boolean) to authenticated;

-- a payment marked "turn on" is a direct debit for the client: if the email said otherwise, it changed since
create or replace function line_changed(pl payment_lines) returns boolean language sql stable as $$
  select pl.sent_amount is null
      or pl.amount is distinct from pl.sent_amount
      or (pl.direction = 'due' and pl.method = 'efw' and pl.payment_date is distinct from pl.sent_payment_date)
      or (pl.efw_on_requested_at is not null and pl.sent_method is distinct from 'efw')
$$;

do $do$
declare d text;
begin
  -- Enter in UltraTax: efw_on = the payments marked "turn on", with the date the client confirmed (or the due date)
  d := pg_get_functiondef('request_enter_ultratax(uuid, text[], boolean)'::regprocedure);
  if position('efw_on' in d) = 0 then
    d := replace(d, 'noefw jsonb; noefw_show jsonb;', 'noefw jsonb; noefw_show jsonb; efwon jsonb; efwon_show jsonb;');
    if position($a$  if not p_create then return jsonb_build_object('banks', plan->'masked', 'no_efw', noefw_show); end if;$a$ in d) = 0 then raise exception 'request_enter_ultratax anchor 1 missing'; end if;
    d := replace(d, $a$  if not p_create then return jsonb_build_object('banks', plan->'masked', 'no_efw', noefw_show); end if;$a$,
$a$  -- suppressed payments the preparer said were not intentional ("Turn on in UltraTax"): the agent turns withdrawal ON
  select coalesce(jsonb_agg(jsonb_build_object('dept', ut_dept(department), 'form', ut_form(tax_type),
                                               'date', to_char(coalesce(sent_payment_date, payment_date, filing_due_date(p_filing)), 'MM/DD/YYYY')) order by department, tax_type), '[]'::jsonb),
         coalesce(jsonb_agg(line_name(department, tax_type) || ' ' || to_char(amount, 'FM$999,999,990') || ' on ' ||
                            to_char(coalesce(sent_payment_date, payment_date, filing_due_date(p_filing)), 'MM/DD/YYYY') order by department, tax_type), '[]'::jsonb)
    into efwon, efwon_show
    from payment_lines where filing_id = p_filing and direction = 'due' and efw_on_requested_at is not null and method is distinct from 'efw'
     and not (response = 'modified' and new_method in ('credit_card', 'check'));
  if not p_create then return jsonb_build_object('banks', plan->'masked', 'no_efw', noefw_show, 'efw_on', efwon_show); end if;$a$);
    if position($a$ else jsonb_build_object('no_efw', noefw) end;$a$ in d) = 0 then raise exception 'request_enter_ultratax anchor 2 missing'; end if;
    d := replace(d, $a$ else jsonb_build_object('no_efw', noefw) end;$a$,
                    $a$ else jsonb_build_object('no_efw', noefw) end
         || case when efwon = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('efw_on', efwon) end;$a$);
    execute d;
  end if;

  -- a pull that shows withdrawal on: the "turn on" is done
  d := pg_get_functiondef('pull_apply(bigint)'::regprocedure);
  if position('efw_on_requested_at' in d) = 0 then
    if position('  -- lines no longer in UltraTax (and not answered by the client) go away' in d) = 0 then raise exception 'pull_apply anchor missing'; end if;
    d := replace(d, '  -- lines no longer in UltraTax (and not answered by the client) go away',
$a$  update payment_lines set efw_on_requested_at = null, efw_on_requested_by = null
   where filing_id = f.id and efw_on_requested_at is not null and method = 'efw';
  -- lines no longer in UltraTax (and not answered by the client) go away$a$);
    execute d;
  end if;
end $do$;

-- client page: a payment marked "turn on" shows as direct debit (on the date in the email, or the due date)
do $do$
declare d text;
begin
  d := pg_get_functiondef('portal_get(text)'::regprocedure);
  if position('efw_on_requested_at' in d) = 0 then
    if position($a$'method', pl.method, 'last4', pl.bank_last4, 'payment_date', pl.payment_date,$a$ in d) = 0 then raise exception 'portal_get anchor missing'; end if;
    d := replace(d, $a$'method', pl.method, 'last4', pl.bank_last4, 'payment_date', pl.payment_date,$a$,
      $a$'method', case when pl.efw_on_requested_at is not null and pl.direction = 'due' then 'efw' else pl.method end, 'last4', pl.bank_last4,
           'payment_date', case when pl.efw_on_requested_at is not null and pl.direction = 'due' then coalesce(pl.sent_payment_date, pl.payment_date, filing_due_date(f.id)) else pl.payment_date end,$a$);
    execute d;
  end if;
end $do$;
