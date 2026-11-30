-- 0028: "Send update" — payments added or changed after the review email go to the client as a short
-- reply in the same email thread; the client's link opens only those payments (the rest show as answered).

-- 1) a payment the client hasn't seen as it is now: not in the email, or amount / direct-debit date changed since
create or replace function line_changed(pl payment_lines) returns boolean language sql stable as $$
  select pl.sent_amount is null
      or pl.amount is distinct from pl.sent_amount
      or (pl.direction = 'due' and pl.method = 'efw' and pl.payment_date is distinct from pl.sent_payment_date)
$$;

-- 2) the update email + its link
alter table email_templates drop constraint if exists email_templates_kind_check;
alter table email_templates add constraint email_templates_kind_check check (kind in ('review', 'reminder', 'paid_check', 'update'));
insert into email_templates (kind, subject, body) values ('update', 'Update: your {filing} payments',
'Dear {client},

One update to the payments in our email:

{payments}

{pay_yourself}

Please click below to confirm it, or to change the bank account or payment method.

{button}

Thank you,
Schapira CPA, P.C.')
on conflict (kind) do nothing;

alter table client_links add column if not exists line_ids uuid[];      -- null = every payment on the return
alter table email_log add column if not exists thread_id text;          -- Gmail thread, to reply in it
alter table email_log add column if not exists message_id text;         -- our Message-ID header, so the client's mail app threads the reply

-- 3) portal: the update link opens only its payments
do $do$
declare d text;
begin
  d := pg_get_functiondef('portal_get(text)'::regprocedure);
  if position('''locked''' in d) = 0 then
    if position($a$'response', pl.response,$a$ in d) = 0 then raise exception 'portal_get anchor missing'; end if;
    d := replace(d, $a$'response', pl.response,$a$, $a$'locked', l.line_ids is not null and not (pl.id = any(l.line_ids)), 'response', pl.response,$a$);
    if position($a$'stage', f.stage,$a$ in d) = 0 then raise exception 'portal_get anchor 2 missing'; end if;
    d := replace(d, $a$'stage', f.stage,$a$, $a$'stage', f.stage, 'update', l.line_ids is not null,$a$);
    execute d;
  end if;

  d := pg_get_functiondef('portal_submit(text, jsonb)'::regprocedure);
  if position('l.line_ids' in d) = 0 then
    if position($a$    if not found then raise exception 'Unknown payment.'; end if;$a$ in d) = 0 then raise exception 'portal_submit anchor 1 missing'; end if;
    d := replace(d, $a$    if not found then raise exception 'Unknown payment.'; end if;$a$,
                    $a$    if not found or (l.line_ids is not null and not (pl.id = any(l.line_ids))) then raise exception 'Unknown payment.'; end if;$a$);
    if position($a$  if n < (select count(*) from payment_lines where filing_id = f.id) then$a$ in d) = 0 then raise exception 'portal_submit anchor 2 missing'; end if;
    d := replace(d, $a$  if n < (select count(*) from payment_lines where filing_id = f.id) then$a$,
                    $a$  if n < (select count(*) from payment_lines where filing_id = f.id and (l.line_ids is null or id = any(l.line_ids))) then$a$);
    if position($a$  update client_links set used_at = now() where token = p_token;$a$ in d) = 0 then raise exception 'portal_submit anchor 3 missing'; end if;
    d := replace(d, $a$  update client_links set used_at = now() where token = p_token;$a$,
$a$  if l.line_ids is not null then
    -- update answered: a new bank / method now has to be entered again; otherwise the earlier entry stands
    if ach or meth then update filings set ultratax_entered_at = null where id = f.id; end if;
    -- status from every answered payment, not just this update
    ach := ach or exists (select 1 from payment_lines where filing_id = f.id and response = 'modified' and new_method = 'efw' and entered_in_ultratax_at is null);
    meth := meth or exists (select 1 from payment_lines where filing_id = f.id and response = 'modified' and new_method in ('credit_card', 'check') and method = 'efw');
  end if;
  -- the client answered these payments: final pull checks about them are settled
  delete from flags where filing_id = f.id and status = 'open' and check_code in ('final_new', 'final_amount', 'final_date')
     and (l.line_ids is null or payment_line_id = any(l.line_ids));
  update client_links set used_at = now() where token = p_token;$a$);
    execute d;
  end if;
end $do$;

-- 4) final pull: clearer wording for a payment that wasn't in the email
do $do$
declare d text;
begin
  d := pg_get_functiondef('pull_apply(bigint)'::regprocedure);
  if position(' was not in the email the client answered.' in d) > 0 then
    d := replace(d, ' was not in the email the client answered.', ' was added after the email was sent.');
    execute d;
  end if;
end $do$;
update flags set message = replace(message, ' was not in the email the client answered.', ' was added after the email was sent.')
 where check_code = 'final_new' and status = 'open';
