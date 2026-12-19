-- 20261219033523_hand_gap_seatless_rebuy_lock_incremental_fold_and_f06_receipt.sql
--
-- TOURNAMENT HAND-GAP DATABASE ROOT-CAUSE FIXES (incident bf089610, 2026-12-19):
--
--   1. public.process_tournament_rebuy(uuid,uuid,text,numeric,numeric,integer,text):
--      A seatless rebuy (where hand settlement already set table_seats.left_at IS NOT NULL)
--      previously locked v_candidate_peek.table_id FOR UPDATE via
--      fn_ca_lock_tournament_rebuy_acquisition AND held 'atomic-table:' || old_table_id
--      across the entire 1.2-3.1 s bounty/promo/wallet purchase transaction before
--      choosing a fresh destination table in fn_ca_choose_tournament_seat_locked.
--      That blocked the departed bust table's next hand retention/commit right after
--      an all_in_showdown bust (55% of delayed hands, P95 +4479 ms after a bust).
--      Now v_table_id is resolved only when the player still occupies a live zero-stack
--      chair (left_at IS NULL, legacy pod zero-seat); seatless rebuys pass NULL to
--      fn_ca_lock_tournament_rebuy_acquisition and lock only their chosen destination
--      table at final seat assignment.
--
--   2. public.fn_ca_choose_tournament_seat_locked(uuid,uuid,uuid,integer):
--      Replaces the double generate_series x NOT EXISTS correlated table_seats loops
--      per open table with direct count(DISTINCT occupied.seat_number) predicates,
--      preserving exact ordering and FOR UPDATE OF tb semantics while reducing
--      per-rebuy table_seats index probes across large MTTs.
--
--   3. smarter_private.refresh_club_tournament_leaderboard_totals():
--      Replaces the unconditional 30-minute full-history scan (3.29M tournament_players
--      x 1.0M tournaments, 99.5 s and ~1 GiB disk reads at :12/:42 during prime time)
--      with exact monoid window-delta folding over [folded_before, v_before) via
--      idx_tournaments_ended_at -> idx_tourn_players_tourn, plus automatic dirty-pair
--      career recomputation via idx_tournaments_updated_at whenever a previously folded
--      tournament is retroactively modified. Cold start still runs the full fold once.
--
--   4. public.fn_ca_hand_post_commit_with_f06_receipt(uuid,uuid,uuid,uuid):
--      Additive service_role RPC executing fn_ca_process_hand_post_commit_obligations
--      and fn_f06_finish_hand('accepted') in one round trip, isolating F06 errors in
--      a subtransaction so completed hand obligations always commit durably.
--
-- LOCK FOOTPRINT: CREATE OR REPLACE FUNCTION only. Zero DDL on tables or indexes.
--
-- @live-proof: md5(pg_get_functiondef('smarter_private.refresh_club_tournament_leaderboard_totals()'::regprocedure)) = '14cb0bc6eae4a8a764b3f96b4d4341c8' AND md5(pg_get_functiondef('public.fn_ca_hand_post_commit_with_f06_receipt(uuid,uuid,uuid,uuid)'::regprocedure)) = '8144148fc0e6f4ffd1dc2bd87e109574' AND md5(pg_get_functiondef('public.fn_ca_choose_tournament_seat_locked(uuid,uuid,uuid,integer)'::regprocedure)) = '738403620c07d658bbc6b669c4e15cd1' AND md5(pg_get_functiondef('public.process_tournament_rebuy(uuid,uuid,text,numeric,numeric,integer,text)'::regprocedure)) = '4fb1efabc14c8cefd9030ddf044a3e1e' AND NOT has_function_privilege('anon', 'public.fn_ca_hand_post_commit_with_f06_receipt(uuid,uuid,uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_hand_post_commit_with_f06_receipt(uuid,uuid,uuid,uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ca_hand_post_commit_with_f06_receipt(uuid,uuid,uuid,uuid)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- Pin pre-image of refresh_club_tournament_leaderboard_totals() and verify required dependencies.
DO $precheck$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.refresh_club_tournament_leaderboard_totals()'::regprocedure))
     IS DISTINCT FROM '924d79649274458862272e98a4427e44' THEN
    RAISE EXCEPTION 'hand-gap-db-fix: smarter_private.refresh_club_tournament_leaderboard_totals() pre-image drifted from 924d79649274458862272e98a4427e44';
  END IF;
  IF to_regprocedure('public.fn_ca_process_hand_post_commit_obligations(uuid)') IS NULL
     OR to_regprocedure('public.fn_f06_finish_hand(uuid,uuid,uuid,text,uuid)') IS NULL
     OR to_regprocedure('public.fn_ca_lock_tournament_rebuy_acquisition(uuid,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'hand-gap-db-fix: required post-commit / F06 / rebuy helper functions missing';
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
  v_has_retro boolean := false;
  v_pairs integer := 0;
  v_written integer := 0;
  v_removed integer := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('club-tournament-leaderboard-fold', 0)) THEN
    RETURN jsonb_build_object('skipped', 'a fold is already running');
  END IF;

  SELECT s.folded_before, s.refreshed_at
    INTO v_prev_before, v_prev_refreshed
    FROM smarter_private.club_tournament_leaderboard_state s
   WHERE s.singleton IS TRUE;

  IF v_prev_before IS NOT NULL AND v_before >= v_prev_before THEN
    SELECT EXISTS (
      SELECT 1
        FROM public.tournaments t
       WHERE t.updated_at >= COALESCE(v_prev_refreshed, v_prev_before) - interval '2 minutes'
         AND (
           t.ended_at < v_prev_before
           OR (t.ended_at IS NULL AND t.created_at < v_prev_before)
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
    WITH changed_tournaments AS MATERIALIZED (
      SELECT t.id, t.club_id
        FROM public.tournaments t
       WHERE t.updated_at >= COALESCE(v_prev_refreshed, v_prev_before) - interval '2 minutes'
         AND (
           t.ended_at < v_prev_before
           OR (t.ended_at IS NULL AND t.created_at < v_prev_before)
         )
      UNION
      SELECT t.id, t.club_id
        FROM public.tournaments t
       WHERE t.ended_at >= v_prev_before
         AND t.ended_at < v_before
         AND t.club_id IS NOT NULL
    ), dirty_pairs AS MATERIALIZED (
      SELECT DISTINCT ct.club_id, tp.user_id
        FROM changed_tournaments ct
        JOIN public.tournament_players tp ON tp.tournament_id = ct.id
       WHERE ct.club_id IS NOT NULL
      UNION
      SELECT DISTINCT x.club_id, x.user_id
        FROM changed_tournaments ct
        JOIN public.tournament_players tp ON tp.tournament_id = ct.id
        JOIN smarter_private.club_tournament_leaderboard_totals x ON x.user_id = tp.user_id
       WHERE ct.club_id IS NULL
    ), recomputed AS MATERIALIZED (
      SELECT dp.club_id, dp.user_id,
             count(*)::integer AS tournaments_played,
             (count(*) FILTER (WHERE tp.position = 1))::integer AS wins,
             (count(*) FILTER (WHERE tp.position IS NOT NULL AND tp.position <= 9))::integer AS final_tables,
             (count(*) FILTER (WHERE COALESCE(tp.prize, 0) > 0))::integer AS itm_finishes,
             COALESCE(sum(tp.prize), 0)::numeric AS total_prizes,
             sum(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0))::numeric AS total_buy_ins,
             COALESCE(max(tp.prize), 0)::numeric AS biggest_win,
             max(tp.username) AS username
        FROM dirty_pairs dp
        JOIN public.tournament_players tp ON tp.user_id = dp.user_id
        JOIN public.tournaments t ON t.id = tp.tournament_id AND t.club_id = dp.club_id
       WHERE tp.status IN ('eliminated', 'winner')
         AND t.is_private IS NOT TRUE
         AND t.ended_at < v_before
       GROUP BY dp.club_id, dp.user_id
    ), removed AS (
      DELETE FROM smarter_private.club_tournament_leaderboard_totals x
       USING dirty_pairs dp
       WHERE x.club_id = dp.club_id
         AND x.user_id = dp.user_id
         AND NOT EXISTS (
           SELECT 1 FROM recomputed r WHERE r.club_id = x.club_id AND r.user_id = x.user_id
         )
      RETURNING 1
    ), written AS (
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
    )
    SELECT (SELECT count(*)::integer FROM removed),
           (SELECT count(*)::integer FROM written)
      INTO v_removed, v_written;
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

CREATE OR REPLACE FUNCTION public.fn_ca_hand_post_commit_with_f06_receipt(
  p_hand_id uuid,
  p_tournament_id uuid DEFAULT NULL::uuid,
  p_lease_generation uuid DEFAULT NULL::uuid,
  p_permit_id uuid DEFAULT NULL::uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'smarter_private', 'pg_temp'
AS $function$
DECLARE
  v_obligations jsonb;
  v_f06_receipt jsonb;
  v_f06_sqlstate text;
  v_f06_message text;
BEGIN
  v_obligations := public.fn_ca_process_hand_post_commit_obligations(p_hand_id);
  IF COALESCE((v_obligations->>'ok')::boolean, false) IS NOT TRUE
     OR p_tournament_id IS NULL
     OR p_lease_generation IS NULL
     OR p_permit_id IS NULL THEN
    RETURN v_obligations;
  END IF;

  BEGIN
    v_f06_receipt := public.fn_f06_finish_hand(
      p_tournament_id,
      p_lease_generation,
      p_permit_id,
      'accepted',
      p_hand_id
    );
    RETURN v_obligations || jsonb_build_object('f06_receipt', v_f06_receipt);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS
      v_f06_sqlstate = RETURNED_SQLSTATE,
      v_f06_message = MESSAGE_TEXT;
    RETURN v_obligations || jsonb_build_object(
      'f06_error', jsonb_build_object(
        'code', v_f06_sqlstate,
        'message', v_f06_message
      )
    );
  END;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_hand_post_commit_with_f06_receipt(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_hand_post_commit_with_f06_receipt(uuid, uuid, uuid, uuid) TO service_role;

-- Anchored substitutions on pinned production pre-images, preserving owner, ACL, SECURITY DEFINER and proconfig.
DO $subs$
DECLARE
  r record;
  i integer;
  v_sig regprocedure;
  v_def text;
  v_n integer;
  v_acl text;
  v_owner oid;
  v_definer boolean;
  v_config text[];
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.process_tournament_rebuy(uuid,uuid,text,numeric,numeric,integer,text)',
       'e706a316c7c825ec4da1568d81e9bfe0', '4fb1efabc14c8cefd9030ddf044a3e1e',
       ARRAY[
$o1$  ELSE
    v_table_id:=v_candidate_peek.table_id;$o1$,
$o2$    -- The shared lane's seat root: the seat gate's refusals and player
    -- keys and the candidate's table row, without its field-wide row locks.
    v_gate:=public.fn_ca_lock_tournament_rebuy_acquisition(
      p_tournament_id,v_table_id,p_user_id);
    IF COALESCE((v_gate->>'ok')::boolean,false) IS NOT TRUE THEN
      RAISE EXCEPTION 'tournament rebuy root refused: %',
        COALESCE(v_gate->>'reason','unknown') USING ERRCODE='55000';
    END IF;
    -- A REBUY NEVER CROSSES A HAND OF ITS TABLE (20261119013430). A hand
    -- commit takes the tournament row, then its table row, then this key;
    -- the seat root above took the first two, so the key comes now. Taken
    -- before the tournament row it closed a cycle with a hand commit of the
    -- candidate's table, which is the table still dealing.
    PERFORM pg_advisory_xact_lock(
      hashtextextended('atomic-table:'||v_table_id::text,0));$o2$,
$o3$    ELSIF v_live_count=1 THEN
      SELECT s.* INTO v_live$o3$
       ],
       ARRAY[
$n1$  ELSE
    v_table_id:=NULL;$n1$,
$n2$    -- Only lock the historical bust table when the player STILL occupies a
    -- live zero-stack chair in this tournament (legacy pod zero-seat). Seatless
    -- busts (left_at IS NOT NULL) choose a fresh table after funding, so
    -- locking the departed table blocked its next hand retention/commit.
    SELECT s.table_id INTO v_table_id
      FROM public.table_seats s
      JOIN public.tables tb ON tb.id=s.table_id
     WHERE tb.tournament_id=p_tournament_id
       AND s.user_id=p_user_id
       AND s.left_at IS NULL
     ORDER BY (s.id=v_candidate_peek.seat_id) DESC, s.id
     LIMIT 1;
    v_gate:=public.fn_ca_lock_tournament_rebuy_acquisition(
      p_tournament_id,v_table_id,p_user_id);
    IF COALESCE((v_gate->>'ok')::boolean,false) IS NOT TRUE THEN
      RAISE EXCEPTION 'tournament rebuy root refused: %',
        COALESCE(v_gate->>'reason','unknown') USING ERRCODE='55000';
    END IF;
    IF v_table_id IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(
        hashtextextended('atomic-table:'||v_table_id::text,0));
    END IF;$n2$,
$n3$    ELSIF v_live_count=1 THEN
      IF v_table_id IS NULL THEN
        RAISE EXCEPTION 'TOURNAMENT_PURCHASE_PLAYER_BUSY: retry this same purchase request'
          USING ERRCODE='55P03';
      END IF;
      SELECT s.* INTO v_live$n3$
       ]),

      ('public.fn_ca_choose_tournament_seat_locked(uuid,uuid,uuid,integer)',
       '7fa720c93a27e9a95026c26b64bf4622', '738403620c07d658bbc6b669c4e15cd1',
       ARRAY[
$o4$     AND EXISTS (
       SELECT 1
         FROM generate_series(
           1,LEAST(v_tournament_cap,
             GREATEST(2,COALESCE(NULLIF(tb.max_players,0),v_tournament_cap))))
           AS legal(seat_number)
        WHERE NOT EXISTS (
          SELECT 1 FROM public.table_seats occupied
           WHERE occupied.table_id=tb.id
             AND occupied.seat_number=legal.seat_number
             AND occupied.left_at IS NULL))$o4$,
$o5$     (
       SELECT count(*)
         FROM generate_series(
           1,LEAST(v_tournament_cap,
             GREATEST(2,COALESCE(NULLIF(tb.max_players,0),v_tournament_cap))))
           AS legal(seat_number)
        WHERE NOT EXISTS (
          SELECT 1 FROM public.table_seats occupied
           WHERE occupied.table_id=tb.id
             AND occupied.seat_number=legal.seat_number
             AND occupied.left_at IS NULL)) DESC,$o5$
       ],
       ARRAY[
$n4$     AND (
       SELECT count(DISTINCT occupied.seat_number)::integer
         FROM public.table_seats occupied
        WHERE occupied.table_id=tb.id
          AND occupied.left_at IS NULL
          AND occupied.seat_number BETWEEN 1 AND LEAST(
            v_tournament_cap,
            GREATEST(2,COALESCE(NULLIF(tb.max_players,0),v_tournament_cap)))
     ) < LEAST(
       v_tournament_cap,
       GREATEST(2,COALESCE(NULLIF(tb.max_players,0),v_tournament_cap)))$n4$,
$n5$     (
       LEAST(
         v_tournament_cap,
         GREATEST(2,COALESCE(NULLIF(tb.max_players,0),v_tournament_cap)))
       - (
         SELECT count(DISTINCT occupied.seat_number)::integer
           FROM public.table_seats occupied
          WHERE occupied.table_id=tb.id
            AND occupied.left_at IS NULL
            AND occupied.seat_number BETWEEN 1 AND LEAST(
              v_tournament_cap,
              GREATEST(2,COALESCE(NULLIF(tb.max_players,0),v_tournament_cap)))
       )) DESC,$n5$
       ])
    ) AS t(sig, pre_md5, post_md5, olds, news)
  LOOP
    v_sig := r.sig::regprocedure;
    SELECT proacl::text, proowner, prosecdef, proconfig
      INTO v_acl, v_owner, v_definer, v_config
      FROM pg_catalog.pg_proc
     WHERE oid = v_sig;
    v_def := pg_get_functiondef(v_sig);
    IF md5(v_def) <> r.pre_md5 THEN
      RAISE EXCEPTION 'hand-gap-db-fix: % pre-image drifted (got %, expected %)',
        r.sig, md5(v_def), r.pre_md5;
    END IF;
    FOR i IN 1..array_length(r.olds, 1) LOOP
      v_n := (length(v_def) - length(replace(v_def, r.olds[i], ''))) / length(r.olds[i]);
      IF v_n <> 1 THEN
        RAISE EXCEPTION 'hand-gap-db-fix: % anchor % found % times, expected 1',
          r.sig, i, v_n;
      END IF;
      v_def := replace(v_def, r.olds[i], r.news[i]);
    END LOOP;
    EXECUTE v_def;
    IF md5(pg_get_functiondef(v_sig)) <> r.post_md5 THEN
      RAISE EXCEPTION 'hand-gap-db-fix: % post-image mismatch (got %, expected %)',
        r.sig, md5(pg_get_functiondef(v_sig)), r.post_md5;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc
       WHERE oid = v_sig
         AND (proacl::text IS DISTINCT FROM v_acl
              OR proowner IS DISTINCT FROM v_owner
              OR prosecdef IS DISTINCT FROM v_definer
              OR proconfig IS DISTINCT FROM v_config)
    ) THEN
      RAISE EXCEPTION 'hand-gap-db-fix: % metadata changed on replace', r.sig;
    END IF;
  END LOOP;
END $subs$;

DO $postcheck$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.refresh_club_tournament_leaderboard_totals()'::regprocedure))
     IS DISTINCT FROM '14cb0bc6eae4a8a764b3f96b4d4341c8' THEN
    RAISE EXCEPTION 'hand-gap-db-fix: refresh_club_tournament_leaderboard_totals post-image mismatch';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_hand_post_commit_with_f06_receipt(uuid,uuid,uuid,uuid)'::regprocedure))
     IS DISTINCT FROM '8144148fc0e6f4ffd1dc2bd87e109574' THEN
    RAISE EXCEPTION 'hand-gap-db-fix: fn_ca_hand_post_commit_with_f06_receipt post-image mismatch';
  END IF;
END $postcheck$;

-- Install-time probes (each unwound via probe-unwind).

-- @probe-for: smarter_private.refresh_club_tournament_leaderboard_totals
DO $probe$
DECLARE v_r jsonb;
BEGIN
  -- Seed a fold boundary 15 minutes ago when running on a schema-only empty copy so
  -- both production and empty rehearsal exercise the fast incremental fold path.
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

-- @probe-for: public.fn_ca_hand_post_commit_with_f06_receipt
DO $probe$
DECLARE v_r jsonb;
BEGIN
  v_r := public.fn_ca_hand_post_commit_with_f06_receipt(
    gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid());
  IF v_r->>'reason' IS DISTINCT FROM 'not_found' THEN
    RAISE EXCEPTION 'fn_ca_hand_post_commit_with_f06_receipt probe unexpected: %', v_r;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_choose_tournament_seat_locked
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_choose_tournament_seat_locked(NULL, NULL, NULL, NULL);
    RAISE EXCEPTION 'fn_ca_choose_tournament_seat_locked expected 22023 on NULL inputs';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.process_tournament_rebuy
DO $probe$
BEGIN
  BEGIN
    PERFORM public.process_tournament_rebuy(NULL, NULL, 'rebuy', 0, 0, NULL, NULL);
    RAISE EXCEPTION 'process_tournament_rebuy expected 22023 or 28000 on NULL inputs';
  EXCEPTION
    WHEN SQLSTATE '22023' THEN NULL;
    WHEN SQLSTATE '28000' THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
