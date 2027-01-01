-- 0112: Settings reads mail_senders.display_name (the table has column-level read grants; the token column stays hidden)
grant select (display_name) on mail_senders to authenticated;
