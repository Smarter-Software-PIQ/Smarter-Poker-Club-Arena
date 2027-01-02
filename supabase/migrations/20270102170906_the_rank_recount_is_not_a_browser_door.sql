-- 20270102170906_the_rank_recount_is_not_a_browser_door.sql
--
-- THE RANK RECOUNT IS NOT A BROWSER DOOR (2027-01-02)
--
-- recalculate_leaderboard_ranks(uuid) is SECURITY DEFINER, writes
-- promotion_leaderboards.rank and never asks who is calling. Any signed-in
-- player could run it. It was kept open for one browser caller,
-- PromotionService.updateLeaderboardScore, which nothing called and which could
-- not have worked: players hold SELECT only on promotion_leaderboards, so its
-- score write was refused before the recount. The table has no rows.
--
-- That method is deleted in the same change, and the function is closed to
-- browsers. service_role keeps it for a future server-side scorer. Nobody could
-- gain chips with it: it writes no score, prize, stack or wallet.
--
-- Law: tests/the-rank-recount-is-not-a-browser-door.law.test.ts
--
-- @live-proof: NOT has_function_privilege('authenticated','public.recalculate_leaderboard_ranks(uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.recalculate_leaderboard_ranks(uuid)','EXECUTE') AND has_function_privilege('service_role','public.recalculate_leaderboard_ranks(uuid)','EXECUTE')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

REVOKE ALL ON FUNCTION public.recalculate_leaderboard_ranks(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_leaderboard_ranks(uuid) TO service_role;

COMMIT;
