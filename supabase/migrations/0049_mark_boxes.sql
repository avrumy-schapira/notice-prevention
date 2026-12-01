-- 0049: the agent can also CHECK boxes (mark_boxes: only boxes UltraTax labels as turning e-file / withdrawal ON).
-- Fix in UT on a blank required box: the shared federal ELF 49 flag, or a payment's own required box
-- (NYBank 34, NJBank 20, NYUBTElf 18 / 5, ELF 1 ...) → mark_boxes at the next Enter in UltraTax.

-- Fix in UT on a shared box flag: suppress → unchecked, required → checked
do $d$ declare s text := pg_get_functiondef('request_box_fix(uuid,boolean)'::regprocedure); begin
  if md5(s) <> '43e509bae7aff97502d6b6bf70ade6bf' then raise exception 'request_box_fix differs'; end if;
  s := replace(s, $o$  if not exists (select 1 from efile_shared_boxes where box = fl.box and kind = 'suppress') then
    raise exception 'The agent only unchecks suppress boxes. Mark this one in UltraTax by hand.';
  end if;
$o$, '');
  execute s;
end $d$;

-- a payment's required boxes (its rule's "required") that the last pull shows blank; shared boxes have their own flag
create or replace function line_required_blank(p_line uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  with pl as (select * from payment_lines where id = p_line),
       r as (select pr.* from pull_rules pr, pl where pr.id = pl.rule_id),
       j as (select aj.result, aj.return_type from agent_jobs aj, pl
              where aj.filing_id = pl.filing_id and aj.status = 'done' and aj.kind in ('pull', 'final_pull') and aj.result is not null
              order by aj.id desc limit 1),
       refs as (select distinct unnest(r.required) ref, r.unit from r)
  select coalesce(jsonb_agg(jsonb_build_object(
           'dept', coalesce((select d.key from jsonb_each(coalesce(j.result->'departments', '{}'::jsonb)) d, jsonb_array_elements(coalesce(d.value->'inputs', '[]'::jsonb)) i
                              where i->>'screen' = split_part(refs.ref, ':', 1) and i->>'field' = split_part(refs.ref, ':', 2) limit 1),
                            (select ut_dept(pl.department) from pl)),
           'screen', split_part(refs.ref, ':', 1), 'field', split_part(refs.ref, ':', 2)::int)), '[]'::jsonb)
    from refs, j
   where pr_in(j.result, refs.ref, refs.unit) is null
     and not exists (select 1 from efile_shared_boxes sb where sb.box = refs.ref and j.return_type = any(sb.return_types))
$$;
revoke all on function line_required_blank(uuid) from public, anon, authenticated;

-- Enter in UltraTax: mark_boxes; shared box requests split by kind
do $d$ declare s text := pg_get_functiondef('request_enter_ultratax(uuid,text[],boolean)'::regprocedure); begin
  if md5(s) <> 'f972e63a3bf7d0b8bbdb2a4d37e652a1' then raise exception 'request_enter_ultratax differs'; end if;
  if position($o0$clr jsonb; dts jsonb; dts_show jsonb;$o0$ in s) = 0 then raise exception 'request_enter_ultratax part 0'; end if;
  s := replace(s, $o0$clr jsonb; dts jsonb; dts_show jsonb;$o0$, $n0$clr jsonb; dts jsonb; dts_show jsonb; marks jsonb;$n0$);
  if position($o1$  clr := clr || coalesce((select jsonb_agg(jsonb_build_object('dept', 'US', 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int))
                            from box_fix_requests b where b.filing_id = p_filing
$o1$ in s) = 0 then raise exception 'request_enter_ultratax part 1'; end if;
  s := replace(s, $o1$  clr := clr || coalesce((select jsonb_agg(jsonb_build_object('dept', 'US', 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int))
                            from box_fix_requests b where b.filing_id = p_filing
$o1$, $n1$  clr := clr || coalesce((select jsonb_agg(jsonb_build_object('dept', 'US', 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int))
                            from box_fix_requests b where b.filing_id = p_filing
                             and exists (select 1 from efile_shared_boxes sb where sb.box = b.box and sb.kind = 'suppress' and e.return_type = any(sb.return_types))
$n1$);
  if position($o2$  -- Fix in UT on "payment date differs": the date the client agreed to
$o2$ in s) = 0 then raise exception 'request_enter_ultratax part 2'; end if;
  s := replace(s, $o2$  -- Fix in UT on "payment date differs": the date the client agreed to
$o2$, $n2$  -- Fix in UT on a blank required box: the shared box flag (e.g. federal ELF 49), or a payment's own required boxes
  select coalesce(jsonb_agg(distinct x), '[]'::jsonb) into marks
    from payment_lines pl, jsonb_array_elements(line_required_blank(pl.id)) x
   where pl.filing_id = p_filing and pl.direction = 'due' and pl.efw_on_requested_at is not null and pl.method is distinct from 'efw' and not pl.manual_entry
     and not (pl.response = 'modified' and pl.new_method in ('credit_card', 'check'));
  marks := marks || coalesce((select jsonb_agg(jsonb_build_object('dept', 'US', 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int))
                              from box_fix_requests b where b.filing_id = p_filing
                               and exists (select 1 from efile_shared_boxes sb where sb.box = b.box and sb.kind = 'required' and e.return_type = any(sb.return_types))
                               and exists (select 1 from payment_lines pl where pl.filing_id = p_filing and b.box = any(pl.shared_causes))), '[]'::jsonb);
  -- Fix in UT on "payment date differs": the date the client agreed to
$n2$);
  if position($o3$from jsonb_array_elements(clr) x)); end if;$o3$ in s) = 0 then raise exception 'request_enter_ultratax part 3'; end if;
  s := replace(s, $o3$from jsonb_array_elements(clr) x)); end if;$o3$, $n3$from jsonb_array_elements(clr) x),
    'marks', (select coalesce(jsonb_agg((x->>'dept') || ' ' || (x->>'screen') || ' box ' || (x->>'field')), '[]'::jsonb) from jsonb_array_elements(marks) x)); end if;$n3$);
  if position($o4$         || case when clr = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('clear_suppress', clr) end
$o4$ in s) = 0 then raise exception 'request_enter_ultratax part 4'; end if;
  s := replace(s, $o4$         || case when clr = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('clear_suppress', clr) end
$o4$, $n4$         || case when clr = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('clear_suppress', clr) end
         || case when marks = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('mark_boxes', marks) end
$n4$);
  execute s;
end $d$;
