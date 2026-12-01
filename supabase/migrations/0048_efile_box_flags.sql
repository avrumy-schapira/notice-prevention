-- 0048: e-file suppression grouped by the box that causes it.
-- A FEDERAL ELF box that controls several departments (1040 ELF 2 = all state e-files, ELF 4 = federal + all states;
-- 1065 / 1120 / 1120-S ELF 2 = all states) gives ONE flag listing the payments it affects, not one per state.
-- A state's own suppress box stays its own flag. 1040 NY / NJ extensions also need federal ELF 49
-- ("File state extension electronically"); blank → one flag for the box.

create table if not exists efile_shared_boxes (
  box text not null, return_types text[] not null, kind text not null check (kind in ('suppress', 'required')), name text not null,
  primary key (box, kind, return_types));
alter table efile_shared_boxes enable row level security;
drop policy if exists efile_shared_boxes_read on efile_shared_boxes;
create policy efile_shared_boxes_read on efile_shared_boxes for select using (is_firm_user());
insert into efile_shared_boxes (box, return_types, kind, name) values
  ('ELF:2',  '{1040}',             'suppress', 'state e-files suppressed'),
  ('ELF:4',  '{1040}',             'suppress', 'federal and state e-files suppressed'),
  ('ELF:2',  '{1065,1120,1120-S}', 'suppress', 'state e-files suppressed'),
  ('ELF:49', '{1040}',             'required', 'state extension won''t be e-filed ("File state extension electronically" is not marked)')
on conflict do nothing;

-- 1040 NY IT-370 and NJ NJ-630 extensions: federal ELF 49 must be marked
update pull_rules set required = required || 'ELF:49'::text
 where return_types = '{1040}' and stage = 'extension' and department in ('NYS', 'NJ') and tax_type in ('IT-370', 'NJ-630')
   and not ('ELF:49' = any(required));

alter table payment_lines add column if not exists shared_causes text[] not null default '{}';
alter table flags add column if not exists box text;

-- Fix in UT on a shared box flag: the next Enter in UltraTax unchecks that one box
create table if not exists box_fix_requests (
  filing_id uuid not null references filings(id) on delete cascade, box text not null,
  requested_at timestamptz not null default now(), requested_by uuid references profiles(id),
  primary key (filing_id, box));
alter table box_fix_requests enable row level security;
drop policy if exists box_fix_requests_read on box_fix_requests;
create policy box_fix_requests_read on box_fix_requests for select using (is_firm_user());

create or replace function request_box_fix(p_flag uuid, p_on boolean default true) returns void
language plpgsql security definer set search_path = public as $$
declare fl flags;
begin
  if coalesce(my_role()::text, '') <> 'admin' then raise exception 'Only the admin can do this.'; end if;
  select * into fl from flags where id = p_flag;
  if not found or fl.check_code <> 'efile_box' or fl.box is null then raise exception 'This check can’t be fixed in UltraTax.'; end if;
  if not exists (select 1 from efile_shared_boxes where box = fl.box and kind = 'suppress') then
    raise exception 'The agent only unchecks suppress boxes. Mark this one in UltraTax by hand.';
  end if;
  if p_on then
    insert into box_fix_requests (filing_id, box, requested_by) values (fl.filing_id, fl.box, auth.uid()) on conflict do nothing;
  else
    delete from box_fix_requests where filing_id = fl.filing_id and box = fl.box;
  end if;
  insert into activity_log (filing_id, actor, action, details)
  values (fl.filing_id, auth.uid(), case when p_on then 'turn_on_requested' else 'turn_on_cancelled' end, jsonb_build_object('box', 'Federal ' || fl.box));
end $$;
revoke all on function request_box_fix(uuid, boolean) from public, anon;
grant execute on function request_box_fix(uuid, boolean) to authenticated;

