-- 0069: the 2025 data-mining banks become saved bank accounts (the client page's "use a different account" list and the filing page).
-- upsert_bank merges with an account already saved for the client; source 'ultratax'. last_used_at is not set (no "bank changed" checks from this).
select upsert_bank(b.entity_id, bank_dec(b.routing_enc), bank_dec(b.account_enc), b.account_type, 'ultratax')
  from last_used_banks b
 where b.source = 'data_mining' and b.tax_year = 2025;
