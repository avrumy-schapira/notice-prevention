-- 0053: the agent fills 1040 ELF 43 "File extension electronically" with the form number (mark_boxes item with "value").
-- So that check gets Preparer approved / Fix in UT too (no "by hand").
alter table efile_return_checks add column if not exists value text;
alter table efile_return_checks drop constraint if exists efile_return_checks_kind_check;
alter table efile_return_checks add constraint efile_return_checks_kind_check check (kind in ('suppress', 'required', 'manual'));
update efile_return_checks set kind = 'required', value = '4868', name = 'extension not set to e-file ("File extension electronically" is blank)'
 where box = 'ELF:43' and return_types = '{1040}' and stage = 'extension';
update flags set box_kind = 'required' where check_code = 'efile_box' and box = 'ELF:43' and box_kind = 'manual';

do $d$ declare s text := pg_get_functiondef('request_enter_ultratax(uuid,text[],boolean)'::regprocedure); begin
  if md5(s) <> 'b8ad17e700cd1182a4ea6ad142707f19' then raise exception 'request_enter_ultratax differs'; end if;
  if position($o$  marks := marks || coalesce((select jsonb_agg(jsonb_build_object('dept', b.dept, 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int))
                              from box_fix_requests b where b.filing_id = p_filing and b.kind = 'required'), '[]'::jsonb);$o$ in s) = 0 then raise exception 'anchor'; end if;
  s := replace(s, $o$  marks := marks || coalesce((select jsonb_agg(jsonb_build_object('dept', b.dept, 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int))
                              from box_fix_requests b where b.filing_id = p_filing and b.kind = 'required'), '[]'::jsonb);$o$,
  $n$  -- a box that takes a value (1040 ELF 43 = form number 4868) carries it
  marks := marks || coalesce((select jsonb_agg(jsonb_build_object('dept', b.dept, 'screen', split_part(b.box, ':', 1), 'field', split_part(b.box, ':', 2)::int)
                                               || coalesce((select jsonb_build_object('value', c.value) from efile_return_checks c
                                                             where c.box = b.box and e.return_type = any(c.return_types) and c.value is not null limit 1), '{}'::jsonb))
                              from box_fix_requests b where b.filing_id = p_filing and b.kind = 'required'), '[]'::jsonb);$n$);
  execute s;
end $d$;

-- a payment's own blank required box (4868 rule: ELF 43) carries the value too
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
           'screen', split_part(refs.ref, ':', 1), 'field', split_part(refs.ref, ':', 2)::int)
           || coalesce((select jsonb_build_object('value', c.value) from efile_return_checks c
                         where c.box = refs.ref and j.return_type = any(c.return_types) and c.value is not null limit 1), '{}'::jsonb)), '[]'::jsonb)
    from refs, j
   where pr_in(j.result, refs.ref, refs.unit) is null
     and not exists (select 1 from efile_shared_boxes sb where sb.box = refs.ref and j.return_type = any(sb.return_types))
$$;
revoke all on function line_required_blank(uuid) from public, anon, authenticated;
