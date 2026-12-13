-- 0073: PTET ownership link.
--  entity_owners: a business entity (1065 / 1120-S) -> each owner's client group + that owner's %.
--    A partner who isn't a client is not stored: the site shows "Other partner" with what's left of 100%.
--  entity_ptet: NY PTET per business entity and tax year, entered by hand from the NYS PTET website.
--  The owner's NYS (1040) plan finds his entities through his client group.
-- Return types: entities with no return type get it from the 2025 data-mining loads (1065 file / 1040 file).

create table if not exists entity_owners (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references entities(id) on delete cascade,
  owner_group_id uuid not null references client_groups(id) on delete cascade,
  pct numeric(7,4) not null check (pct > 0 and pct <= 100),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (entity_id, owner_group_id)
);
create index if not exists entity_owners_group on entity_owners (owner_group_id);

create or replace function entity_owners_total() returns trigger language plpgsql set search_path = public as $$
begin
  if (select sum(pct) from entity_owners where entity_id = new.entity_id) > 100 then
    raise exception 'The owners add up to more than 100%%.';
  end if;
  return new;
end $$;
drop trigger if exists entity_owners_total on entity_owners;
create constraint trigger entity_owners_total after insert or update on entity_owners
  deferrable initially immediate for each row execute function entity_owners_total();

create table if not exists entity_ptet (
  entity_id uuid not null references entities(id) on delete cascade,
  tax_year int not null check (tax_year between 2020 and 2100),
  elected boolean not null default true,
  liability numeric(14,2),   -- PTET on the filed return (NYS website)
  payments numeric(14,2),    -- PTET estimated payments made for the year
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  primary key (entity_id, tax_year)
);

alter table entity_owners enable row level security;
alter table entity_ptet enable row level security;
drop policy if exists read_all on entity_owners;
drop policy if exists admin_write on entity_owners;
drop policy if exists read_all on entity_ptet;
drop policy if exists admin_write on entity_ptet;
create policy read_all on entity_owners for select using (is_firm_user());
create policy admin_write on entity_owners for all using (is_firm_user() and my_role()::text = 'admin') with check (is_firm_user() and my_role()::text = 'admin');
create policy read_all on entity_ptet for select using (is_firm_user());
create policy admin_write on entity_ptet for all using (is_firm_user() and my_role()::text = 'admin') with check (is_firm_user() and my_role()::text = 'admin');
grant select, insert, update, delete on entity_owners, entity_ptet to authenticated;

update entities e set return_type = '1065'
 where e.return_type is null
   and exists (select 1 from prior_year_amounts a where a.entity_id = e.id and a.source = 'UltraTax Data Mining 2025'
                 and a.tax_type in ('UBT tax', 'IT-204-LL fee', 'Filing fee', 'CBT-1065 tax', 'PART-200-T due', 'Nonresident partners', 'CBT-206 paid', 'PART-200-T filed', 'CBT-206 filed'))
   and not exists (select 1 from prior_year_amounts a where a.entity_id = e.id and a.tax_type = 'AGI');
update entities e set return_type = '1040'
 where e.return_type is null
   and exists (select 1 from prior_year_amounts a where a.entity_id = e.id and a.source = 'UltraTax Data Mining 2025' and a.tax_type = 'AGI');

-- the NYS plan of an owner: "No PTET expected this year" (null = no PTET entities when the plan was made)
alter table payment_plans add column if not exists ptet_expected boolean;
