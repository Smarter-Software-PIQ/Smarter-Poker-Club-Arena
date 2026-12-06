-- 20261206004054_player_hud_club_and_tournament_switches.sql
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-06 00:40:54 UTC.
--
-- THE SMARTER HUD: WHOLE-CLUB AND PER-TOURNAMENT SWITCHES (2026-12-05, lane HUD-OPS).
--
-- WHAT WAS MISSING:
-- Migration 20261203195942_player_hud_format_and_versus_profiles.sql added
-- public.player_hud_table_switches, fn_player_hud_set_table_switch(uuid, boolean),
-- fn_player_hud_get_table_switch(uuid) and fn_player_hud_table_switch_read(uuid),
-- accepting only cash_games.id and tables.id. A club owner/admin had no single
-- switch to turn the Smarter HUD off across the entire club, and tournament
-- operators had to wait until individual tables existed rather than setting the
-- switch once on tournaments.id for an MTT, SNG, Spin or Satellite.
--
-- WHAT THIS CHANGES:
-- Replaces the three existing functions in place (identical signatures, return
-- shapes and grants; zero DDL on tables, zero foreign keys, zero new columns):
--   1. fn_player_hud_set_table_switch(p_key uuid, p_hud_off boolean) and
--      fn_player_hud_get_table_switch(p_key uuid) now resolve p_key across:
--        (a) public.clubs.id       -> v_club := c.id,  v_key := p_key (whole club)
--        (b) public.tournaments.id -> v_club := tr.club_id, v_key := p_key (whole tournament)
--        (c) public.cash_games.id  -> v_club := g.club_id, v_key := p_key (cash cluster)
--        (d) public.tables.id      -> v_club := t.club_id, v_key := coalesce(t.cluster_id, t.tournament_id, p_key)
--      Authorization remains fn_can_create_games(v_club, auth.uid()).
--   2. fn_player_hud_table_switch_read(p_key uuid) resolves p_key by primary key
--      (cash_games, else tournaments, else tables, else clubs) and evaluates
--      player_hud_table_switches across ARRAY[p_key, v_cluster, v_tourn, v_club]:
--        - true  when bool_or(s.hud_off) is true (a whole-club or whole-tournament
--                OFF overrides every table and game inside it, including on the
--                currently serving engine before any engine cutover);
--        - false when any governing row exists and none is off;
--        - NULL  when no governing row exists.
--
-- @live-proof: (to_regprocedure('public.fn_player_hud_set_table_switch(uuid,boolean)') IS NOT NULL AND to_regprocedure('public.fn_player_hud_get_table_switch(uuid)') IS NOT NULL AND to_regprocedure('public.fn_player_hud_table_switch_read(uuid)') IS NOT NULL AND strpos(pg_get_functiondef('public.fn_player_hud_set_table_switch(uuid,boolean)'::regprocedure), 'public.tournaments') > 0 AND strpos(pg_get_functiondef('public.fn_player_hud_set_table_switch(uuid,boolean)'::regprocedure), 'public.clubs') > 0 AND strpos(pg_get_functiondef('public.fn_player_hud_table_switch_read(uuid)'::regprocedure), 'bool_or(s.hud_off)') > 0 AND has_function_privilege('authenticated', 'public.fn_player_hud_set_table_switch(uuid,boolean)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_player_hud_get_table_switch(uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_player_hud_table_switch_read(uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_player_hud_set_table_switch(uuid,boolean)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_player_hud_table_switch_read(uuid)', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_player_hud_set_table_switch(p_key uuid, p_hud_off boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_club uuid;
  v_cluster uuid;
  v_tourn uuid;
  v_key uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in'); END IF;
  IF p_key IS NULL OR p_hud_off IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;

  SELECT c.id INTO v_club FROM public.clubs c WHERE c.id = p_key;
  IF FOUND THEN
    v_key := p_key;
  ELSE
    SELECT tr.club_id INTO v_club FROM public.tournaments tr WHERE tr.id = p_key;
    IF FOUND THEN
      v_key := p_key;
    ELSE
      SELECT g.club_id INTO v_club FROM public.cash_games g WHERE g.id = p_key;
      IF FOUND THEN
        v_key := p_key;
      ELSE
        SELECT t.club_id, t.cluster_id, t.tournament_id
          INTO v_club, v_cluster, v_tourn
          FROM public.tables t
         WHERE t.id = p_key;
        IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'game_not_found'); END IF;
        v_key := coalesce(v_cluster, v_tourn, p_key);
      END IF;
    END IF;
  END IF;

  IF v_club IS NULL OR NOT coalesce(public.fn_can_create_games(v_club, v_uid), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  INSERT INTO public.player_hud_table_switches AS s (game_key, hud_off, set_by, set_at)
  VALUES (v_key, p_hud_off, v_uid, now())
  ON CONFLICT (game_key) DO UPDATE
    SET hud_off = EXCLUDED.hud_off,
        set_by = EXCLUDED.set_by,
        set_at = now();

  RETURN jsonb_build_object('ok', true, 'key', v_key, 'hud_off', p_hud_off);
END $f$;

CREATE OR REPLACE FUNCTION public.fn_player_hud_get_table_switch(p_key uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_club uuid;
  v_cluster uuid;
  v_tourn uuid;
  v_key uuid;
  v_off boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in'); END IF;
  IF p_key IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request'); END IF;

  SELECT c.id INTO v_club FROM public.clubs c WHERE c.id = p_key;
  IF FOUND THEN
    v_key := p_key;
  ELSE
    SELECT tr.club_id INTO v_club FROM public.tournaments tr WHERE tr.id = p_key;
    IF FOUND THEN
      v_key := p_key;
    ELSE
      SELECT g.club_id INTO v_club FROM public.cash_games g WHERE g.id = p_key;
      IF FOUND THEN
        v_key := p_key;
      ELSE
        SELECT t.club_id, t.cluster_id, t.tournament_id
          INTO v_club, v_cluster, v_tourn
          FROM public.tables t
         WHERE t.id = p_key;
        IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'game_not_found'); END IF;
        v_key := coalesce(v_cluster, v_tourn, p_key);
      END IF;
    END IF;
  END IF;

  IF v_club IS NULL OR NOT coalesce(public.fn_can_create_games(v_club, v_uid), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  SELECT s.hud_off INTO v_off FROM public.player_hud_table_switches s WHERE s.game_key = v_key;
  RETURN jsonb_build_object('ok', true, 'key', v_key, 'hud_off', coalesce(v_off, false));
END $f$;

CREATE OR REPLACE FUNCTION public.fn_player_hud_table_switch_read(p_key uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_club uuid;
  v_cluster uuid;
  v_tourn uuid;
  v_any_off boolean;
  v_any_on boolean;
BEGIN
  IF p_key IS NULL THEN RETURN NULL; END IF;

  SELECT g.club_id INTO v_club FROM public.cash_games g WHERE g.id = p_key;
  IF NOT FOUND THEN
    SELECT tr.club_id INTO v_club FROM public.tournaments tr WHERE tr.id = p_key;
    IF NOT FOUND THEN
      SELECT t.club_id, t.cluster_id, t.tournament_id
        INTO v_club, v_cluster, v_tourn
        FROM public.tables t
       WHERE t.id = p_key;
      IF NOT FOUND THEN
        SELECT c.id INTO v_club FROM public.clubs c WHERE c.id = p_key;
      END IF;
    END IF;
  END IF;

  SELECT bool_or(s.hud_off), bool_or(NOT s.hud_off)
    INTO v_any_off, v_any_on
    FROM public.player_hud_table_switches s
   WHERE s.game_key = ANY (array_remove(ARRAY[p_key, v_cluster, v_tourn, v_club], NULL));

  IF v_any_off IS TRUE THEN
    RETURN true;
  ELSIF v_any_on IS TRUE THEN
    RETURN false;
  ELSE
    RETURN NULL;
  END IF;
END $f$;

REVOKE ALL ON FUNCTION public.fn_player_hud_set_table_switch(uuid, boolean),
  public.fn_player_hud_get_table_switch(uuid),
  public.fn_player_hud_table_switch_read(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_player_hud_set_table_switch(uuid, boolean),
  public.fn_player_hud_get_table_switch(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_player_hud_table_switch_read(uuid) TO service_role;

-- @probe-for: public.fn_player_hud_set_table_switch
DO $probe$
DECLARE
  v_club uuid;
  v_owner uuid;
  v_game uuid;
  v_tourn uuid;
  v_r jsonb;
BEGIN
  IF public.fn_player_hud_set_table_switch(gen_random_uuid(), true)->>'reason' IS DISTINCT FROM 'not_signed_in' THEN
    RAISE EXCEPTION 'player hud switch probe: set accepted unauthenticated caller';
  END IF;

  SELECT c.id, c.owner_id INTO v_club, v_owner
    FROM (SELECT x.id, x.owner_id FROM public.clubs x ORDER BY x.id LIMIT 20) c
   WHERE c.owner_id IS NOT NULL
   ORDER BY c.id
   LIMIT 1;

  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

    IF public.fn_player_hud_set_table_switch(gen_random_uuid(), true)->>'reason' IS DISTINCT FROM 'game_not_found' THEN
      RAISE EXCEPTION 'player hud switch probe: unknown key was not refused';
    END IF;

    v_r := public.fn_player_hud_set_table_switch(v_club, true);
    IF (v_r->>'ok')::boolean THEN
      IF (v_r->>'key')::uuid IS DISTINCT FROM v_club
         OR public.fn_player_hud_table_switch_read(v_club) IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'player hud switch probe: whole-club switch did not turn off';
      END IF;

      -- Check override: even if a game or tournament in this club is explicitly false, club-wide true wins
      SELECT g.id INTO v_game
        FROM (SELECT x.id, x.club_id FROM public.cash_games x WHERE x.club_id = v_club LIMIT 5) g
       LIMIT 1;
      IF v_game IS NOT NULL THEN
        PERFORM public.fn_player_hud_set_table_switch(v_game, false);
        IF public.fn_player_hud_table_switch_read(v_game) IS DISTINCT FROM true THEN
          RAISE EXCEPTION 'player hud switch probe: club-wide off did not override cash game';
        END IF;
      END IF;

      SELECT tr.id INTO v_tourn
        FROM (SELECT x.id, x.club_id FROM public.tournaments x WHERE x.club_id = v_club LIMIT 5) tr
       LIMIT 1;
      IF v_tourn IS NOT NULL THEN
        PERFORM public.fn_player_hud_set_table_switch(v_tourn, false);
        IF public.fn_player_hud_table_switch_read(v_tourn) IS DISTINCT FROM true THEN
          RAISE EXCEPTION 'player hud switch probe: club-wide off did not override tournament';
        END IF;
        PERFORM public.fn_player_hud_set_table_switch(v_club, false);
        PERFORM public.fn_player_hud_set_table_switch(v_tourn, true);
        IF public.fn_player_hud_table_switch_read(v_tourn) IS DISTINCT FROM true THEN
          RAISE EXCEPTION 'player hud switch probe: tournament-wide off did not take effect';
        END IF;
      END IF;
    ELSIF v_r->>'reason' IS DISTINCT FROM 'not_authorized' THEN
      RAISE EXCEPTION 'player hud switch probe: unexpected set answer %', v_r;
    END IF;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_get_table_switch
DO $probe$
DECLARE
  v_club uuid;
  v_owner uuid;
  v_r jsonb;
BEGIN
  IF public.fn_player_hud_get_table_switch(gen_random_uuid())->>'reason' IS DISTINCT FROM 'not_signed_in' THEN
    RAISE EXCEPTION 'player hud switch probe: get accepted unauthenticated caller';
  END IF;

  SELECT c.id, c.owner_id INTO v_club, v_owner
    FROM (SELECT x.id, x.owner_id FROM public.clubs x ORDER BY x.id LIMIT 20) c
   WHERE c.owner_id IS NOT NULL
   ORDER BY c.id
   LIMIT 1;

  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

    IF public.fn_player_hud_get_table_switch(gen_random_uuid())->>'reason' IS DISTINCT FROM 'game_not_found' THEN
      RAISE EXCEPTION 'player hud switch probe: get accepted unknown key';
    END IF;

    v_r := public.fn_player_hud_get_table_switch(v_club);
    IF (v_r->>'ok')::boolean AND (v_r->>'key')::uuid IS DISTINCT FROM v_club THEN
      RAISE EXCEPTION 'player hud switch probe: get returned wrong club key %', v_r;
    END IF;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_table_switch_read
DO $probe$
DECLARE
  v_k uuid := gen_random_uuid();
BEGIN
  IF public.fn_player_hud_table_switch_read(NULL) IS NOT NULL
     OR public.fn_player_hud_table_switch_read(v_k) IS NOT NULL THEN
    RAISE EXCEPTION 'player hud switch probe: missing switch did not read NULL';
  END IF;

  INSERT INTO public.player_hud_table_switches (game_key, hud_off, set_at)
  VALUES (v_k, true, now());
  IF public.fn_player_hud_table_switch_read(v_k) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'player hud switch probe: stored off switch did not read true';
  END IF;

  UPDATE public.player_hud_table_switches SET hud_off = false WHERE game_key = v_k;
  IF public.fn_player_hud_table_switch_read(v_k) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'player hud switch probe: stored allowed switch did not read false';
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
