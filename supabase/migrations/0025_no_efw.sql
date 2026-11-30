-- 0025: Enter in UltraTax turns OFF electronic withdrawal for payments the client will pay by credit card or check (payload "no_efw")
-- form name for the agent: "Form 4868" -> "4868", "PART-200-T filing fee" -> "PART-200-T", "NJ-CBT-1065 nonresident tax" -> "NJ-CBT-1065"
create or replace function ut_form(p_type text) returns text language sql immutable as $$
  select case when split_part(p_type, ' ', 1) = 'NYC' and p_type ilike '%extension%' then 'NYC-EXT'
              else split_part(regexp_replace(p_type, '^Form ', ''), ' ', 1) end
$$;

create or replace function request_enter_ultratax(p_filing uuid, p_departments text[], p_create boolean default false) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare f filings; e entities; plan jsonb; pay jsonb; v_job bigint; noefw jsonb; noefw_show jsonb;
begin
  if coalesce(my_role()::text, '') <> 'admin' then raise exception 'Only the admin can do this.'; end if;
  select * into f from filings where filings.id = p_filing;
  select * into e from entities where entities.id = f.entity_id;
  plan := new_bank_plan(p_filing);
  -- payments the client will pay by credit card or check: the agent turns electronic withdrawal OFF
  select coalesce(jsonb_agg(jsonb_build_object('dept', ut_dept(department), 'form', ut_form(tax_type)) order by department, tax_type), '[]'::jsonb),
         coalesce(jsonb_agg(line_name(department, tax_type) || ' (client pays by ' || case new_method when 'credit_card' then 'credit card' else 'check' end || ')' order by department, tax_type), '[]'::jsonb)
    into noefw, noefw_show
    from payment_lines where filing_id = p_filing and direction = 'due' and response = 'modified' and new_method in ('credit_card', 'check');
  if not p_create then return jsonb_build_object('banks', plan->'masked', 'no_efw', noefw_show); end if;
  if coalesce(cardinality(p_departments), 0) = 0 then raise exception 'Choose at least one department.'; end if;
  if e.client_id is null or e.client_id ~ ' - ' then raise exception 'This entity has no UltraTax client ID.'; end if;
  pay := jsonb_build_object('departments', to_jsonb(p_departments)) || case when noefw = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('no_efw', noefw) end;
  insert into agent_jobs (filing_id, client_id, return_type, stage, kind, payload, payload_enc, created_by)
  values (f.id, e.client_id, e.return_type, f.stage, 'enter_ultratax',
          case when plan->'banks' = '{}'::jsonb then pay else pay || jsonb_build_object('banks', plan->'masked') end,
          case when plan->'banks' = '{}'::jsonb then null else bank_enc((pay || jsonb_build_object('banks', plan->'banks'))::text) end,
          auth.uid())
  returning agent_jobs.id into v_job;
  insert into activity_log (filing_id, entity_id, actor, action, details)
  values (f.id, f.entity_id, auth.uid(), 'ultratax_entry_requested',
          jsonb_build_object('departments', array_to_string(p_departments, ', '), 'new bank', case when plan->'banks' = '{}'::jsonb then 'no' else 'yes' end));
  return jsonb_build_object('job', v_job);
end $$;
revoke all on function request_enter_ultratax(uuid, text[], boolean) from public, anon;
grant execute on function request_enter_ultratax(uuid, text[], boolean) to authenticated;

do $do$
declare d text;
begin
  d := pg_get_functiondef('pull_apply(bigint)'::regprocedure);
  if position('final_still_efw' in d) > 0 then return; end if;   -- already done
  -- no "will not be withdrawn" check when the client chose credit card / check
  if position($a$   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw'
     and not exists (select 1 from flags x where x.filing_id = f.id and x.payment_line_id = pl.id and x.check_code = 'not_efw' and x.status = 'approved');$a$ in d) = 0 then raise exception 'pull_apply anchor 1 missing'; end if;
  d := replace(d, $a$   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw'
     and not exists (select 1 from flags x where x.filing_id = f.id and x.payment_line_id = pl.id and x.check_code = 'not_efw' and x.status = 'approved');$a$,
  $a$   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw'
     and not (pl.response = 'modified' and pl.new_method in ('credit_card', 'check'))
     and not exists (select 1 from flags x where x.filing_id = f.id and x.payment_line_id = pl.id and x.check_code = 'not_efw' and x.status = 'approved');$a$);
  -- final pull: the client chose credit card / check but UltraTax still withdraws it
  if position('    -- (3) amount and payment date unchanged' in d) = 0 then raise exception 'pull_apply anchor 2 missing'; end if;
  d := replace(d, '    -- (3) amount and payment date unchanged', $a$    insert into flags (filing_id, payment_line_id, check_code, message)
    select f.id, pl.id, 'final_still_efw',
           line_name(pl.department, pl.tax_type) || ': the client will pay by ' || case pl.new_method when 'credit_card' then 'credit card' else 'check' end ||
           ', but electronic withdrawal is still on in UltraTax.'
      from payment_lines pl
     where pl.filing_id = f.id and pl.direction = 'due' and pl.method = 'efw' and pl.response = 'modified' and pl.new_method in ('credit_card', 'check');
    -- (3) amount and payment date unchanged$a$);
  execute d;
end $do$;
