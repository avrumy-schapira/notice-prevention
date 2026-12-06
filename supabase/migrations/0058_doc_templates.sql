-- 0058: each authorization form on a filing is matched to a DocuSign template (picked on the filing)
alter table filing_documents add column if not exists ds_template_id text;
alter table filing_documents add column if not exists ds_template_name text;
grant update (ds_template_id, ds_template_name) on filing_documents to authenticated;