-- a payment's own Fix in UT clears only its own boxes (a shared box has its own flag)
create or replace function line_suppress_marked(p_line uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  with pl as (select * from payment_lines where id = p_line),
       r as (select pr.* from pull_rules pr, pl where pr.id = pl.rule_id),
       j as (select aj.result, aj.return_type from agent_jobs aj, pl, filings f
              where f.id = pl.filing_id and aj.filing_id = f.id and aj.status = 'done' and aj.kind in ('pull', 'final_pull') and aj.result is not null
              order by aj.id desc limit 1),
       refs as (select distinct unnest(r.efile_suppress || r.pay_suppress) ref, r.unit from r)
  select coalesce(jsonb_agg(distinct jsonb_build_object('dept', d.key, 'screen', split_part(refs.ref, ':', 1), 'field', split_part(refs.ref, ':', 2)::int)), '[]'::jsonb)
    from refs, j, jsonb_each(coalesce(j.result->'departments', '{}'::jsonb)) d, jsonb_array_elements(coalesce(d.value->'inputs', '[]'::jsonb)) i
   where i->>'screen' = split_part(refs.ref, ':', 1) and i->>'field' = split_part(refs.ref, ':', 2)
     and coalesce((i->>'unit')::int, 1) = coalesce(refs.unit, 1) and i->>'value' = 'X'
     and not exists (select 1 from efile_shared_boxes sb where sb.box = refs.ref and sb.kind = 'suppress' and j.return_type = any(sb.return_types))
$$;
revoke all on function line_suppress_marked(uuid) from public, anon, authenticated;

-- pull: shared causes on the payment, one flag per box
do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); begin
  if md5(s) <> 'eecf769bdbf99b7a8da96f6254a838e0' then raise exception 'pull_apply differs'; end if;
  if position($o0$  diag record; last_bank text; lbl text; from_due boolean; orig_due date; kept jsonb;
$o0$ in s) = 0 then raise exception 'pull_apply part 0'; end if;
  s := replace(s, $o0$  diag record; last_bank text; lbl text; from_due boolean; orig_due date; kept jsonb;
$o0$, $n0$  diag record; last_bank text; lbl text; from_due boolean; orig_due date; kept jsonb; shared text[]; sh_sup boolean;
$n0$);
  if position($o1$    reasons := '{}';
$o1$ in s) = 0 then raise exception 'pull_apply part 1'; end if;
  s := replace(s, $o1$    reasons := '{}';
$o1$, $n1$    reasons := '{}'; shared := '{}'; sh_sup := false;
$n1$);
  if position($o2$      if pr_in(res, ref, r.unit) = 'X' and not ('e-file is suppressed' = any(reasons)) then reasons := reasons || 'e-file is suppressed'::text; end if;
$o2$ in s) = 0 then raise exception 'pull_apply part 2'; end if;
  s := replace(s, $o2$      if pr_in(res, ref, r.unit) = 'X' and not ('e-file is suppressed' = any(reasons)) then reasons := reasons || 'e-file is suppressed'::text; end if;
$o2$, $n2$      if pr_in(res, ref, r.unit) = 'X' then
        -- a federal box that controls several departments: one flag for the box (below), not one per payment
        if exists (select 1 from efile_shared_boxes sb where sb.box = ref and sb.kind = 'suppress' and j.return_type = any(sb.return_types)) then
          shared := shared || ref; sh_sup := true;
        elsif not ('e-file is suppressed' = any(reasons)) then reasons := reasons || 'e-file is suppressed'::text; end if;
      end if;
$n2$);
  if position($o3$      if pr_in(res, ref, r.unit) is null then reasons := array_append(reasons, 'electronic payment not set (' || ref || ')'); end if;
$o3$ in s) = 0 then raise exception 'pull_apply part 3'; end if;
  s := replace(s, $o3$      if pr_in(res, ref, r.unit) is null then reasons := array_append(reasons, 'electronic payment not set (' || ref || ')'); end if;
$o3$, $n3$      if pr_in(res, ref, r.unit) is null then
        if exists (select 1 from efile_shared_boxes sb where sb.box = ref and sb.kind = 'required' and j.return_type = any(sb.return_types)) then
          shared := shared || ref;
        else reasons := array_append(reasons, 'electronic payment not set (' || ref || ')'); end if;
      end if;
$n3$);
  if position($o4$    is_efw := cardinality(reasons) = 0;
$o4$ in s) = 0 then raise exception 'pull_apply part 4'; end if;
  s := replace(s, $o4$    is_efw := cardinality(reasons) = 0;
$o4$, $n4$    is_efw := cardinality(reasons) = 0 and cardinality(shared) = 0;
$n4$);
  if position($o5$bank_source, not_efw_reason, pulled_at, date_from_due)$o5$ in s) = 0 then raise exception 'pull_apply part 5'; end if;
  s := replace(s, $o5$bank_source, not_efw_reason, pulled_at, date_from_due)$o5$, $n5$bank_source, not_efw_reason, pulled_at, date_from_due, shared_causes)$n5$);
  if position($o6$            not ('e-file is suppressed' = any(reasons)), 'e-file is suppressed' = any(reasons), is_efw,
$o6$ in s) = 0 then raise exception 'pull_apply part 6'; end if;
  s := replace(s, $o6$            not ('e-file is suppressed' = any(reasons)), 'e-file is suppressed' = any(reasons), is_efw,
$o6$, $n6$            not ('e-file is suppressed' = any(reasons) or sh_sup), ('e-file is suppressed' = any(reasons) or sh_sup), is_efw,
$n6$);
  if position($o7$            case when is_efw or amt <= 0 then null else array_to_string(reasons, ', ') end, now(), from_due and amt > 0)
$o7$ in s) = 0 then raise exception 'pull_apply part 7'; end if;
  s := replace(s, $o7$            case when is_efw or amt <= 0 then null else array_to_string(reasons, ', ') end, now(), from_due and amt > 0)
