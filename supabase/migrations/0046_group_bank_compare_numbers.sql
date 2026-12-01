-- 0046: "one bank per state" compares the actual bank numbers. A client who "changes" one NJ payment to the
-- bank already in UltraTax and confirms the other NJ payment gave one bank, not two.
create or replace function bank_group_conflict(p_filing uuid) returns text
language sql stable security definer set search_path = public, extensions as $$
  select bank_group_name(g) from (
    select bank_group(pl.department, pl.owner, e.return_type) g,
           count(distinct case when pl.response = 'modified' and pl.new_method = 'efw'
                                 then bank_dec(pl.new_routing_enc) || '|' || bank_dec(pl.new_account_enc)
                               when pl.response = 'confirmed' and pl.method = 'efw'
                                 then bank_dec(pl.bank_routing_enc) || '|' || bank_dec(pl.bank_account_enc) end) n_banks
      from payment_lines pl join filings f on f.id = pl.filing_id join entities e on e.id = f.entity_id
     where pl.filing_id = p_filing
     group by 1) x
   where n_banks > 1
   limit 1
$$;
revoke all on function bank_group_conflict(uuid) from public, anon, authenticated;
