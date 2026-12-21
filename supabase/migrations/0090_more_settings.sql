-- Settings: client link length, CC preparer default, list defaults
insert into app_settings (key, value, note) values
  ('client_link_days', '30', 'How many days the client''s link stays open'),
  ('cc_preparer_default', 'on', 'CC preparer starts checked on client emails (on / off)'),
  ('upcoming_range', '30', 'Upcoming Payments opens with this range: 7, 30, 90 or 400 (rest of the year) days'),
  ('group_months', '3', 'A group''s Payments tab shows payments scheduled this many months ahead')
on conflict (key) do nothing;
alter table client_links alter column expires_at set default now() + make_interval(days => app_int('client_link_days', 30));
