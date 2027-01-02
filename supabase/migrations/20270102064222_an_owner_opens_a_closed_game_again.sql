-- 20270102064222_an_owner_opens_a_closed_game_again.sql
--
-- AN OWNER OPENS A CLOSED GAME AGAIN (2027-01-02).
--
-- WHY. Closing a game was the one thing on Table Management with no way back. An owner who closed
-- the wrong one filled in the whole form again from memory: for a cash game nine choices, for a
-- tournament several dozen. Everything he had chosen was still on record.
--
-- WHAT. fn_open_game_again(kind, id) makes the same game with the same settings through the owner's
-- own doors, so every rule a new game meets is met here too:
--   cash        fn_cash_game_create, from the closed game's own row and its ruleset
--   tournament  fn_create_tournament_request, from the form he sent when he made it, or from his
--               recurring tournament when that posted it, with the name, start and size he last gave it
-- A tournament whose start has passed starts five minutes from now. A Heads Up or a Spin has no start.
--
-- ONE TAP, ONE GAME. smarter_private.games_opened_again keeps which game replaced which. A second tap,
-- or a tap on an older copy, is answered with the one that is open.
--
-- NOTHING IS LOST, because a game closes only while nobody sits at it or is entered in it. The closed
-- game keeps its own history. A tournament that was played to its end is not opened again, and a
-- board the club makes by itself comes back by itself.
--
-- @replaces-md5: public.fn_open_game_again(text,uuid)=none
-- @live-proof: to_regprocedure('public.fn_open_game_again(text,uuid)') IS NOT NULL AND to_regclass('smarter_private.games_opened_again') IS NOT NULL
-- @live-proof: has_function_privilege('authenticated','public.fn_open_game_again(text,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_open_game_again(text,uuid)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- No foreign key: games are hot tables, and a line about one that is gone harms nobody.
CREATE TABLE smarter_private.games_opened_again (
  game_kind text NOT NULL CHECK (game_kind IN ('table', 'tournament')),
  closed_id uuid NOT NULL,
  opened_id uuid NOT NULL,
  opened_by uuid NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (game_kind, closed_id)
);
ALTER TABLE smarter_private.games_opened_again ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.games_opened_again FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE smarter_private.games_opened_again IS
  'Which game replaced a closed one. For a cash game both ids are public.cash_games, for a tournament public.tournaments.';

CREATE FUNCTION public.fn_open_game_again(p_kind text, p_game_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_club uuid;
  v_id uuid;
  v_next uuid;
  v_game public.cash_games%ROWTYPE;
  v_event public.tournaments%ROWTYPE;
  v_table uuid;
  v_kill text;
  v_config jsonb;
  v_start timestamptz;
  v_result jsonb;
BEGIN
  IF v_uid IS NULL OR NOT COALESCE(public.fn_caller_session_is_live(), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_kind = 'table' THEN
    SELECT t.club_id, t.cluster_id INTO v_club, v_id FROM public.tables t WHERE t.id = p_game_id;
  ELSIF p_kind = 'tournament' THEN
    SELECT t.club_id, t.id INTO v_club, v_id FROM public.tournaments t WHERE t.id = p_game_id;
  ELSE
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  IF v_club IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'game_not_found');
  END IF;
  IF NOT COALESCE(public.fn_can_create_games(v_club, v_uid), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_on_record');
  END IF;

  -- One at a time for the club, so two taps are one game.
  PERFORM pg_advisory_xact_lock(hashtextextended('open-game-again:' || v_club::text, 0));
  LOOP
    SELECT o.opened_id INTO v_next FROM smarter_private.games_opened_again o
     WHERE o.game_kind = p_kind AND o.closed_id = v_id;
    EXIT WHEN NOT FOUND;
    v_id := v_next;
  END LOOP;

  IF p_kind = 'table' THEN
    SELECT * INTO v_game FROM public.cash_games g WHERE g.id = v_id AND g.club_id = v_club;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_on_record');
    END IF;
    IF v_game.enabled AND v_game.closed_at IS NULL THEN
      SELECT t.id INTO v_table FROM public.tables t
       WHERE t.cluster_id = v_id AND lower(COALESCE(t.status, '')) <> 'closed' AND NOT COALESCE(t.is_deleted, false)
       ORDER BY t.created_at LIMIT 1;
      RETURN jsonb_build_object('ok', true, 'already_open', true, 'kind', p_kind, 'id', v_table, 'name', v_game.name);
    END IF;

    BEGIN
      v_result := public.fn_cash_game_create(
        v_club, v_game.template_name, v_game.variant, v_game.sb, v_game.bb, v_game.handedness,
        -- What a form may choose. The rest of a ruleset is its template's, and is refused when sent.
        jsonb_strip_nulls(jsonb_build_object(
          'min_buyin_bb', v_game.ruleset_snapshot -> 'min_buyin_bb',
          'max_buyin_bb', v_game.ruleset_snapshot -> 'max_buyin_bb',
          'stay_clock_min', v_game.ruleset_snapshot -> 'stay_clock_min',
          'rejoin_window_min', v_game.ruleset_snapshot -> 'rejoin_window_min',
          'options', v_game.ruleset_snapshot -> 'options')),
        v_game.name, v_game.must_move);
    EXCEPTION WHEN raise_exception OR unique_violation OR check_violation THEN
      IF SQLERRM ~ '^(GAME_EXISTS|ONE_GAME_PER_BLIND_CATEGORY):' THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'same_game_open');
      END IF;
      RAISE;
    END;
    v_next := (v_result ->> 'game_id')::uuid;
    v_table := (v_result ->> 'table_id')::uuid;
    IF v_next IS NULL OR v_table IS NULL THEN
      RAISE EXCEPTION 'OPEN_AGAIN_UNCONFIRMED: the new game did not say what it is';
    END IF;
    v_kill := lower(COALESCE(v_game.ruleset_snapshot -> 'kill' ->> 'mode', 'off'));
    IF v_kill IN ('half', 'full') THEN
      PERFORM public.fn_set_cash_game_kill_settings(
        v_next, v_kill, (v_game.ruleset_snapshot -> 'kill' ->> 'threshold_bb')::integer);
    END IF;
  ELSE
    SELECT * INTO v_event FROM public.tournaments t WHERE t.id = v_id AND t.club_id = v_club;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_on_record');
    END IF;
    IF upper(COALESCE(v_event.status, '')) IN ('COMPLETED', 'COMPLETING') THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'already_played');
    END IF;
    IF upper(COALESCE(v_event.status, '')) NOT IN ('CANCELLED', 'CANCELED') THEN
      RETURN jsonb_build_object('ok', true, 'already_open', true, 'kind', p_kind, 'id', v_id,
        'name', v_event.name, 'start_time', v_event.start_time);
    END IF;

    SELECT r.payload INTO v_config FROM smarter_private.tournament_create_receipts r
     WHERE r.tournament_id = v_id AND r.club_id = v_club;
    IF v_config IS NULL AND v_event.schedule_id IS NOT NULL THEN
      SELECT s.config INTO v_config FROM public.tournament_schedules s
       WHERE s.id = v_event.schedule_id AND s.club_id = v_club;
    END IF;
    IF v_config IS NULL OR jsonb_typeof(v_config) <> 'object' THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'comes_back_by_itself');
    END IF;

    v_start := CASE
      WHEN lower(COALESCE(v_config ->> 'type', '')) IN ('sng', 'spin') THEN now()
      WHEN v_event.start_time > now() + interval '1 minute' THEN v_event.start_time
      ELSE date_trunc('minute', now()) + interval '5 minutes' END;
    v_config := v_config || jsonb_build_object('name', v_event.name, 'startTime', v_start);
    IF jsonb_typeof(v_config -> 'maxPlayers') = 'number' AND v_event.max_players IS NOT NULL THEN
      v_config := v_config || jsonb_build_object('maxPlayers', v_event.max_players);
    END IF;
    v_result := public.fn_create_tournament_request(v_club, v_config, gen_random_uuid(), v_uid);
    IF v_result -> 'success' IS DISTINCT FROM 'true'::jsonb THEN
      RETURN jsonb_strip_nulls(jsonb_build_object('ok', false,
        'reason', COALESCE(v_result ->> 'error', 'command_failed'), 'message', v_result ->> 'message'));
    END IF;
    v_next := (v_result ->> 'tournament_id')::uuid;
    IF v_next IS NULL THEN
      RAISE EXCEPTION 'OPEN_AGAIN_UNCONFIRMED: the new tournament did not say what it is';
    END IF;
  END IF;

  INSERT INTO smarter_private.games_opened_again (game_kind, closed_id, opened_id, opened_by)
  VALUES (p_kind, v_id, v_next, v_uid);
  RETURN jsonb_strip_nulls(jsonb_build_object('ok', true, 'already_open', false, 'kind', p_kind,
    'id', COALESCE(v_table, v_next), 'name', COALESCE(v_result ->> 'name', v_event.name), 'start_time', v_start));
END
$function$;
REVOKE ALL ON FUNCTION public.fn_open_game_again(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_open_game_again(text, uuid) TO authenticated;
COMMENT ON FUNCTION public.fn_open_game_again(text, uuid) IS
  'The owner opens a game he closed again, with the settings it had. One game however often it is asked.';

-- A game cannot be made here without somebody's live sign-in, so this proves the refusal and that the
-- body runs; tests/unit/anOwnerOpensAClosedGameAgain.pg.test.ts runs every path.
-- @probe-for: public.fn_open_game_again
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
  IF public.fn_open_game_again('table', gen_random_uuid()) ->> 'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'OPEN_AGAIN: a stranger was not refused';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
