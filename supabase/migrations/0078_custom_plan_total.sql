-- 0078: a plan can have the client's own (custom) total, even below the safe-harbor minimum.
-- The minimum stays on the plan (safe_harbor_min) so the screen and the "raise the plan" check still show the gap.
alter table payment_plans drop constraint if exists payment_plans_min_chk;
