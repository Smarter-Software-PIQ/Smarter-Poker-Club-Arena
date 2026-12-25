-- @live-proof: (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname IN ('fn_mystery_bounty_awards', 'fn_mystery_bounty_inventory', 'fn_mystery_bounty_leaderboard', 'fn_mystery_bounty_offer', 'fn_mystery_bounty_table_state') AND p.prosrc ~ 'fn_ca_can_read_tournament_roster') = 5 AND (SELECT prosrc ~ 'p_user_id IS DISTINCT FROM auth\.uid\(\)' FROM pg_proc WHERE oid = 'public.fn_nit_check(uuid,uuid,timestamptz)'::regprocedure)
--
-- 20261210071250_nit_check_and_mystery_bounty_readers_ask_who_is_calling.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- THE NIT CHECK AND THE MYSTERY BOUNTY READERS ASK WHO IS CALLING (2026-12-10).
-- Continuation of the 2026-12-08 security review (F5.11 family: a SECURITY
-- DEFINER reader that answers about whatever id the caller types). Every
-- definition below was read from production's catalog on 2026-12-10 and its
-- md5(pg_get_functiondef) is pinned: if any has changed since, nothing here
-- installs.
--
-- WHAT WAS WRONG:
--   fn_nit_check(table, user, since) is executable by every signed-in account
--   and runs as its owner, so any account could read any other player's career
--   VPIP, hand count and table VPIP by typing that player's id. No browser code
--   calls it (Club Arena, World Hub and Commander searched); its callers are
--   the engine (service role) and two server-only definer functions,
--   fn_nit_enforce and fn_nit_evictions (neither executable by a browser
--   role). atomic_table_buyin_before_maintenance_announcement_gate names it in
--   a comment only.
--   The five mystery bounty readers (fn_mystery_bounty_awards, _inventory,
--   _leaderboard, _offer and _table_state) are executable by every signed-in
--   account and answer for any tournament, award or table id, so the chests,
--   prizes and winners of a private club tournament were readable by an
--   account that may not read that tournament's roster.
--
-- WHAT THIS CHANGES:
--   fn_nit_check: a caller that is not the server (fn_caller_is_engine) may ask
--   about its own account only; anything else is refused with 42501. The
--   engine, fn_nit_enforce and fn_nit_evictions are unchanged in behaviour.
--   The five readers: each row they return is filtered by
--   fn_ca_can_read_tournament_roster(<the tournament>), the same rule the
--   roster, bounties, deal votes and final table events follow since
--   20261208170417 and 20261210053038. A caller who may not read the
--   tournament sees what a tournament with no mystery bounty shows: awards
--   {total 0, rows []}, inventory NULL (as for an unknown id), leaderboard
--   {rows []}, offer {ok:false, award_not_found}, table state {open []}.
--   A member of the club, a union member who may read its games, the owner,
--   anyone for a platform tournament and the engine see exactly what they saw.
--   Horses are players: no rule here reads is_horse.
--   Grants are unchanged and stated at the end: authenticated and service_role.
--
-- WHY NOT THE WINDOW: six function bodies, no table altered and no table lock.
-- Nothing here writes a row that outlives its probe. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pin$
DECLARE
  v_pin record;
BEGIN
  FOR v_pin IN
    SELECT * FROM (VALUES
      ('public.fn_nit_check(uuid,uuid,timestamp with time zone)', '4fe10908b8646f2e4a2e075ac7eb5864'),
      ('public.fn_mystery_bounty_awards(uuid,integer,integer)', '9897a11bdf8a3ab769da4a078a1e34b0'),
      ('public.fn_mystery_bounty_inventory(uuid)', 'dc116dde060a9aa53e21037426e500b0'),
      ('public.fn_mystery_bounty_leaderboard(uuid)', '18897264c7ea6f52f6c2b52cccebf958'),
      ('public.fn_mystery_bounty_offer(uuid)', '8ea70834d19818d69575a210388a199c'),
      ('public.fn_mystery_bounty_table_state(uuid)', '0f297f187b40746acb57897124f56ff7')
    ) AS t(signature, expected)
  LOOP
    IF md5(pg_get_functiondef(v_pin.signature::regprocedure)) IS DISTINCT FROM v_pin.expected THEN
      RAISE EXCEPTION 'ACCESS_RULES_PREIMAGE_CHANGED: % is no longer the definition this migration read', v_pin.signature
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF to_regprocedure('public.fn_ca_can_read_tournament_roster(uuid)') IS NULL THEN
    RAISE EXCEPTION 'fn_ca_can_read_tournament_roster(uuid) is missing: 20261208170417 installs it first' USING ERRCODE = '55000';
  END IF;