$o7$, $n7$            case when is_efw or amt <= 0 then null else nullif(array_to_string(reasons, ', '), '') end, now(), from_due and amt > 0, shared)
$n7$);
  if position($o8$      not_efw_reason = excluded.not_efw_reason, pulled_at = excluded.pulled_at, date_from_due = excluded.date_from_due;
$o8$ in s) = 0 then raise exception 'pull_apply part 8'; end if;
  s := replace(s, $o8$      not_efw_reason = excluded.not_efw_reason, pulled_at = excluded.pulled_at, date_from_due = excluded.date_from_due;
$o8$, $n8$      not_efw_reason = excluded.not_efw_reason, pulled_at = excluded.pulled_at, date_from_due = excluded.date_from_due,
      shared_causes = excluded.shared_causes;
$n8$);
  if position($o9$   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw' and not pl.manual_entry
$o9$ in s) = 0 then raise exception 'pull_apply part 9'; end if;
  s := replace(s, $o9$   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw' and not pl.manual_entry
$o9$, $n9$   where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw' and not pl.manual_entry and pl.not_efw_reason is not null
$n9$);
  if position($o10$     where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw'
       and ((pl.response = 'modified'$o10$ in s) = 0 then raise exception 'pull_apply part 10'; end if;
  s := replace(s, $o10$     where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw'
       and ((pl.response = 'modified'$o10$, $n10$     where pl.filing_id = f.id and pl.direction = 'due' and pl.method is distinct from 'efw' and pl.not_efw_reason is not null
       and ((pl.response = 'modified'$n10$);
  if position($o11$  -- final pull: what will be filed must match what the client agreed to
$o11$ in s) = 0 then raise exception 'pull_apply part 11'; end if;
  s := replace(s, $o11$  -- final pull: what will be filed must match what the client agreed to
$o11$, $n11$  -- one flag per federal box that controls several departments, listing the payments it affects
  insert into flags (filing_id, check_code, box, message)
  select f.id, 'efile_box', sb.box,
         'Federal ELF: ' || sb.name || ' - affects ' || string_agg(line_name(pl.department, pl.tax_type), ', ' order by pl.department, pl.tax_type) || '.'
    from efile_shared_boxes sb join payment_lines pl on pl.filing_id = f.id and sb.box = any(pl.shared_causes)
   where j.return_type = any(sb.return_types) and pl.direction = 'due' and pl.amount > 0
   group by sb.box, sb.name;
  -- final pull: what will be filed must match what the client agreed to
$n11$);
  if position($o12$  update payment_lines set date_fix_requested_at = null, date_fix_requested_by = null
$o12$ in s) = 0 then raise exception 'pull_apply part 12'; end if;
  s := replace(s, $o12$  update payment_lines set date_fix_requested_at = null, date_fix_requested_by = null
$o12$, $n12$  delete from box_fix_requests bfr where bfr.filing_id = f.id
     and not exists (select 1 from payment_lines pl where pl.filing_id = f.id and bfr.box = any(pl.shared_causes));
  update payment_lines set date_fix_requested_at = null, date_fix_requested_by = null
$n12$);
  execute s;
end $d$;

-- Enter in UltraTax: shared boxes marked Fix in UT go in clear_suppress; the confirm lists every box to uncheck
do $d$ declare s text := pg_get_functiondef('request_enter_ultratax(uuid,text[],boolean)'::regprocedure); begin
  if md5(s) <> 'be729ea9c07924151555e93f2723dc65' then raise exception 'request_enter_ultratax differs'; end if;
  if position($o0$  -- Fix in UT on "payment date differs": the date the client agreed to
$o0$ in s) = 0 then raise exception 'request_enter_ultratax part 0'; end if;
  s := replace(s, $o0$  -- Fix in UT on "payment date differs": the date the client agreed to
$o0$, $n0$  -- Fix in UT on a shared federal box flag: uncheck that one box
  clr := clr || coalesce((select jsonb_agg(jsonb_build_object('dept', 'US', 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int))
                            from box_fix_requests b where b.filing_id = p_filing
                             and exists (select 1 from payment_lines pl where pl.filing_id = p_filing and b.box = any(pl.shared_causes))), '[]'::jsonb);
  -- Fix in UT on "payment date differs": the date the client agreed to
$n0$);
  if position($o1$'efw_on', efwon_show, 'dates', dts_show); end if;$o1$ in s) = 0 then raise exception 'request_enter_ultratax part 1'; end if;
  s := replace(s, $o1$'efw_on', efwon_show, 'dates', dts_show); end if;$o1$, $n1$'efw_on', efwon_show, 'dates', dts_show,
    'boxes', (select coalesce(jsonb_agg((x->>'dept') || ' ' || (x->>'screen') || ' box ' || (x->>'field')), '[]'::jsonb) from jsonb_array_elements(clr) x)); end if;$n1$);
  execute s;
end $d$;

insert into check_settings (code, name, description, sort) values ('efile_box', 'Federal e-file box', 'Any pull: a federal ELF box that controls several departments is suppressing, or a required one is not marked.', 14) on conflict (code) do nothing;
