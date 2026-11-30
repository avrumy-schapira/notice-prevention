-- 0039: UltraTax field audit
-- (A) what the client was sent (sent_*) is frozen: it only changes when an email goes out (the same update sets response = 'waiting')
create or replace function payment_lines_sent_frozen() returns trigger language plpgsql as $$
begin
  if new.response is distinct from 'waiting'
     and (new.sent_amount is distinct from old.sent_amount or new.sent_method is distinct from old.sent_method
          or new.sent_payment_date is distinct from old.sent_payment_date or new.sent_bank_last4 is distinct from old.sent_bank_last4
          or new.sent_routing_enc is distinct from old.sent_routing_enc or new.sent_account_enc is distinct from old.sent_account_enc
          or new.sent_bank_type is distinct from old.sent_bank_type) then
    new.sent_amount := old.sent_amount; new.sent_method := old.sent_method; new.sent_payment_date := old.sent_payment_date;
    new.sent_bank_last4 := old.sent_bank_last4; new.sent_routing_enc := old.sent_routing_enc;
    new.sent_account_enc := old.sent_account_enc; new.sent_bank_type := old.sent_bank_type;
  end if;
  return new;
end $$;
drop trigger if exists payment_lines_sent_frozen on payment_lines;
create trigger payment_lines_sent_frozen before update on payment_lines for each row execute function payment_lines_sent_frozen();

-- (B) 1040 Form 4868: ELF f14 suppresses only the return's withdrawal
update pull_rules set pay_suppress = array_remove(pay_suppress, 'ELF:14')
 where department = 'IRS' and stage = 'extension' and '1040' = any(return_types);

-- (C) Bank:40 / Ext:15 only change the filing-instruction letter; a blank field read as 0 caused false flags
update pull_rules set method_field = null, method_efw = null where method_field in ('Bank:40', 'Ext:15');

-- (D) federal ELF "Suppress the creation of": f2 = state e-files, f3 = federal e-file, f4 = both (1040 only)
update pull_rules set efile_suppress = case when '1040' = any(return_types) then '{ELF:3,ELF:4}'::text[] else '{ELF:3}'::text[] end
 where department = 'IRS';
update pull_rules r set efile_suppress = (
    select array_agg(distinct x order by x) from unnest(r.efile_suppress || '{ELF:2}'::text[]
      || case when '1040' = any(r.return_types) then '{ELF:4}'::text[] else '{}'::text[] end) x)
 where department <> 'IRS';
