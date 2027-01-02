-- @install-window: daily-maintenance
-- @locks: public.player_stats
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.player_stats'::regclass AND polcmd <> 'r')
-- @live-proof: (SELECT polcmd = 'r' AND pg_get_expr(polqual, polrelid) LIKE '%user_id = ( SELECT auth.uid() AS uid)%' FROM pg_policy WHERE polrelid = 'public.player_stats'::regclass AND polname = 'agent_member_boundary')
-- @standalone-clubs: one rule for every club, in a union or not.
--
-- NO ROW POLICY OFFERS A PLAYER A WRITE ON PLAYER_STATS (2027-01-02).
--
-- 20270102172146 took the write on player_stats from every browser role, which leaves the policy player_stats_self
-- with nothing to allow but the read of a player's own rows. It is dropped, so a later grant cannot bring its old
-- reach back. The read stays: agent_member_boundary already lets each player read their own rows, and
-- player_stats_club_member_read the rows of their clubs.
--
-- DROP POLICY waits for every hand that is being saved, so this file installs in the 04:00 break.
--
-- Regression: tests/a-browser-cannot-write-its-own-player-stats.pg.law.test.ts.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DROP POLICY IF EXISTS player_stats_self ON public.player_stats;

DO $post$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policy
              WHERE polrelid = 'public.player_stats'::regclass AND polcmd <> 'r') THEN
    RAISE EXCEPTION 'a policy on player_stats still allows more than a read';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policy
                  WHERE polrelid = 'public.player_stats'::regclass AND polcmd = 'r'
                    AND polname = 'agent_member_boundary') THEN
    RAISE EXCEPTION 'the policy that lets a player read their own player_stats is not there';
  END IF;
END $post$;

COMMIT;
