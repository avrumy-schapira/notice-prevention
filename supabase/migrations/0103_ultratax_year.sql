-- UltraTax year per agent job (2025 / 2026). The agent opens that UltraTax year (missing = its default, 2025).
-- Results come back with the same screen / field numbers as now, so checks and rules don't change.
alter table agent_jobs add column if not exists ultratax_year int;
alter table agent_jobs drop constraint if exists agent_jobs_ultratax_year_check;
alter table agent_jobs add constraint agent_jobs_ultratax_year_check check (ultratax_year in (2025, 2026));

-- a job without a year: the year picked for this request (Enter in UltraTax), else the filing's tax year
create or replace function agent_jobs_ut_year() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.ultratax_year is null then
    new.ultratax_year := coalesce(nullif(current_setting('app.ut_year', true), '')::int,
      (select f.tax_year from filings f where f.id = new.filing_id and f.tax_year in (2025, 2026)));
  end if;
  return new;
end $$;
drop trigger if exists agent_jobs_ut_year on agent_jobs;
create trigger agent_jobs_ut_year before insert on agent_jobs for each row execute function agent_jobs_ut_year();

-- Enter in UltraTax (and Fix in UT, which runs with it) with the year the admin confirmed
create or replace function request_enter_ultratax(p_filing uuid, p_departments text[], p_create boolean, p_ut_year int)
returns jsonb language plpgsql set search_path = public as $$
begin
  if p_ut_year is not null and p_ut_year not in (2025, 2026) then raise exception 'UltraTax year must be 2025 or 2026.'; end if;
  perform set_config('app.ut_year', coalesce(p_ut_year::text, ''), true);
  return request_enter_ultratax(p_filing, p_departments, p_create);
end $$;
revoke all on function request_enter_ultratax(uuid, text[], boolean, int) from public, anon;
grant execute on function request_enter_ultratax(uuid, text[], boolean, int) to authenticated;

-- the agent gets the year with the job
do $do$
declare s text;
begin
  s := pg_get_functiondef('agent_claim_job(text,text)'::regprocedure);
  if position('ultratax_year' in s) > 0 then return; end if;
  if position($a$'created_at', j.created_at)$a$ in s) = 0 then raise exception 'agent_claim_job anchor'; end if;
  execute replace(s, $a$'created_at', j.created_at)$a$, $b$'created_at', j.created_at, 'ultratax_year', j.ultratax_year)$b$);
end $do$;

-- pull / entry activity lines carry the UltraTax year of their job
create or replace function activity_ut_year() returns trigger
language plpgsql security definer set search_path = public as $$
declare y int;
begin
  if new.filing_id is null or coalesce(new.details, '{}'::jsonb) ? 'ut_year'
     or new.action not in ('pull_requested', 'final_pull_requested', 'pull_done', 'final_pull_done', 'pull_failed',
                           'ultratax_entry_requested', 'ultratax_entry_failed', 'entered_in_ultratax_marked_filed', 'bank_entered_in_ultratax') then
    return new;
  end if;
  if coalesce(new.details->>'job', '') ~ '^\d+$' then
    select ultratax_year into y from agent_jobs where id = (new.details->>'job')::bigint;
  else
    select ultratax_year into y from agent_jobs where filing_id = new.filing_id order by id desc limit 1;
  end if;
  if y is not null then new.details := coalesce(new.details, '{}'::jsonb) || jsonb_build_object('ut_year', y); end if;
  return new;
end $$;
drop trigger if exists activity_ut_year on activity_log;
create trigger activity_ut_year before insert on activity_log for each row execute function activity_ut_year();
