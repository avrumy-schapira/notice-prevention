-- 0052: e-file checks that don't depend on a payment (every return type, both stages).
-- A 1065 has no IRS payment line, so federal ELF 3 (federal e-file suppressed) was never checked; same for a state
-- with a refund or nothing due. Now the return itself is checked:
--  * federal e-file suppressed: 1040 ELF 3 / 4, 1065 / 1120 / 1120-S ELF 3; state e-files suppressed: ELF 2
--  * not set to e-file: return ELF 1; extension 1040 ELF 43 (form code '4868' → by hand), 1065 ELF 20, 1120 / 1120-S ELF 21
--  * a state's own e-file suppress box (from the rules) even when that state has no payment due
-- A payment's own check already covers a box when that payment is due, so no double flag.

create table if not exists efile_return_checks (
  return_types text[] not null, stage text not null check (stage in ('any', 'return', 'extension')), box text not null,
  kind text not null check (kind in ('suppress', 'required', 'manual')), name text not null,
  primary key (box, stage, return_types));
alter table efile_return_checks enable row level security;
drop policy if exists efile_return_checks_read on efile_return_checks;
create policy efile_return_checks_read on efile_return_checks for select using (is_firm_user());
grant select on efile_return_checks to authenticated;
insert into efile_return_checks (return_types, stage, box, kind, name) values
  ('{1040}',                 'any',       'ELF:3',  'suppress', 'federal e-file suppressed'),
  ('{1040}',                 'any',       'ELF:4',  'suppress', 'federal and state e-files suppressed'),
  ('{1065,1120,1120-S}',     'any',       'ELF:3',  'suppress', 'federal e-file suppressed'),
  ('{1040,1065,1120,1120-S}', 'any',      'ELF:2',  'suppress', 'state e-files suppressed'),
  ('{1040,1065,1120,1120-S}', 'return',   'ELF:1',  'required', 'return not set to e-file ("File this return electronically" is not marked)'),
  ('{1040}',                 'extension', 'ELF:43', 'manual',   'extension not set to e-file (ELF 43 is blank: enter the form code 4868)'),
  ('{1065}',                 'extension', 'ELF:20', 'required', 'extension not set to e-file (ELF 20 is not marked)'),
  ('{1120,1120-S}',          'extension', 'ELF:21', 'required', 'extension not set to e-file (ELF 21 is not marked)')
on conflict do nothing;

-- which department / kind a box check is for, so Fix in UT knows what to send
alter table flags add column if not exists box_dept text;
alter table flags add column if not exists box_kind text;
alter table box_fix_requests add column if not exists dept text not null default 'US';
alter table box_fix_requests add column if not exists kind text not null default 'suppress';
update box_fix_requests b set kind = sb.kind from efile_shared_boxes sb where sb.box = b.box;

create or replace function request_box_fix(p_flag uuid, p_on boolean default true) returns void
language plpgsql security definer set search_path = public as $$
declare fl flags;
begin
  if coalesce(my_role()::text, '') <> 'admin' then raise exception 'Only the admin can do this.'; end if;
  select * into fl from flags where id = p_flag;
  if not found or fl.check_code <> 'efile_box' or fl.box is null then raise exception 'This check can’t be fixed in UltraTax.'; end if;
  if fl.box_kind = 'manual' then raise exception 'The agent can’t enter this one. Fix it in UltraTax by hand.'; end if;
  if p_on then
    insert into box_fix_requests (filing_id, box, dept, kind, requested_by)
    values (fl.filing_id, fl.box, coalesce(fl.box_dept, 'US'), coalesce(fl.box_kind, 'suppress'), auth.uid()) on conflict do nothing;
  else
    delete from box_fix_requests where filing_id = fl.filing_id and box = fl.box;
  end if;
  insert into activity_log (filing_id, actor, action, details)
  values (fl.filing_id, auth.uid(), case when p_on then 'turn_on_requested' else 'turn_on_cancelled' end,
          jsonb_build_object('box', coalesce(fl.box_dept, 'US') || ' ' || replace(fl.box, ':', ' box ')));
end $$;
revoke all on function request_box_fix(uuid, boolean) from public, anon;
grant execute on function request_box_fix(uuid, boolean) to authenticated;