END
$pin$;

CREATE OR REPLACE FUNCTION public.fn_nit_check(p_table_id uuid, p_user_id uuid, p_since timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pol           record;
  v_career_min    integer;
  v_since         timestamptz;
  v_career_floor  integer;
  v_career_hands  integer;
  v_career_vpip   numeric;
  v_table_hands   integer;
  v_table_vpip    numeric;
BEGIN
  -- WHO IS ASKING (2026-12-10): the engine and the server-only callers
  -- (fn_nit_enforce, fn_nit_evictions) ask about any seat; a signed-in
  -- browser asks about its own seat only, never another player's VPIP.
  IF NOT public.fn_caller_is_engine() AND p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'fn_nit_check answers a signed-in player about their own seat only'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_pol FROM public.fn_nit_policy(p_table_id);
  IF v_pol.nit_on IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'reason', 'table_not_found');
  END IF;

  SELECT GREATEST(COALESCE(t.career_percent_min, 0), 0) INTO v_career_min
    FROM public.tables t WHERE t.id = p_table_id LIMIT 1;

  -- The toggle is the master switch. With NIT Game off the numbers do nothing,
  -- which is what a switch labelled "Penalty for tight play" means.
  IF NOT COALESCE(v_pol.nit_on, false) THEN
    RETURN jsonb_build_object('ok', true, 'reason', 'nit_game_off');
  END IF;

  -- CAREER
  IF v_career_min > 0 THEN
    v_career_floor := GREATEST(v_pol.window_hands * 10, 100);
    SELECT count(*)::int,
           CASE WHEN count(*) = 0 THEN NULL
                ELSE round(100.0 * avg(CASE WHEN f.vpip THEN 1 ELSE 0 END), 1) END
      INTO v_career_hands, v_career_vpip
      FROM public.ca_hand_facts f
     WHERE f.user_id = p_user_id;

    IF v_career_hands >= v_career_floor AND v_career_vpip < v_career_min THEN
      RETURN jsonb_build_object(
        'ok', false, 'reason', 'career_vpip',
        'vpip', v_career_vpip, 'required', v_career_min, 'hands', v_career_hands);
    END IF;
  END IF;

  -- MAINTAIN
  -- THE SITTING IN THE GAME, NOT THE CHAIR (2026-09-09): on a cluster table
  -- the sample is every fact row on any table of the game since the roster
  -- row's joined_at, so a must-move does not restart the window and neither
  -- does a reconnect or an engine restart. A genuine leave closes the roster
  -- row and does start a fresh count. fn_nit_sitting_since is the one window
  -- definition the readers share (2026-10-24), and it never reaches back
  -- before the instant the floor was turned on.
  IF v_pol.floor_pct > 0 THEN
    v_since := p_since;
    IF v_pol.game_id IS NOT NULL THEN
      v_since := public.fn_nit_sitting_since(v_pol.game_id, p_user_id, p_since);
    END IF;

    SELECT s.hands, s.vpip INTO v_table_hands, v_table_vpip
      FROM public.fn_nit_sample(p_table_id, v_pol.game_id, p_user_id, v_since,
                                v_pol.rolling, v_pol.window_hands) s;

    IF v_table_hands >= v_pol.window_hands AND v_table_vpip < v_pol.floor_pct THEN
      RETURN jsonb_build_object(
        'ok', false, 'reason', 'maintain_vpip',
        'vpip', v_table_vpip, 'required', v_pol.floor_pct, 'hands', v_table_hands,
        'rolling', v_pol.rolling, 'window', v_pol.window_hands,
        'grace_hands', v_pol.grace_hands);
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true, 'reason', 'within_limits');
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_mystery_bounty_awards(p_tournament_id uuid, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM public.tournament_bounty_awards
               WHERE tournament_id = p_tournament_id AND status IN ('revealed','paid','completed')
                 AND public.fn_ca_can_read_tournament_roster(p_tournament_id)),
    'rows', COALESCE((
      SELECT jsonb_agg(row_to_json(r) ORDER BY r.revealed_at DESC NULLS LAST, r.award_id DESC)
        FROM (
          SELECT a.id AS award_id, a.amount_cents, a.tier,
                 a.tier = 'jackpot' AS is_jackpot,
                 a.revealed_at, a.hand_id, a.table_id,
                 jsonb_build_object('user_id', a.eliminated_user_id,
                   'username', COALESCE(tp.username, 'Player')) AS eliminated,
                 COALESCE((
                   SELECT jsonb_agg(jsonb_build_object(
                            'user_id', rc.user_id,
                            'username', COALESCE(tp2.username, 'Player'),
                            'amount_cents', rc.amount_cents)
                          ORDER BY rc.amount_cents DESC)
                     FROM public.tournament_bounty_award_recipients rc
                     LEFT JOIN public.tournament_players_public tp2
                       ON tp2.tournament_id = a.tournament_id AND tp2.user_id = rc.user_id
                    WHERE rc.award_id = a.id), '[]'::jsonb) AS recipients
            FROM public.tournament_bounty_awards a
            LEFT JOIN public.tournament_players_public tp
              ON tp.tournament_id = a.tournament_id AND tp.user_id = a.eliminated_user_id
           WHERE a.tournament_id = p_tournament_id
             AND public.fn_ca_can_read_tournament_roster(p_tournament_id)
             AND a.status IN ('revealed','paid','completed')
           ORDER BY a.revealed_at DESC NULLS LAST, a.id DESC
           LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 50), 200))
          OFFSET GREATEST(0, COALESCE(p_offset, 0))
        ) r
    ), '[]'::jsonb));
