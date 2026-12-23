-- NJ BAIT (Pass-Through Business Alternative Income Tax) on the payment plan, like NY PTET:
-- department 'BAIT NJ', schedule 'bait' (PTE-150: Apr 15, Jun 15, Sep 15, Jan 15), minimum 100% of last year's BAIT (PTE-160 exception 1).
-- Last year's PTET / BAIT is kept per state.
alter table entity_ptet add column if not exists state text not null default 'NY';
alter table entity_ptet drop constraint if exists entity_ptet_state_check;
alter table entity_ptet add constraint entity_ptet_state_check check (state in ('NY', 'NJ'));
alter table entity_ptet drop constraint if exists entity_ptet_pkey;
alter table entity_ptet add primary key (entity_id, tax_year, state);

alter table payment_plans drop constraint if exists payment_plans_schedule_check;
alter table payment_plans add constraint payment_plans_schedule_check check (schedule in ('individual', 'corporation', 'ny_corp', 'ptet', 'bait'));

-- the "raise the plan" check never looks at PTET or BAIT plans
do $do$
declare s text;
begin
  s := pg_get_functiondef('plan_safe_harbor_check(uuid,integer)'::regprocedure);
  if position($o$p.schedule <> 'ptet'$o$ in s) = 0 then
    if position($o$not in ('ptet', 'bait')$o$ in s) > 0 then return; end if;
    raise exception 'plan_safe_harbor_check anchor';
  end if;
  execute replace(s, $o$p.schedule <> 'ptet'$o$, $n$p.schedule not in ('ptet', 'bait')$n$);
end $do$;
