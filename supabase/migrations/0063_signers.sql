-- 0063: who signs is set on the work (taxpayer, and spouse on a joint 1040), and the DocuSign template used
alter table filings add column if not exists signers jsonb;
alter table filings add column if not exists ds_template_id text;
alter table filings add column if not exists ds_template_name text;