$function$;

CREATE OR REPLACE FUNCTION public.fn_mystery_bounty_inventory(p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'pool_cents', CASE WHEN COALESCE(t.mystery_bounty_pool_cents, 0) = 0 AND s.pool_cents IS NOT NULL
                       THEN s.pool_cents
                       ELSE COALESCE(t.mystery_bounty_pool_cents, 0) END,
    'stage', t.mystery_bounty_stage,
    'profile', t.mystery_bounty_profile,
    'activation', t.mystery_bounty_activation,
    'activation_value', t.mystery_bounty_activation_value,
    'activated_players', t.mystery_bounty_activated_players,
    'activated_at', t.mystery_bounty_activated_at,
    'regular_pool_percent', t.mystery_bounty_regular_pool_percent,
    'sealed_at', s.sealed_at,
    'tiers', COALESCE((
      SELECT jsonb_agg(row_to_json(x) ORDER BY x.amount_cents DESC)
        FROM (
          SELECT c.tier,
                 c.amount_cents,
                 count(*)::int AS original,
                 count(*) FILTER (WHERE c.status IN ('reserved','revealed','paid'))::int AS awarded,
                 count(*) FILTER (WHERE c.status = 'available')::int AS remaining
            FROM public.tournament_bounty_chests c
           WHERE c.tournament_id = p_tournament_id
           GROUP BY c.tier, c.amount_cents
        ) x
    ), (
      SELECT jsonb_agg(row_to_json(y) ORDER BY y.amount_cents DESC)
        FROM (
          SELECT e->>'tier' AS tier,
                 (e->>'amount_cents')::bigint AS amount_cents,
                 count(*)::int AS original,
                 0 AS awarded,
                 count(*)::int AS remaining
            FROM jsonb_array_elements(s.chests) e
           GROUP BY 1, 2
        ) y
    ), '[]'::jsonb))
  FROM public.tournaments t
  LEFT JOIN public.tournament_mystery_sealed_ladders s
    ON s.tournament_id = t.id AND t.mystery_bounty_stage = 'pending'
 WHERE t.id = p_tournament_id
   AND public.fn_ca_can_read_tournament_roster(t.id);
