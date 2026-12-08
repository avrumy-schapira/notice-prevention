-- 0068: prior-year data from the UltraTax data mining (2025, 1040).
-- prior_year_amounts: per department, tax_type 'Total tax' (IRS 1040 ln 24 / NY IT-201/203 / NJ line 47), 'AGI' (IRS 1040 ln 11), 'Extension payment'.
-- last_used_banks: the federal bank, and a state bank only when it differs; encrypted, last 4 shown.
alter table last_used_banks add column if not exists department text check (department in ('IRS', 'NYS', 'NYC', 'NJ'));
alter table last_used_banks add column if not exists tax_year int;
alter table last_used_banks drop constraint if exists last_used_banks_source_check;
alter table last_used_banks add constraint last_used_banks_source_check check (source in ('client_modify', 'scheduled_payments', 'manual', 'data_mining'));
alter table last_used_banks enable row level security;
