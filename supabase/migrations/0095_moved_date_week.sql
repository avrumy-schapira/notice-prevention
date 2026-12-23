-- A payment date that has passed (Fix in UT, Enter in UltraTax) moves to a week from today (Settings), or to the
-- deadline when the deadline comes first. After the original deadline the tax authorities only accept the filing day,
-- so there it stays the next business day, as before.
insert into app_settings (key, value, note) values ('moved_date_days', '7', 'A payment date that has passed moves this many days ahead (never past the deadline)')
on conflict (key) do nothing;

create or replace function upcoming_date_for(p_filing uuid, d date) returns date
language plpgsql stable security definer set search_path = public set timezone = 'America/New_York' as $$
declare today date := current_date; orig date;
begin
  if d is not null and d >= today then return d; end if;
  orig := filing_original_due_date(p_filing);
  if orig is not null and today <= orig then
    return least(next_business_day(today + app_int('moved_date_days', 7)), orig);
  end if;
  return next_business_day(today + 1);
end $$;
grant execute on function upcoming_date_for(uuid, date) to authenticated, service_role;

do $do$
declare s text; n int;
begin
  -- Enter in UltraTax
  s := pg_get_functiondef('request_enter_ultratax(uuid,text[],boolean)'::regprocedure);
  n := (length(s) - length(replace(s, 'upcoming_date(', ''))) / length('upcoming_date(');
  if n = 0 then raise exception 'request_enter_ultratax: no upcoming_date'; end if;
  s := replace(s, 'upcoming_date(', 'upcoming_date_for(p_filing, ');
  execute s;
  -- Fix in UT on a date
  s := pg_get_functiondef('request_date_fix(uuid,boolean)'::regprocedure);
  if position('upcoming_date(pl.sent_payment_date)' in s) = 0 then raise exception 'request_date_fix anchor'; end if;
  s := replace(s, 'upcoming_date(pl.sent_payment_date)', 'upcoming_date_for(pl.filing_id, pl.sent_payment_date)');
  execute s;
end $do$;