$function$;

CREATE OR REPLACE FUNCTION public.fn_mystery_bounty_leaderboard(p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('rows', COALESCE((
    SELECT jsonb_agg(row_to_json(x) ORDER BY x.earnings_cents DESC, x.username)
      FROM (
        SELECT rc.user_id,
               COALESCE(tp.username, 'Player') AS username,
               count(*)::int AS bounties_won,
               sum(rc.amount_cents)::bigint AS earnings_cents
          FROM public.tournament_bounty_award_recipients rc
          JOIN public.tournament_bounty_awards a ON a.id = rc.award_id
          LEFT JOIN public.tournament_players_public tp
            ON tp.tournament_id = a.tournament_id AND tp.user_id = rc.user_id
         WHERE a.tournament_id = p_tournament_id
           AND public.fn_ca_can_read_tournament_roster(p_tournament_id)
           AND a.status IN ('revealed','paid','completed')
         GROUP BY rc.user_id, tp.username
      ) x
  ), '[]'::jsonb));
$function$;

CREATE OR REPLACE FUNCTION public.fn_mystery_bounty_offer(p_award_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  a record;
  v_offer public.tournament_bounty_award_offers%ROWTYPE;
  v_slots integer := 1;
  v_pick integer;
  v_revealed boolean;
  v_choices jsonb := '[]'::jsonb;
  v_companion integer := 0;
  s integer;
BEGIN
  SELECT aw.id, aw.amount_cents, aw.tier, aw.status
    INTO a FROM public.tournament_bounty_awards aw WHERE aw.id = p_award_id
     AND public.fn_ca_can_read_tournament_roster(aw.tournament_id);
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'award_not_found');
  END IF;
  v_revealed := a.status IN ('revealed', 'paid', 'completed');

  SELECT * INTO v_offer FROM public.tournament_bounty_award_offers o
   WHERE o.award_id = p_award_id;
  IF FOUND THEN
    v_slots := 1 + jsonb_array_length(v_offer.companions);
    v_pick := v_offer.picked_slot;
    -- Nobody picked before the reveal: the chest opened itself. The slot it
    -- stands in comes from the award's own random id, so every viewer sees the
    -- same order and reading the offer writes nothing. The prize is the
    -- award's chest whichever slot it stands in.
    IF v_revealed AND v_pick IS NULL THEN
      v_pick := 1 + (get_byte(uuid_send(p_award_id), 15) % v_slots);
    END IF;
  ELSE
    v_pick := 1;
  END IF;

  IF v_revealed THEN
    FOR s IN 1..v_slots LOOP
      IF s = v_pick THEN
        v_choices := v_choices || jsonb_build_object('slot', s, 'picked', true,
          'amount_cents', a.amount_cents, 'tier', a.tier);
      ELSE
        v_choices := v_choices || jsonb_build_object('slot', s, 'picked', false,
          'amount_cents', (v_offer.companions -> v_companion ->> 'amount_cents')::bigint,
          'tier', v_offer.companions -> v_companion ->> 'tier');
        v_companion := v_companion + 1;
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('ok', true, 'slots', v_slots, 'picked_slot', v_pick,
                            'chosen', COALESCE(v_offer.picked_slot IS NOT NULL, false),
                            'revealed', v_revealed, 'choices', v_choices);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_mystery_bounty_table_state(p_table_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'table_id', p_table_id,
    'open', COALESCE((
      SELECT jsonb_agg(row_to_json(r) ORDER BY r.reserved_at)
        FROM (
          SELECT a.id            AS award_id,
                 a.status,
                 a.tournament_id,
                 a.reserved_at,
                 a.reveal_deadline_at,
                 CASE WHEN a.status = 'reserved' THEN NULL ELSE a.amount_cents END AS amount_cents,
                 CASE WHEN a.status = 'reserved' THEN NULL ELSE a.tier END          AS tier,
                 CASE WHEN a.status = 'reserved' THEN NULL ELSE a.tier = 'jackpot' END AS is_jackpot,
                 jsonb_build_object(
                   'user_id', a.eliminated_user_id,
                   'username', COALESCE(tp.username, 'Player')) AS eliminated,
                 (SELECT rc.user_id
                    FROM public.tournament_bounty_award_recipients rc
                   WHERE rc.award_id = a.id AND rc.is_designated_revealer
                   LIMIT 1) AS designated_revealer,
                 (SELECT COALESCE(tp2.username, 'Player')
                    FROM public.tournament_bounty_award_recipients rc
                    LEFT JOIN public.tournament_players_public tp2
                      ON tp2.tournament_id = a.tournament_id AND tp2.user_id = rc.user_id
                   WHERE rc.award_id = a.id AND rc.is_designated_revealer
                   LIMIT 1) AS designated_revealer_name,
                 COALESCE((
                   SELECT jsonb_agg(jsonb_build_object(
                            'user_id', rc.user_id,
                            'username', COALESCE(tp3.username, 'Player'),
                            'amount_cents',
                              CASE WHEN a.status = 'reserved' THEN NULL ELSE rc.amount_cents END)
                          ORDER BY rc.amount_cents DESC, rc.user_id)
                     FROM public.tournament_bounty_award_recipients rc
                     LEFT JOIN public.tournament_players_public tp3
                       ON tp3.tournament_id = a.tournament_id AND tp3.user_id = rc.user_id
                    WHERE rc.award_id = a.id), '[]'::jsonb) AS recipients
            FROM public.tournament_bounty_awards a
            LEFT JOIN public.tournament_players_public tp
              ON tp.tournament_id = a.tournament_id AND tp.user_id = a.eliminated_user_id
           WHERE a.table_id = p_table_id
             AND public.fn_ca_can_read_tournament_roster(a.tournament_id)
             AND a.status IN ('reserved', 'revealed')
           ORDER BY a.reserved_at
           LIMIT 20
        ) r
    ), '[]'::jsonb));
$function$;

-- The grants production holds, stated (CREATE OR REPLACE keeps them; this
-- names them so no reader of this file has to assume): signed-in callers and
-- the server, never the public key.
REVOKE ALL ON FUNCTION public.fn_nit_check(uuid, uuid, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_mystery_bounty_awards(uuid, integer, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_mystery_bounty_inventory(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_mystery_bounty_leaderboard(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_mystery_bounty_offer(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_mystery_bounty_table_state(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_nit_check(uuid, uuid, timestamptz) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_mystery_bounty_awards(uuid, integer, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_mystery_bounty_inventory(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_mystery_bounty_leaderboard(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_mystery_bounty_offer(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_mystery_bounty_table_state(uuid) TO authenticated, service_role;

-- Probes (scripts/ci/templates/function-probe.sql): each body runs once before
-- COMMIT inside a subtransaction that is always undone, with arguments that
-- reach the changed code; anything but the expected answer rolls the whole
-- migration back.

-- @probe-for: public.fn_nit_check
DO $probe$
DECLARE v jsonb;
BEGIN
  -- The installer is the server (fn_caller_is_engine), so the check passes and
  -- the body runs to its table lookup.
  v := public.fn_nit_check(gen_random_uuid(), gen_random_uuid());
  IF v->>'reason' IS DISTINCT FROM 'table_not_found' THEN
    RAISE EXCEPTION 'fn_nit_check probe answered %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_mystery_bounty_offer
DO $probe$
DECLARE v jsonb;
BEGIN
  v := public.fn_mystery_bounty_offer(gen_random_uuid());
  IF v->>'reason' IS DISTINCT FROM 'award_not_found' THEN
    RAISE EXCEPTION 'fn_mystery_bounty_offer probe answered %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
