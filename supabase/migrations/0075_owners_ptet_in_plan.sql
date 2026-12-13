-- 0075: owners and PTET are entered in the PTET part of a business's payment plan (no separate tab).
-- Whoever can make a payment plan can save them (same as payment_plans: any firm user).
drop policy if exists admin_write on entity_owners;
drop policy if exists admin_write on entity_ptet;
drop policy if exists staff_write on entity_owners;
drop policy if exists staff_write on entity_ptet;
create policy staff_write on entity_owners for all using (is_firm_user()) with check (is_firm_user());
create policy staff_write on entity_ptet for all using (is_firm_user()) with check (is_firm_user());
