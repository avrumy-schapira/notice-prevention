-- 0014: 1065 NYC extension e-file suppress is NYCELF #477 field 14 (field 17 is the estimate suppress - not used)
update pull_rules set efile_suppress = '{NYCELF:14}'
 where '1065' = any(return_types) and stage = 'extension' and department = 'NYC';
-- re-apply the latest pull of each 1065 extension
select pull_apply(a.id) from agent_jobs a
 where a.status = 'done' and a.return_type = '1065' and a.stage = 'extension'
   and a.id = (select max(id) from agent_jobs x where x.filing_id = a.filing_id and x.status = 'done');
