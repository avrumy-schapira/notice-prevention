-- 0057: signing prep (before DocuSign is connected)
--  * one signer per client (gets the email with the button); everyone else gets a copy without it
--  * documents for signing per filing: return pages to read + authorization forms to sign (private storage)
--  * signing status on the filing (DocuSign fills it in later)
--  * the portal's Signatures tab gets the documents and the status

alter table email_recipients add column if not exists is_signer boolean not null default false;

alter table filings add column if not exists sign_status text not null default 'not_sent';
do $c$ begin
  if not exists (select 1 from pg_constraint where conname = 'filings_sign_status_chk') then
    alter table filings add constraint filings_sign_status_chk check (sign_status in ('not_sent', 'sent', 'signed', 'declined', 'voided', 'error'));
  end if;
end $c$;
alter table filings add column if not exists sign_sent_at timestamptz;
alter table filings add column if not exists signed_at timestamptz;
alter table filings add column if not exists sign_error text;
alter table filings add column if not exists ds_envelope_id text;

create table if not exists filing_documents (
  id          uuid primary key default gen_random_uuid(),
  filing_id   uuid not null references filings(id) on delete cascade,
  kind        text not null check (kind in ('return', 'authorization')),
  name        text not null,
  path        text not null,
  size        bigint,
  uploaded_by uuid references profiles(id),
  created_at  timestamptz not null default now()
);
create index if not exists filing_documents_filing on filing_documents (filing_id);
alter table filing_documents enable row level security;
drop policy if exists firm_all on filing_documents;
create policy firm_all on filing_documents for all using (is_firm_user()) with check (is_firm_user());
grant select, insert, delete on filing_documents to authenticated;
grant all on filing_documents to service_role;

-- private bucket for the PDFs (only firm users; the client never gets a file link from here)
do $s$ begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public) values ('filing-docs', 'filing-docs', false) on conflict (id) do nothing;
    execute 'drop policy if exists filing_docs_firm on storage.objects';
    execute $p$create policy filing_docs_firm on storage.objects for all to authenticated
             using (bucket_id = 'filing-docs' and public.is_firm_user()) with check (bucket_id = 'filing-docs' and public.is_firm_user())$p$;
  end if;
end $s$;

-- portal: signing status and the document names (no files)
do $d$ declare s text := pg_get_functiondef('portal_get(text)'::regprocedure); begin
  if md5(s) <> '8cbcdf991129c0a398e37eec8214fcf5' then raise exception 'portal_get differs'; end if;
  if position($o$'update', l.line_ids is not null, 'lines', lines,$o$ in s) = 0 then raise exception 'portal_get anchor'; end if;
  s := replace(s, $o$'update', l.line_ids is not null, 'lines', lines,$o$,
  $n$'update', l.line_ids is not null, 'lines', lines,
    'sign_status', f.sign_status, 'signed_at', f.signed_at,
    'docs', case when l.purpose = 'review' then
      (select coalesce(jsonb_agg(jsonb_build_object('name', d.name, 'kind', d.kind) order by d.kind desc, d.created_at), '[]'::jsonb)
         from filing_documents d where d.filing_id = f.id)
      else '[]'::jsonb end,$n$);
  execute s;
end $d$;