-- pull: return-level e-file checks; stale Fix in UT requests removed after the checks
do $d$ declare s text := pg_get_functiondef('pull_apply(bigint)'::regprocedure); begin
  if md5(s) <> 'c899296ddb307792ad878a07f38bbb83' then raise exception 'pull_apply differs'; end if;
  if position($o0$  delete from box_fix_requests bfr where bfr.filing_id = f.id
     and not exists (select 1 from payment_lines pl where pl.filing_id = f.id and bfr.box = any(pl.shared_causes));
$o0$ in s) = 0 then raise exception 'pull_apply part 0'; end if;
  s := replace(s, $o0$  delete from box_fix_requests bfr where bfr.filing_id = f.id
     and not exists (select 1 from payment_lines pl where pl.filing_id = f.id and bfr.box = any(pl.shared_causes));
$o0$, $n0$$n0$);
  if position($o1$  insert into flags (filing_id, check_code, box, message)
  select f.id, 'efile_box', sb.box,
$o1$ in s) = 0 then raise exception 'pull_apply part 1'; end if;
  s := replace(s, $o1$  insert into flags (filing_id, check_code, box, message)
  select f.id, 'efile_box', sb.box,
$o1$, $n1$  insert into flags (filing_id, check_code, box, box_dept, box_kind, message)
  select f.id, 'efile_box', sb.box, 'US', sb.kind,
$n1$);
  if position($o2$   group by sb.box, sb.name;
$o2$ in s) = 0 then raise exception 'pull_apply part 2'; end if;
  s := replace(s, $o2$   group by sb.box, sb.name;
$o2$, $n2$   group by sb.box, sb.name, sb.kind;
  -- the return's own e-file boxes, payment or not (a box a due payment's rule already checks is covered by that payment's check)
  insert into flags (filing_id, check_code, box, box_dept, box_kind, message)
  select f.id, 'efile_box', c.box, 'US', c.kind,
         'Federal ELF: ' || c.name ||
         case when c.box = 'ELF:2' then ' - affects ' || (select string_agg(k, ', ' order by k) from jsonb_object_keys(res->'departments') k where k <> 'US') || ' returns' else '' end || '.'
    from efile_return_checks c
   where j.return_type = any(c.return_types) and c.stage in ('any', j.stage)
     and case when c.kind = 'suppress' then pr_in(res, c.box, 1) = 'X' else pr_in(res, c.box, 1) is null end
     and (c.box <> 'ELF:2' or exists (select 1 from jsonb_object_keys(res->'departments') k where k <> 'US'))
     and not exists (select 1 from flags x where x.filing_id = f.id and x.check_code = 'efile_box' and x.box = c.box)
     and not exists (select 1 from payment_lines pl join pull_rules pr on pr.id = pl.rule_id
                      where pl.filing_id = f.id and pl.direction = 'due' and pl.amount > 0 and c.box = any(pr.efile_suppress || pr.required));
  -- a state's own e-file suppress box when no due payment of that state checks it (refund or nothing due)
  insert into flags (filing_id, check_code, box, box_dept, box_kind, message)
  select distinct on (d.key, rr.ref) f.id, 'efile_box', rr.ref, d.key, 'suppress',
         d.key || ' e-file suppressed (' || split_part(rr.ref, ':', 1) || ' box ' || split_part(rr.ref, ':', 2) || ': ' || coalesce(i->>'label', '') || ').'
    from (select distinct unnest(pr.efile_suppress) ref, pr.unit from pull_rules pr
           where j.return_type = any(pr.return_types) and pr.stage = j.stage) rr,
         jsonb_each(coalesce(res->'departments', '{}'::jsonb)) d, jsonb_array_elements(coalesce(d.value->'inputs', '[]'::jsonb)) i
   where split_part(rr.ref, ':', 1) <> 'ELF' and d.key <> 'US'
     and i->>'screen' = split_part(rr.ref, ':', 1) and i->>'field' = split_part(rr.ref, ':', 2)
     and coalesce((i->>'unit')::int, 1) = coalesce(rr.unit, 1) and i->>'value' = 'X'
     and not exists (select 1 from payment_lines pl join pull_rules pr on pr.id = pl.rule_id
                      where pl.filing_id = f.id and pl.direction = 'due' and pl.amount > 0 and rr.ref = any(pr.efile_suppress))
   order by d.key, rr.ref;
$n2$);
  if position($o3$  -- bank the client wants vs the bank in UltraTax (any pull)
$o3$ in s) = 0 then raise exception 'pull_apply part 3'; end if;
  s := replace(s, $o3$  -- bank the client wants vs the bank in UltraTax (any pull)
$o3$, $n3$  -- Fix in UT requests for boxes that no longer have a check are done
  delete from box_fix_requests bfr where bfr.filing_id = f.id
     and not exists (select 1 from flags x where x.filing_id = f.id and x.check_code = 'efile_box' and x.box = bfr.box);
  -- bank the client wants vs the bank in UltraTax (any pull)
$n3$);
  execute s;
