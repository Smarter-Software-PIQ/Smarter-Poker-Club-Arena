-- 20261231193155_closing_a_games_last_table_closes_the_game.sql
--
-- CLOSING A GAME'S LAST TABLE CLOSES THE GAME (2026-12-31)
--
-- An owner could not close a Lightning game. fn_close_managed_game closed the
-- table and then switched the game off only when that table's role was 'main'.
-- A Lightning game opens on a 'feeder' (it becomes Main 1 when a second table
-- opens), so the owner's Close answered ok, the game stayed on, and the cluster
-- controller opened a new table within seconds. The standalone club certificate
-- found it on its first run: two closed games were back with a new table each.
--
-- Now a game is also switched off when the table closed was the only one it had
-- open. A feeder closed beside other open tables still closes that table alone.
-- A close that would end the game is refused while anybody is still in its
-- Lightning pool, as it already is while anybody is on the table's chairs.
--
-- Same signature, owner and grants. No row changes until an owner closes a game.
--
-- Regression: tests/unit/closingAGamesLastTableClosesTheGame.pg.test.ts.
--
-- @replaces-md5: public.fn_close_managed_game(text,uuid)=f73c8b9cbfea175425edbe0e5d76862a
-- @live-proof: position('v_role = ''main'' OR v_last' in pg_get_functiondef('public.fn_close_managed_game(text,uuid)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_close_managed_game(text,uuid)'::regprocedure))
     <> 'f73c8b9cbfea175425edbe0e5d76862a' THEN
    RAISE EXCEPTION 'fn_close_managed_game is not the reviewed definition';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_close_managed_game(p_kind text, p_game_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_club uuid;
  v_status text;
  v_cluster uuid;
  v_role text;
  v_initial_cluster uuid;
  v_cancel jsonb;
  v_last boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;

  IF p_kind = 'table' THEN
    -- Match the cluster controller's game-to-table order. Authorize the
    -- initial scope before locking, then recheck the locked table below.
    SELECT club_id, cluster_id
      INTO v_club, v_initial_cluster
      FROM public.tables
     WHERE id = p_game_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'game_not_found');
    END IF;
    IF NOT public.fn_can_create_games(v_club, v_uid) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
    END IF;
    IF v_initial_cluster IS NOT NULL THEN
      PERFORM 1
        FROM public.cash_games
       WHERE id = v_initial_cluster
       FOR UPDATE;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'game_not_found');
      END IF;
    END IF;

    SELECT club_id, status, cluster_id, role
      INTO v_club, v_status, v_cluster, v_role
      FROM public.tables
     WHERE id = p_game_id
     -- @lifecycle-exclusive-lock: nobody may take a chair or open a table for the game while it closes.
     FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'game_not_found');
    END IF;
    IF v_cluster IS DISTINCT FROM v_initial_cluster THEN
      RAISE EXCEPTION 'STALE_GAME_CONTEXT: table changed games while closing'
        USING ERRCODE = '55000';
    END IF;
    IF NOT public.fn_can_create_games(v_club, v_uid) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
    END IF;
    IF lower(COALESCE(v_status, '')) IN (
      'closed', 'completed', 'cancelled', 'finished'
    ) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'already_closed');
    END IF;

    -- The native admission FK serializes new seats against this parent lock.
    -- A refusal needs a snapshot, not a seat lock ahead of an engine cashout.
    PERFORM 1
      FROM public.table_seats ts
     WHERE ts.table_id = p_game_id
       AND ts.left_at IS NULL
     LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'players_seated');
    END IF;

    -- The game's last open table. The game row above is locked, and so is every
    -- writer that opens a table for it, so the answer holds until commit.
    IF v_cluster IS NOT NULL THEN
      v_last := NOT EXISTS (
        SELECT 1 FROM public.tables t
         WHERE t.cluster_id = v_cluster AND t.id <> p_game_id
           AND NOT COALESCE(t.is_deleted, false)
           AND lower(COALESCE(t.status, '')) NOT IN ('closed', 'completed', 'cancelled', 'finished'));
      -- A Lightning player can be between hands, in the pool and on no chair.
      IF (v_last OR v_role = 'main') AND EXISTS (
        SELECT 1 FROM public.lightning_pool_session s
         WHERE s.cluster_id = v_cluster AND s.exited_at IS NULL) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'players_seated');
      END IF;
    END IF;

    UPDATE public.tables
       SET status = 'closed', lifecycle = 'closed', current_players = 0, updated_at = now()
     WHERE id = p_game_id;

    -- Closing the main table, or the only one left, closes the game. A Lightning
    -- game opens on a feeder, so until 20261231 it stayed on and the controller
    -- opened another table within seconds.
    IF v_cluster IS NOT NULL AND (v_role = 'main' OR v_last) THEN
      UPDATE public.cash_games
         SET enabled = false,
             state = 'dormant',
             closed_at = now(),
             closed_by = v_uid,
             updated_at = now()
       WHERE id = v_cluster
         AND enabled;
    END IF;
    RETURN jsonb_build_object('ok', true);
  ELSIF p_kind = 'tournament' THEN
    -- Every terminal owner takes this lock before the first tournament row.
    IF p_game_id IS NOT NULL THEN PERFORM smarter_private.cancellation_lane(p_game_id); END IF;

    SELECT club_id, status
      INTO v_club, v_status
      FROM public.tournaments
     WHERE id = p_game_id
     -- @lifecycle-exclusive-lock: a cancellation reads the event it is about to end.
     FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'game_not_found');
    END IF;
    IF NOT public.fn_can_create_games(v_club, v_uid) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
    END IF;
    IF upper(COALESCE(v_status, '')) IN (
      'COMPLETED', 'CANCELLED', 'CANCELED', 'COMPLETING'
    ) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'already_closed');
    END IF;

    PERFORM 1
      FROM public.tournament_players tp
     WHERE tp.tournament_id = p_game_id
     FOR UPDATE;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'players_registered');
    END IF;

    PERFORM set_config('app.managed_game_lifecycle', 'on', true);
    v_cancel := public.atomic_cancel_tournament(p_game_id, v_uid);
    PERFORM set_config('app.managed_game_lifecycle', '', true);
    IF v_cancel->>'ok' IS DISTINCT FROM 'true'
       OR v_cancel->>'fully_settled' IS DISTINCT FROM 'true'
       OR v_cancel->>'status' IS DISTINCT FROM 'CANCELLED'
       OR v_cancel->>'tournament_id' IS DISTINCT FROM p_game_id::text
       OR (v_cancel->>'source_player_count')::integer IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION
        'managed tournament close did not return its exact atomic cancellation receipt'
        USING ERRCODE = 'P0404';
    END IF;
    RETURN jsonb_build_object('ok', true);
  END IF;

  RETURN jsonb_build_object('ok', false, 'reason', 'invalid_game_kind');
END;
$function$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_close_managed_game(text,uuid)'::regprocedure))
     <> '4f41a6e551b184c6f916806f1a26c63e' THEN
    RAISE EXCEPTION 'installed: %', md5(pg_get_functiondef('public.fn_close_managed_game(text,uuid)'::regprocedure));
  END IF;
END $post$;

REVOKE ALL ON FUNCTION public.fn_close_managed_game(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_close_managed_game(text, uuid) TO service_role;

-- Runs the whole table path against a table that does not exist. Undone either way.
-- @probe-for: public.fn_close_managed_game
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  IF public.fn_close_managed_game('table', gen_random_uuid()) ->> 'reason'
     IS DISTINCT FROM 'game_not_found' THEN
    RAISE EXCEPTION 'an unknown table was not refused';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
