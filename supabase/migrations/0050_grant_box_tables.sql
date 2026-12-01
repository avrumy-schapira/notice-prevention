-- 0050: the site reads these two tables (0048 created them without a grant, so the Work page failed with 'permission denied').
grant select on box_fix_requests, efile_shared_boxes to authenticated;