end $d$;

-- Enter in UltraTax: box requests carry their own department and kind
do $d$ declare s text := pg_get_functiondef('request_enter_ultratax(uuid,text[],boolean)'::regprocedure); begin
  if md5(s) <> '6f7b8731db382e4a17b9051d4211fffd' then raise exception 'request_enter_ultratax differs'; end if;
  if position($o0$  clr := clr || coalesce((select jsonb_agg(jsonb_build_object('dept', 'US', 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int))
                            from box_fix_requests b where b.filing_id = p_filing
                             and exists (select 1 from efile_shared_boxes sb where sb.box = b.box and sb.kind = 'suppress' and e.return_type = any(sb.return_types))
                             and exists (select 1 from payment_lines pl where pl.filing_id = p_filing and b.box = any(pl.shared_causes))), '[]'::jsonb);
$o0$ in s) = 0 then raise exception 'request_enter_ultratax part 0'; end if;
  s := replace(s, $o0$  clr := clr || coalesce((select jsonb_agg(jsonb_build_object('dept', 'US', 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int))
                            from box_fix_requests b where b.filing_id = p_filing
                             and exists (select 1 from efile_shared_boxes sb where sb.box = b.box and sb.kind = 'suppress' and e.return_type = any(sb.return_types))
                             and exists (select 1 from payment_lines pl where pl.filing_id = p_filing and b.box = any(pl.shared_causes))), '[]'::jsonb);
$o0$, $n0$  clr := clr || coalesce((select jsonb_agg(jsonb_build_object('dept', b.dept, 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int))
                            from box_fix_requests b where b.filing_id = p_filing and b.kind = 'suppress'), '[]'::jsonb);
  select coalesce(jsonb_agg(distinct x), '[]'::jsonb) into clr from jsonb_array_elements(clr) x;
$n0$);
  if position($o1$  marks := marks || coalesce((select jsonb_agg(jsonb_build_object('dept', 'US', 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int))
                              from box_fix_requests b where b.filing_id = p_filing
                               and exists (select 1 from efile_shared_boxes sb where sb.box = b.box and sb.kind = 'required' and e.return_type = any(sb.return_types))
                               and exists (select 1 from payment_lines pl where pl.filing_id = p_filing and b.box = any(pl.shared_causes))), '[]'::jsonb);
$o1$ in s) = 0 then raise exception 'request_enter_ultratax part 1'; end if;
  s := replace(s, $o1$  marks := marks || coalesce((select jsonb_agg(jsonb_build_object('dept', 'US', 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int))
                              from box_fix_requests b where b.filing_id = p_filing
                               and exists (select 1 from efile_shared_boxes sb where sb.box = b.box and sb.kind = 'required' and e.return_type = any(sb.return_types))
                               and exists (select 1 from payment_lines pl where pl.filing_id = p_filing and b.box = any(pl.shared_causes))), '[]'::jsonb);
$o1$, $n1$  marks := marks || coalesce((select jsonb_agg(jsonb_build_object('dept', b.dept, 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int))
                              from box_fix_requests b where b.filing_id = p_filing and b.kind = 'required'), '[]'::jsonb);
  select coalesce(jsonb_agg(distinct x), '[]'::jsonb) into marks from jsonb_array_elements(marks) x;
$n1$);
  execute s;
end $d$;
