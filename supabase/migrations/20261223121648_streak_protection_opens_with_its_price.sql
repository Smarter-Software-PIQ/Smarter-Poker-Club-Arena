-- 20261223121648_streak_protection_opens_with_its_price.sql
--
-- STREAK PROTECTION OPENS WITH ITS PRICE
--
-- 20261223120522 built it switched off: reward terms without a shield price have no streak
-- protection. This adds the next version of the terms, the same as the one before it with a price of
-- 25 diamonds (owner-approved 2026-12-22). From its first whole Chicago date VIP and the free week
-- have one missed check-in date forgiven in any 7, and anyone else can buy a streak shield.
--
-- It ships with the check-in screen that shows it. No amount or limit of the ladder changes.
--
-- ROLLBACK: a later version without a price.
--
-- @live-proof: (SELECT count(*) = 1 FROM smarter_private.daily_v1_reward_terms t WHERE t.streak_shield_price = 25 AND t.version = (SELECT max(m.version) FROM smarter_private.daily_v1_reward_terms m))
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

INSERT INTO smarter_private.daily_v1_reward_terms
 (version, effective_on, checkin, checkin_vip, mission, mission_vip, daily_limit, daily_limit_vip,
  window7_limit, window7_limit_vip, window30_limit, window30_limit_vip, streak_shield_price, ruling)
SELECT t.version + 1, greatest((now() AT TIME ZONE 'America/Chicago')::date, t.effective_on) + 1,
  t.checkin, t.checkin_vip, t.mission, t.mission_vip, t.daily_limit, t.daily_limit_vip,
  t.window7_limit, t.window7_limit_vip, t.window30_limit, t.window30_limit_vip, 25,
  'Owner-approved 2026-12-22: one missed check-in date in any 7 is forgiven, with VIP or a 25 diamond streak shield.'
FROM smarter_private.daily_v1_reward_terms t ORDER BY t.version DESC LIMIT 1;

COMMIT;
