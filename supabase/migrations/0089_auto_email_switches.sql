-- One switch per automatic email (was one switch for all). They start as the old switch was.
insert into app_settings (key, value, note)
select k, coalesce((select value from app_settings where key = 'auto_emails'), 'off'), n
  from (values
    ('auto_reminder', 'Return / extension reminder before the payments (on / off)'),
    ('auto_paid_check', 'Return / extension "did it go through" after the payments (on / off)'),
    ('auto_estimate_reminder', 'Estimated payment reminder to the client, for plans that have it on (on / off)'),
    ('auto_estimates_due', 'List of estimated payments due today, to Richelle (on / off)')
  ) v(k, n)
on conflict (key) do nothing;
update app_settings set note = 'Where the list of estimated payments due today goes (Richelle)' where key = 'estimates_email';
