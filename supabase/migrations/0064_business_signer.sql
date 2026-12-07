-- 0064: who signs for a business (1065 / 1120-S / 1120) when the client group doesn't say (one owner in the group); kept on the client
alter table entities add column if not exists signer_name text;
