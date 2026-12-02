-- 0056: client link Cancel (the link stops working right away). Renew / Resend are in the send-email function.
alter table client_links add column if not exists cancelled_at timestamptz;
alter table client_links add column if not exists cancelled_by uuid references profiles(id);

do $d$ declare s text := pg_get_functiondef('portal_get(text)'::regprocedure); begin
  if md5(s) <> '7eb8ed9b30fc26e276925d110a73cd65' then raise exception 'portal_get differs'; end if;
  if position($o$when l.used_at is not null then 'used' when l.expires_at < now() then 'expired'$o$ in s) = 0 then raise exception 'portal_get anchor'; end if;
  s := replace(s, $o$when l.used_at is not null then 'used' when l.expires_at < now() then 'expired'$o$,
                  $n$when l.used_at is not null then 'used' when l.cancelled_at is not null then 'cancelled' when l.expires_at < now() then 'expired'$n$);
  execute s;
end $d$;

do $d$ declare s text := pg_get_functiondef('portal_submit(text,jsonb)'::regprocedure); begin
  if md5(s) <> '3a64982fb4006e222ed9e2d624d6c05c' then raise exception 'portal_submit differs'; end if;
  if position($o$  if l.expires_at < now() then raise exception 'This link has expired. Please call us.'; end if;$o$ in s) = 0 then raise exception 'portal_submit anchor'; end if;
  s := replace(s, $o$  if l.expires_at < now() then raise exception 'This link has expired. Please call us.'; end if;$o$,
                  $n$  if l.cancelled_at is not null then raise exception 'This link is no longer active. Please call us.'; end if;
  if l.expires_at < now() then raise exception 'This link has expired. Please call us.'; end if;$n$);
  execute s;
end $d$;

-- admin only: an open link stops working now
create or replace function cancel_client_link(p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare l client_links; f filings;
begin
  if my_role() is distinct from 'admin' then raise exception 'Only the admin can cancel a client link.'; end if;
  select * into l from client_links where token = p_token for update;
  if not found then raise exception 'Link not found.'; end if;
  if l.used_at is not null then raise exception 'The client already answered this link.'; end if;
  if l.cancelled_at is not null then return; end if;
  update client_links set cancelled_at = now(), cancelled_by = auth.uid() where token = p_token;
  select * into f from filings where id = l.filing_id;
  insert into activity_log (filing_id, entity_id, actor, action, details)
  values (f.id, f.entity_id, auth.uid(), 'link_cancelled', jsonb_build_object('link', case l.purpose when 'review' then 'Payment review' else 'Did it go through' end));
end $$;
revoke all on function cancel_client_link(text) from public, anon;
grant execute on function cancel_client_link(text) to authenticated;
