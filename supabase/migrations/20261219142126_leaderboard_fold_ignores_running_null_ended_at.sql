-- 20261219142126_leaderboard_fold_ignores_running_null_ended_at.sql
--
-- PRIME-TIME RUNNING-MTT LEADERBOARD FOLD HARDENING (follow-up to 20261219033523):
--
-- Live cron telemetry on 2026-12-19 confirmed refresh_club_tournament_leaderboard_totals()
-- dropped from 99,500 ms to 83.4-153.9 ms at 11:42Z-13:12Z, then spiked back to 66-99 s at
-- 13:42Z and 14:12Z as soon as morning RUNNING tournaments advanced blind levels:
--   1. Active RUNNING / LATE_REG / REGISTERING / ANNOUNCED / COMPLETING tournaments have
--      ended_at IS NULL and created_at < v_prev_before, so updating updated_at tripped
--      `OR (t.ended_at IS NULL AND t.created_at < v_prev_before)`, setting v_has_retro = true
--      on every active prime-time tick.
--   2. When v_has_retro was true, changed_tournaments unioned every normal [v_prev_before,
--      v_before) completion into dirty_pairs and hash-joined dirty_pairs against all 3.29M
--      tournament_players rows instead of probing idx_tourn_players_user + tournaments_pkey.
--
-- Root-cause fixes:
--   1. Exclude all non-terminal statuses ('ANNOUNCED', 'REGISTERING', 'LATE_REG', 'RUNNING',
--      'COMPLETING') when t.ended_at IS NULL, ignore born-clubless tournaments unless a
--      participant holds a club leaderboard row, and also catch previously folded tournaments
--      whose ended_at was shifted forward into [v_prev_before, v_before).
--   2. Build dirty_pairs strictly from retro-modified tournaments, recompute dirty_pairs via
--      CROSS JOIN LATERAL (forcing Nested Loop -> idx_tourn_players_user + tournaments_pkey),
--      and apply the fast [v_prev_before, v_before) monoid window delta for all non-dirty pairs.
--
-- LOCK FOOTPRINT: CREATE OR REPLACE FUNCTION only. Zero table or index DDL.
--
-- @live-proof: md5(pg_get_functiondef('smarter_private.refresh_club_tournament_leaderboard_totals()'::regprocedure)) = '1fff7ea90e6a8faf8212687d50d579a0' AND NOT has_function_privilege('anon', 'smarter_private.refresh_club_tournament_leaderboard_totals()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.refresh_club_tournament_leaderboard_totals()', 'EXECUTE') AND has_function_privilege('service_role', 'smarter_private.refresh_club_tournament_leaderboard_totals()', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $precheck$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.refresh_club_tournament_leaderboard_totals()'::regprocedure))
     IS DISTINCT FROM '14cb0bc6eae4a8a764b3f96b4d4341c8' THEN
    RAISE EXCEPTION 'leaderboard-fold-running-fix: smarter_private.refresh_club_tournament_leaderboard_totals() pre-image drifted from 14cb0bc6eae4a8a764b3f96b4d4341c8';
  END IF;
END $precheck$;

CREATE OR REPLACE FUNCTION smarter_private.refresh_club_tournament_leaderboard_totals()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_before timestamptz := date_trunc('minute', now()) - interval '10 minutes';
  v_prev_before timestamptz;
  v_prev_refreshed timestamptz;
  v_dirty_cutoff timestamptz;
  v_has_retro boolean := false;
  v_pairs integer := 0;
  v_written integer := 0;
  v_removed integer := 0;
  v_delta_written integer := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('club-tournament-leaderboard-fold', 0)) THEN
    RETURN jsonb_build_object('skipped', 'a fold is already running');
  END IF;

  SELECT s.folded_before, s.refreshed_at
    INTO v_prev_before, v_prev_refreshed
    FROM smarter_private.club_tournament_leaderboard_state s
   WHERE s.singleton IS TRUE;

  IF v_prev_before IS NOT NULL AND v_before >= v_prev_before THEN
    v_dirty_cutoff := COALESCE(v_prev_refreshed, v_prev_before) - interval '2 minutes';
    SELECT EXISTS (
      SELECT 1
        FROM public.tournaments t
       WHERE t.updated_at >= v_dirty_cutoff
         AND (
           t.ended_at < v_prev_before
           OR (
             t.ended_at IS NULL
             AND t.created_at < v_prev_before
             AND upper(COALESCE(t.status, '')) NOT IN (
               'ANNOUNCED', 'REGISTERING', 'LATE_REG', 'RUNNING', 'COMPLETING'
             )
           )
           OR (
             t.ended_at >= v_prev_before
             AND t.ended_at < v_before
             AND t.updated_at > t.ended_at + interval '10 minutes'
           )
         )
         AND (
           t.club_id IS NOT NULL
           OR EXISTS (
             SELECT 1
               FROM public.tournament_players tp
               JOIN smarter_private.club_tournament_leaderboard_totals x
                 ON x.user_id = tp.user_id
              WHERE tp.tournament_id = t.id
           )
         )
    ) INTO v_has_retro;
  END IF;

  IF v_prev_before IS NULL OR v_before < v_prev_before THEN
    WITH fold AS MATERIALIZED (
      SELECT t.club_id, tp.user_id,
             count(*)::integer AS tournaments_played,
             (count(*) FILTER (WHERE tp.position = 1))::integer AS wins,
             (count(*) FILTER (WHERE tp.position IS NOT NULL AND tp.position <= 9))::integer AS final_tables,
             (count(*) FILTER (WHERE COALESCE(tp.prize, 0) > 0))::integer AS itm_finishes,
             COALESCE(sum(tp.prize), 0)::numeric AS total_prizes,
             sum(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0))::numeric AS total_buy_ins,
             COALESCE(max(tp.prize), 0)::numeric AS biggest_win,
             max(tp.username) AS username
        FROM public.tournament_players tp
        JOIN public.tournaments t ON t.id = tp.tournament_id
       WHERE tp.status IN ('eliminated', 'winner')
         AND t.club_id IS NOT NULL
         AND (CASE WHEN t.is_private IS TRUE THEN NULL::timestamptz ELSE t.ended_at END) < v_before
       GROUP BY t.club_id, tp.user_id
    ), removed AS (
      DELETE FROM smarter_private.club_tournament_leaderboard_totals x
       WHERE NOT EXISTS (SELECT 1 FROM fold f WHERE f.club_id = x.club_id AND f.user_id = x.user_id)
      RETURNING 1
    ), written AS (
      INSERT INTO smarter_private.club_tournament_leaderboard_totals AS x
        (club_id, user_id, tournaments_played, wins, final_tables, itm_finishes, total_prizes, total_buy_ins, biggest_win, username)
      SELECT club_id, user_id, tournaments_played, wins, final_tables, itm_finishes, total_prizes, total_buy_ins, biggest_win, username
        FROM fold
      ON CONFLICT (club_id, user_id) DO UPDATE SET
        tournaments_played = EXCLUDED.tournaments_played, wins = EXCLUDED.wins,
        final_tables = EXCLUDED.final_tables, itm_finishes = EXCLUDED.itm_finishes,
        total_prizes = EXCLUDED.total_prizes, total_buy_ins = EXCLUDED.total_buy_ins,
        biggest_win = EXCLUDED.biggest_win, username = EXCLUDED.username
      WHERE (x.tournaments_played, x.wins, x.final_tables, x.itm_finishes, x.total_prizes, x.total_buy_ins, x.biggest_win, x.username)
            IS DISTINCT FROM
            (EXCLUDED.tournaments_played, EXCLUDED.wins, EXCLUDED.final_tables, EXCLUDED.itm_finishes, EXCLUDED.total_prizes, EXCLUDED.total_buy_ins, EXCLUDED.biggest_win, EXCLUDED.username)
      RETURNING 1
    )
    SELECT (SELECT count(*)::integer FROM fold),
           (SELECT count(*)::integer FROM removed),
           (SELECT count(*)::integer FROM written)
      INTO v_pairs, v_removed, v_written;
  ELSIF v_has_retro THEN
    WITH retro_tournaments AS MATERIALIZED (
      SELECT t.id, t.club_id
        FROM public.tournaments t
       WHERE t.updated_at >= v_dirty_cutoff
         AND (
           t.ended_at < v_prev_before
           OR (
             t.ended_at IS NULL
             AND t.created_at < v_prev_before
             AND upper(COALESCE(t.status, '')) NOT IN (
               'ANNOUNCED', 'REGISTERING', 'LATE_REG', 'RUNNING', 'COMPLETING'
             )
           )
           OR (
             t.ended_at >= v_prev_before
             AND t.ended_at < v_before
             AND t.updated_at > t.ended_at + interval '10 minutes'
           )
         )
    ), dirty_pairs AS MATERIALIZED (
      SELECT DISTINCT rt.club_id, tp.user_id
        FROM retro_tournaments rt
        JOIN public.tournament_players tp ON tp.tournament_id = rt.id
       WHERE rt.club_id IS NOT NULL
      UNION
      SELECT DISTINCT x.club_id, x.user_id
        FROM retro_tournaments rt
        JOIN public.tournament_players tp ON tp.tournament_id = rt.id
        JOIN smarter_private.club_tournament_leaderboard_totals x ON x.user_id = tp.user_id
       WHERE rt.club_id IS NULL
    ), recomputed AS MATERIALIZED (
      SELECT dp.club_id, dp.user_id,
             agg.tournaments_played,
             agg.wins,
             agg.final_tables,
             agg.itm_finishes,
             agg.total_prizes,
             agg.total_buy_ins,
             agg.biggest_win,
             agg.username
        FROM dirty_pairs dp
        CROSS JOIN LATERAL (
          SELECT count(*)::integer AS tournaments_played,
                 (count(*) FILTER (WHERE tp.position = 1))::integer AS wins,
                 (count(*) FILTER (WHERE tp.position IS NOT NULL AND tp.position <= 9))::integer AS final_tables,
                 (count(*) FILTER (WHERE COALESCE(tp.prize, 0) > 0))::integer AS itm_finishes,
                 COALESCE(sum(tp.prize), 0)::numeric AS total_prizes,
                 sum(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0))::numeric AS total_buy_ins,
                 COALESCE(max(tp.prize), 0)::numeric AS biggest_win,
                 max(tp.username) AS username
            FROM public.tournament_players tp
            JOIN public.tournaments t ON t.id = tp.tournament_id
           WHERE tp.user_id = dp.user_id
             AND t.club_id = dp.club_id
             AND tp.status IN ('eliminated', 'winner')
             AND t.is_private IS NOT TRUE
             AND t.ended_at < v_before
          HAVING count(*) > 0
        ) agg
    ), removed AS (
      DELETE FROM smarter_private.club_tournament_leaderboard_totals x
       USING dirty_pairs dp
       WHERE x.club_id = dp.club_id
         AND x.user_id = dp.user_id
         AND NOT EXISTS (
           SELECT 1 FROM recomputed r WHERE r.club_id = x.club_id AND r.user_id = x.user_id
         )
      RETURNING 1
    ), retro_written AS (
      INSERT INTO smarter_private.club_tournament_leaderboard_totals AS x
        (club_id, user_id, tournaments_played, wins, final_tables, itm_finishes, total_prizes, total_buy_ins, biggest_win, username)
      SELECT club_id, user_id, tournaments_played, wins, final_tables, itm_finishes, total_prizes, total_buy_ins, biggest_win, username
        FROM recomputed
      ON CONFLICT (club_id, user_id) DO UPDATE SET
        tournaments_played = EXCLUDED.tournaments_played, wins = EXCLUDED.wins,
        final_tables = EXCLUDED.final_tables, itm_finishes = EXCLUDED.itm_finishes,
        total_prizes = EXCLUDED.total_prizes, total_buy_ins = EXCLUDED.total_buy_ins,
        biggest_win = EXCLUDED.biggest_win, username = EXCLUDED.username
      WHERE (x.tournaments_played, x.wins, x.final_tables, x.itm_finishes, x.total_prizes, x.total_buy_ins, x.biggest_win, x.username)
            IS DISTINCT FROM
            (EXCLUDED.tournaments_played, EXCLUDED.wins, EXCLUDED.final_tables, EXCLUDED.itm_finishes, EXCLUDED.total_prizes, EXCLUDED.total_buy_ins, EXCLUDED.biggest_win, EXCLUDED.username)
      RETURNING 1
    ), delta AS MATERIALIZED (
      SELECT t.club_id, tp.user_id,
             count(*)::integer AS tournaments_played,
             (count(*) FILTER (WHERE tp.position = 1))::integer AS wins,
             (count(*) FILTER (WHERE tp.position IS NOT NULL AND tp.position <= 9))::integer AS final_tables,
             (count(*) FILTER (WHERE COALESCE(tp.prize, 0) > 0))::integer AS itm_finishes,
             COALESCE(sum(tp.prize), 0)::numeric AS total_prizes,
             sum(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0))::numeric AS total_buy_ins,
             COALESCE(max(tp.prize), 0)::numeric AS biggest_win,
             max(tp.username) AS username
        FROM public.tournaments t
        JOIN public.tournament_players tp ON tp.tournament_id = t.id
       WHERE v_before > v_prev_before
         AND t.ended_at >= v_prev_before
         AND t.ended_at < v_before
         AND t.is_private IS NOT TRUE
         AND t.club_id IS NOT NULL
         AND tp.status IN ('eliminated', 'winner')
         AND NOT EXISTS (
           SELECT 1
             FROM dirty_pairs dp
            WHERE dp.club_id = t.club_id
              AND dp.user_id = tp.user_id
         )
       GROUP BY t.club_id, tp.user_id
    ), delta_written AS (
      INSERT INTO smarter_private.club_tournament_leaderboard_totals AS x
        (club_id, user_id, tournaments_played, wins, final_tables, itm_finishes, total_prizes, total_buy_ins, biggest_win, username)
      SELECT club_id, user_id, tournaments_played, wins, final_tables, itm_finishes, total_prizes, total_buy_ins, biggest_win, username
        FROM delta
      ON CONFLICT (club_id, user_id) DO UPDATE SET
        tournaments_played = x.tournaments_played + EXCLUDED.tournaments_played,
        wins = x.wins + EXCLUDED.wins,
        final_tables = x.final_tables + EXCLUDED.final_tables,
        itm_finishes = x.itm_finishes + EXCLUDED.itm_finishes,
        total_prizes = x.total_prizes + EXCLUDED.total_prizes,
        total_buy_ins = x.total_buy_ins + EXCLUDED.total_buy_ins,
        biggest_win = GREATEST(x.biggest_win, EXCLUDED.biggest_win),
        username = CASE
          WHEN x.username IS NULL THEN EXCLUDED.username
          WHEN EXCLUDED.username IS NULL THEN x.username
          ELSE GREATEST(x.username, EXCLUDED.username)
        END
      RETURNING 1
    )
    SELECT (SELECT count(*)::integer FROM removed),
           (SELECT count(*)::integer FROM retro_written),
           (SELECT count(*)::integer FROM delta_written)
      INTO v_removed, v_written, v_delta_written;
    v_written := v_written + v_delta_written;
    SELECT count(*)::integer INTO v_pairs FROM smarter_private.club_tournament_leaderboard_totals;
  ELSIF v_before > v_prev_before THEN
    WITH delta AS MATERIALIZED (
      SELECT t.club_id, tp.user_id,
             count(*)::integer AS tournaments_played,
             (count(*) FILTER (WHERE tp.position = 1))::integer AS wins,
             (count(*) FILTER (WHERE tp.position IS NOT NULL AND tp.position <= 9))::integer AS final_tables,
             (count(*) FILTER (WHERE COALESCE(tp.prize, 0) > 0))::integer AS itm_finishes,
             COALESCE(sum(tp.prize), 0)::numeric AS total_prizes,
             sum(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0))::numeric AS total_buy_ins,
             COALESCE(max(tp.prize), 0)::numeric AS biggest_win,
             max(tp.username) AS username
        FROM public.tournaments t
        JOIN public.tournament_players tp ON tp.tournament_id = t.id
       WHERE t.ended_at >= v_prev_before
         AND t.ended_at < v_before
         AND t.is_private IS NOT TRUE
         AND t.club_id IS NOT NULL
         AND tp.status IN ('eliminated', 'winner')
       GROUP BY t.club_id, tp.user_id
    ), written AS (
      INSERT INTO smarter_private.club_tournament_leaderboard_totals AS x
        (club_id, user_id, tournaments_played, wins, final_tables, itm_finishes, total_prizes, total_buy_ins, biggest_win, username)
      SELECT club_id, user_id, tournaments_played, wins, final_tables, itm_finishes, total_prizes, total_buy_ins, biggest_win, username
        FROM delta
      ON CONFLICT (club_id, user_id) DO UPDATE SET
        tournaments_played = x.tournaments_played + EXCLUDED.tournaments_played,
        wins = x.wins + EXCLUDED.wins,
        final_tables = x.final_tables + EXCLUDED.final_tables,
        itm_finishes = x.itm_finishes + EXCLUDED.itm_finishes,
        total_prizes = x.total_prizes + EXCLUDED.total_prizes,
        total_buy_ins = x.total_buy_ins + EXCLUDED.total_buy_ins,
        biggest_win = GREATEST(x.biggest_win, EXCLUDED.biggest_win),
        username = CASE
          WHEN x.username IS NULL THEN EXCLUDED.username
          WHEN EXCLUDED.username IS NULL THEN x.username
          ELSE GREATEST(x.username, EXCLUDED.username)
        END
      RETURNING 1
    )
    SELECT (SELECT count(*)::integer FROM written) INTO v_written;
    v_removed := 0;
    SELECT count(*)::integer INTO v_pairs FROM smarter_private.club_tournament_leaderboard_totals;
  ELSE
    v_written := 0;
    v_removed := 0;
    SELECT count(*)::integer INTO v_pairs FROM smarter_private.club_tournament_leaderboard_totals;
  END IF;

  INSERT INTO smarter_private.club_tournament_leaderboard_state AS s
    (singleton, folded_before, refreshed_at, pairs, rows_written, rows_removed)
  VALUES (true, v_before, now(), v_pairs, v_written, v_removed)
  ON CONFLICT (singleton) DO UPDATE SET
    folded_before = EXCLUDED.folded_before,
    refreshed_at = EXCLUDED.refreshed_at,
    pairs = EXCLUDED.pairs,
    rows_written = EXCLUDED.rows_written,
    rows_removed = EXCLUDED.rows_removed;

  RETURN jsonb_build_object(
    'folded_before', v_before,
    'pairs', v_pairs,
    'rows_written', v_written,
    'rows_removed', v_removed
  );
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.refresh_club_tournament_leaderboard_totals() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.refresh_club_tournament_leaderboard_totals() TO service_role;

DO $postcheck$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.refresh_club_tournament_leaderboard_totals()'::regprocedure))
     IS DISTINCT FROM '1fff7ea90e6a8faf8212687d50d579a0' THEN
    RAISE EXCEPTION 'leaderboard-fold-running-fix: refresh_club_tournament_leaderboard_totals post-image mismatch';
  END IF;
END $postcheck$;

-- @probe-for: smarter_private.refresh_club_tournament_leaderboard_totals
DO $probe$
DECLARE v_r jsonb;
BEGIN
  INSERT INTO smarter_private.club_tournament_leaderboard_state
    (singleton, folded_before, refreshed_at, pairs, rows_written, rows_removed)
  VALUES (true, now() - interval '15 minutes', now(), 0, 0, 0)
  ON CONFLICT (singleton) DO NOTHING;
  v_r := smarter_private.refresh_club_tournament_leaderboard_totals();
  IF NOT (v_r ? 'folded_before' OR v_r ? 'skipped') THEN
    RAISE EXCEPTION 'refresh_club_tournament_leaderboard_totals probe unexpected: %', v_r;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
