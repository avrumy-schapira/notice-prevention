-- Richelle's morning "payments due today" email lists only the payments we make (who_pays = 'richelle'), not the client's
do $do$
declare s text;
begin
  s := pg_get_functiondef('estimate_emails_due()'::regprocedure);
  if position('p.who_pays = ''richelle''' in s) > 0 then return; end if;
  if position('pl.entity_id, pl.remind_client' in s) = 0 or position('where p.staff_notice_at is null and p.due_date = today.d' in s) = 0 then
    raise exception 'estimate_emails_due anchor';
  end if;
  s := replace(s, 'pl.entity_id, pl.remind_client', 'pl.entity_id, pl.remind_client, coalesce(pp.who_pays, pl.who_pays) who_pays');
  s := replace(s, 'where p.staff_notice_at is null and p.due_date = today.d', 'where p.staff_notice_at is null and p.due_date = today.d and p.who_pays = ''richelle''');
  execute s;
end $do$;
