-- THE BROWSER WRITES NO PLAYER STATS ROW (2027-01-02).
--
-- WHAT WAS WRONG. public.player_stats holds each player's winnings, rake and hands in each club. Every signed-in
-- player held INSERT, UPDATE and DELETE on it, and the row policy player_stats_self allowed all three on the player's
-- own rows. So a player could write any winnings or hand count for themselves.
--
-- WHY IT MATTERS. Leaderboard prizes are read from this table. fn_snapshot_player_stats copies it into
-- leaderboard_capture_counters at 00:05 UTC, and fn_payout_leaderboard pays from fn_leaderboard_complete_round_basis,
-- which reads those copies. A row edited before that minute would have entered a prize.
--
-- WAS IT USED. No row says so. On January 2, 1,337 captured player and club rows since October 10 and 1,461 live rows
-- were compared with the server's own daily record of winnings and hands: none was above it. Nothing is changed here.
--
-- WHY THE GRANT WAS THERE. The app added one to hands_played after each hand. That was the only browser write, no
-- prize reads hands_played, and the app stops sending it in a change of its own. A page that is still open gets one
-- refusal a hand, which it records and does not send again; the player sees nothing.
--
-- WHO STILL WRITES IT. fn_fold_hand_winnings, the hand projections, apply_rakeback_player_stats,
-- fn_refresh_player_stats and trg_tournament_completed_stats run as their owner. promo_apply_playthrough and
-- refresh_player_stats run as the service role. None of them uses a browser role's grant, and this asserts it.
--
-- With the grant gone no policy has to stay right. REVOKE takes no lock a hand waits for.
--
-- Regression: tests/a-browser-cannot-write-its-own-player-stats.pg.law.test.ts.
--
-- @standalone-clubs: one rule for every club, in a union or not.
-- @live-proof: (SELECT NOT has_table_privilege('authenticated', 'public.player_stats', 'INSERT') AND NOT has_table_privilege('authenticated', 'public.player_stats', 'UPDATE') AND NOT has_table_privilege('authenticated', 'public.player_stats', 'DELETE') AND NOT has_any_column_privilege('authenticated', 'public.player_stats', 'INSERT') AND NOT has_any_column_privilege('authenticated', 'public.player_stats', 'UPDATE') AND NOT has_table_privilege('anon', 'public.player_stats', 'INSERT') AND NOT has_table_privilege('anon', 'public.player_stats', 'UPDATE') AND NOT has_table_privilege('anon', 'public.player_stats', 'DELETE') AND has_table_privilege('authenticated', 'public.player_stats', 'SELECT') AND has_table_privilege('service_role', 'public.player_stats', 'INSERT') AND has_table_privilege('service_role', 'public.player_stats', 'UPDATE'))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

REVOKE INSERT, UPDATE, DELETE ON TABLE public.player_stats FROM PUBLIC, anon, authenticated;

DO $post$
DECLARE
  v text;
BEGIN
  SELECT string_agg(format('%s %s', rl, pv), ', ') INTO v
    FROM unnest(ARRAY['anon', 'authenticated']) rl,
         unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) pv
   WHERE has_table_privilege(rl, 'public.player_stats', pv)
      OR (pv IN ('INSERT', 'UPDATE')
          AND has_any_column_privilege(rl, 'public.player_stats', pv));
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'a browser role can still write player_stats: %', v;
  END IF;

  -- The writers that run while a player is signed in must not lean on that player's grant.
  SELECT string_agg(p.proname, ', ') INTO v
    FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('fn_fold_hand_winnings', 'trg_tournament_completed_stats', 'apply_rakeback_player_stats',
                       'fn_refresh_player_stats', 'fn_project_hand_side_effects_after_post_commit_20260908')
     AND NOT p.prosecdef;
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'these write player_stats as whoever calls them: %', v;
  END IF;

  IF NOT (has_table_privilege('service_role', 'public.player_stats', 'INSERT')
      AND has_table_privilege('service_role', 'public.player_stats', 'UPDATE')) THEN
    RAISE EXCEPTION 'the service role lost a write on player_stats';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.player_stats', 'SELECT') THEN
    RAISE EXCEPTION 'a signed-in player lost the read of player_stats';
  END IF;
END $post$;

COMMIT;
