-- 0062: signing is prepared in DocuSign by the preparer: preparing (draft) -> ready (prepared, client can sign)
alter table filings drop constraint if exists filings_sign_status_chk;
alter table filings add constraint filings_sign_status_chk check (sign_status in ('not_sent', 'preparing', 'ready', 'sent', 'signed', 'declined', 'voided', 'error'));
