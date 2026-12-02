-- 0055: client portal: the entity's saved bank accounts are offered (last 4 only), and the client can pick one
-- instead of typing the numbers again. The numbers never leave the database.
do $d$ declare s text := pg_get_functiondef('portal_get(text)'::regprocedure); begin
  if md5(s) <> 'aa1c34ec755da29456fe9646a7e58bdc' then raise exception 'portal_get differs'; end if;
  if position($o$'update', l.line_ids is not null, 'lines', lines);$o$ in s) = 0 then raise exception 'portal_get anchor'; end if;
  s := replace(s, $o$'update', l.line_ids is not null, 'lines', lines);$o$,
  $n$'update', l.line_ids is not null, 'lines', lines,
    'banks', case when l.purpose = 'review' and st = 'open' then
      (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'last4', b.last4, 'type', coalesce(b.account_type, 'checking'))
                                 order by b.last_used_at desc nulls last, b.created_at desc), '[]'::jsonb)
         from bank_accounts b where b.entity_id = e.id and b.retired_at is null and b.account_enc is not null and b.routing_enc is not null)
      else '[]'::jsonb end);$n$);
  execute s;
end $d$;

do $d$ declare s text := pg_get_functiondef('portal_submit(text,jsonb)'::regprocedure); begin
  if md5(s) <> 'afacb682c5fd6329cd8e8ce6839eff73' then raise exception 'portal_submit differs'; end if;
  s := replace(s, $o$bid uuid; t text;$o$, $n$bid uuid; t text; ba bank_accounts;$n$);
  if position($o$      if coalesce(a->>'method', 'efw') = 'efw' then
        if not valid_routing(a->>'routing')$o$ in s) = 0 then raise exception 'portal_submit anchor'; end if;
  s := replace(s, $o$      if coalesce(a->>'method', 'efw') = 'efw' then
        if not valid_routing(a->>'routing')$o$, $n$      if coalesce(a->>'method', 'efw') = 'efw' and a ? 'bank_id' then
        -- a bank already saved for this entity, picked by its last 4
        select * into ba from bank_accounts where id = (a->>'bank_id')::uuid and entity_id = f.entity_id and retired_at is null;
        if not found then raise exception 'That saved account is no longer available. Please choose another one.'; end if;
        update payment_lines set response = 'modified', responded_at = now(), new_method = 'efw', new_bank_id = ba.id,
               new_routing_enc = ba.routing_enc, new_account_enc = ba.account_enc,
               new_account_type = coalesce(ba.account_type, 'checking'), new_last4 = ba.last4
         where id = pl.id;
        ach := true;
      elsif coalesce(a->>'method', 'efw') = 'efw' then
        if not valid_routing(a->>'routing')$n$);
  execute s;
end $d$;
