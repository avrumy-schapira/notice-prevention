-- 0067: an extension can have a DocuSign too (added on the filing). Returns always sign.
alter table filings add column if not exists sign_needed boolean not null default false;

-- the client page knows whether this filing is signed
do $d$ declare s text := pg_get_functiondef('portal_get(text)'::regprocedure); begin
  if md5(s) <> '9848a3a26cffa8432292d9c96c6d8802' then raise exception 'portal_get differs'; end if;
  if position($o$    'sign_status', f.sign_status, 'signed_at', f.signed_at,$o$ in s) = 0 then raise exception 'portal_get anchor'; end if;
  s := replace(s, $o$    'sign_status', f.sign_status, 'signed_at', f.signed_at,$o$,
                  $n$    'sign_status', f.sign_status, 'signed_at', f.signed_at, 'sign_needed', f.stage = 'return' or f.sign_needed,$n$);
  execute s;
end $d$;
