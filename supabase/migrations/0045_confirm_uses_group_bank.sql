-- 0045: payments to the same state use one bank. On an update link, a payment confirmed after another
-- payment in its group already got a new bank from the client uses that same bank (no "one bank" error).
do $d$ declare s text := pg_get_functiondef('portal_submit(text,jsonb)'::regprocedure); begin
  if position($o0$declare l client_links; f filings; a jsonb; pl payment_lines;$o0$ in s) = 0 then raise exception 'declare not found'; end if;
  s := replace(s, $o0$declare l client_links; f filings; a jsonb; pl payment_lines;$o0$,
                  $n0$declare l client_links; f filings; a jsonb; pl payment_lines; sib payment_lines; rt text;$n0$);
  if position($o1$    if a->>'action' = 'confirm' then
      update payment_lines set response = 'confirmed', responded_at = now() where id = pl.id;
$o1$ in s) = 0 then raise exception 'confirm branch not found'; end if;
  s := replace(s, $o1$    if a->>'action' = 'confirm' then
      update payment_lines set response = 'confirmed', responded_at = now() where id = pl.id;
$o1$, $n1$    if a->>'action' = 'confirm' then
      -- same state, one bank: another payment in this group already has the client's new bank -> this one uses it too
      select return_type into rt from entities where id = f.entity_id;
      select s2.* into sib from payment_lines s2
       where s2.filing_id = f.id and s2.id <> pl.id and s2.response = 'modified' and s2.new_method = 'efw'
         and bank_group(s2.department, s2.owner, rt) = bank_group(pl.department, pl.owner, rt)
       order by s2.responded_at desc limit 1;
      if sib.id is not null and (pl.method = 'efw' or pl.direction = 'refund' or pl.efw_on_requested_at is not null) then
        update payment_lines set response = 'modified', responded_at = now(), new_method = 'efw', new_bank_id = sib.new_bank_id,
               new_routing_enc = sib.new_routing_enc, new_account_enc = sib.new_account_enc, new_account_type = sib.new_account_type,
               new_last4 = sib.new_last4, entered_in_ultratax_at = sib.entered_in_ultratax_at
         where id = pl.id;
      else
        update payment_lines set response = 'confirmed', responded_at = now() where id = pl.id;
      end if;
$n1$);
  execute s;
end $d$;
