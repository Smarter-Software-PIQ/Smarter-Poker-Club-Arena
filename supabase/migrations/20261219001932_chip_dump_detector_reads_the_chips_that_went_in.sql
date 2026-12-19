-- 20261219001932_chip_dump_detector_reads_the_chips_that_went_in.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE CHIP-DUMP DETECTOR READS THE CHIPS THAT WENT IN (2026-12-18).
--
-- WHAT WAS TRUE. public.detect_chip_dump_v1 (20261216225331) counted a hand
-- for a pair only when hand_history.players[].chips_invested > 0. The engine
-- has never written that key: a players[] entry is cards, seat, stack, userId
-- and username. So every pair's transfer was 0, the HAVING never passed, and
-- the detector could not return a row for any play at all. With no row there
-- was no hands_scanned either, so a green run reported "hands_scanned: 0".
-- It also re-read up to 50,000 hands from the last 24 hours every 30 minutes
-- and was cancelled at its own 30 s timeout on most runs.
--
-- WHERE THE CHIPS ARE. hand_history.actions, whose amount is two units
-- (HandController.performAction, and postBlinds / returnUncalledBet):
--   bet, raise, all_in        the player's TOTAL for that street (raise-TO)
--   call, blinds, straddle    chips added by that action
--   dead = true, antes        in the pot, never part of the street's level
--   return                    the uncalled part, handed back
-- Measured on production 2026-12-18: this reading equals pot_size on all 11,911
-- cash hands of 25 hours, on 3,029 of 3,029 sampled cash and tournament hands
-- and on 81 of 81 bomb pots, and equals ca_hand_facts.invested on 711 of 711
-- rows. Summing amount as it stands misses 867 of the 3,029. Reading those 25
-- hours took 2.6 s once; a half-hour run reads a few hundred hands. One run reads
-- at most 10,000 and the next takes the rest, so the limit comes DOWN to 10 s.
--
-- WHAT THIS CHANGES (one transaction):
--   1. smarter_private.hand_chips_invested(actions): the reading above.
--   2. Two small hourly rollups (chips each loser put in against the sole
--      winner, by pair; hands dealt and won, by player) and a one-row mark.
--   3. public.detect_chip_dump_v2(since, until, max_hands) reads only the
--      cash hands stored since the mark, adds them to the rollups, moves the
--      mark, and answers for the window from the rollups. The whole run is one
--      transaction. It always says how many hands it scanned. It REFUSES, and
--      the mark does not move, when it scanned hands and found no invested
--      chips, or when fewer than half of them add up to their own pot.
--   4. detect_chip_dump_v1 keeps its signature for the workers build that
--      still calls it and answers from v2: net transfer is now both
--      directions netted, hands_together counts both directions, and a window
--      with no pair returns one row carrying only hands_scanned.
--
-- CASH ONLY. A tournament stack is not chips anybody can cash, so a net
-- "5,000 chips" there is one blind. Tournament pairs stay with collusion-scan.
--
-- HORSES. No pair is left out because of who is in it (CLAUDE.md 10.5); each
-- pair carries giver_is_horse and receiver_is_horse as data for the caller.
--
-- REVIEW ONLY. Nothing here writes a flag, a wallet, a seat or a restriction.
-- anti_cheat_flags has no 'chip_dump' type and this does not add one: an open
-- row of that type ends a Bankroll Challenge entry and refuses promo chips
-- (smarter_private.bankroll_challenge_has_chip_dumping) before anybody has
-- reviewed it. The caller files 'collusion', as the operator review queue does.
--
-- No lock on a hot table: hand_history is only read.
--
-- @replaces-md5: public.detect_chip_dump_v1(timestamp with time zone,timestamp with time zone,integer)=244472276ce1211cb1f4e8b47d980fcc
-- @live-proof: (SELECT count(*) FROM smarter_private.chip_dump_scan_state) = 1 AND (SELECT sum(i.invested) FROM smarter_private.hand_chips_invested('[{"userId":"00000000-0000-0000-0000-00000000000a","stage":"preflop","action":"sb","amount":1,"dead":false},{"userId":"00000000-0000-0000-0000-00000000000b","stage":"preflop","action":"bb","amount":2,"dead":false},{"userId":"00000000-0000-0000-0000-00000000000a","stage":"preflop","action":"raise","amount":6},{"userId":"00000000-0000-0000-0000-00000000000b","stage":"preflop","action":"call","amount":4}]'::jsonb) i) = 12 AND position('detect_chip_dump_v2' in pg_get_functiondef('public.detect_chip_dump_v1(timestamptz,timestamptz,integer)'::regprocedure)) > 0 AND has_function_privilege('service_role','public.detect_chip_dump_v2(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.detect_chip_dump_v2(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.detect_chip_dump_v2(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.detect_chip_dump_v1(timestamptz,timestamptz,integer)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- One row: every cash hand stored before (scanned_through, scanned_id) is in
-- the rollups, back to covered_from.
CREATE TABLE smarter_private.chip_dump_scan_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  covered_from timestamptz NOT NULL,
  scanned_through timestamptz NOT NULL,
  scanned_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  last_run_at timestamptz,
  last_hands_scanned integer
);
INSERT INTO smarter_private.chip_dump_scan_state (covered_from, scanned_through)
VALUES (date_trunc('hour', now() - interval '24 hours'), date_trunc('hour', now() - interval '24 hours'));

CREATE TABLE smarter_private.chip_dump_pair_hours (
  hour timestamptz NOT NULL,
  giver uuid NOT NULL,
  receiver uuid NOT NULL,
  hands integer NOT NULL,
  chips numeric NOT NULL,
  big_blinds numeric NOT NULL,
  PRIMARY KEY (hour, giver, receiver)
);

CREATE TABLE smarter_private.chip_dump_player_hours (
  hour timestamptz NOT NULL,
  player uuid NOT NULL,
  hands integer NOT NULL,
  wins integer NOT NULL,
  PRIMARY KEY (hour, player)
);

ALTER TABLE smarter_private.chip_dump_scan_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.chip_dump_pair_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.chip_dump_player_hours ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.chip_dump_scan_state, smarter_private.chip_dump_pair_hours,
  smarter_private.chip_dump_player_hours FROM PUBLIC, anon, authenticated;

-- What each player put in and did not get back, from one hand's action log.
CREATE FUNCTION smarter_private.hand_chips_invested(p_actions jsonb)
RETURNS TABLE(user_id uuid, invested numeric)
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $fn$
  WITH acts AS (
    -- Rows with no chips (fold, check, the engine's own run-it-twice notes
    -- under userId 'system') carry 0 or no amount and are left out here.
    SELECT NULLIF(e.a->>'userId', '')::uuid AS uid,
           e.a->>'stage' AS stage,
           lower(e.a->>'action') AS verb,
           (e.a->>'amount')::numeric AS amount,
           COALESCE(e.a->'dead' = 'true'::jsonb, false) AS dead,
           e.ord
      FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(p_actions) = 'array' THEN p_actions ELSE '[]'::jsonb END
           ) WITH ORDINALITY AS e(a, ord)
     WHERE jsonb_typeof(e.a->'amount') = 'number'
       AND e.a->'amount' <> '0'::jsonb
  ),
  leveled AS (
    -- A street total replaces everything live before it on that street, so only
    -- the last one counts, plus the calls made after it.
    SELECT a.*,
           max(a.ord) FILTER (WHERE a.verb IN ('bet', 'raise', 'all_in'))
             OVER (PARTITION BY a.uid, a.stage) AS level_ord
      FROM acts a
     WHERE a.uid IS NOT NULL
  )
  SELECT l.uid,
         sum(CASE
               WHEN l.verb = 'return' THEN -l.amount
               WHEN l.dead THEN l.amount
               WHEN l.ord < l.level_ord THEN 0
               ELSE l.amount
             END)
    FROM leveled l
   GROUP BY l.uid
$fn$;
REVOKE ALL ON FUNCTION smarter_private.hand_chips_invested(jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.detect_chip_dump_v2(
  p_since timestamptz,
  p_until timestamptz DEFAULT now(),
  p_max_hands integer DEFAULT 10000
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET statement_timeout TO '10s'
SET work_mem TO '64MB'
AS $fn$
DECLARE
  -- A hand row commits within seconds of its created_at (6.5 s at most,
  -- measured), so two minutes back nothing can still appear behind the mark.
  v_settled    timestamptz := now() - interval '2 minutes';
  v_cap        integer := LEAST(GREATEST(COALESCE(p_max_hands, 10000), 1), 10000);
  v_state      smarter_private.chip_dump_scan_state%ROWTYPE;
  v_scanned    integer;
  v_reconciled integer;
  v_chips      numeric;
  v_last_at    timestamptz;
  v_last_id    uuid;
  v_start      timestamptz;
  v_end        timestamptz;
  v_compared   integer;
  v_pairs      jsonb;
BEGIN
  IF p_since IS NULL OR p_until IS NULL OR p_until <= p_since THEN
    RAISE EXCEPTION 'a chip-dump window needs since before until' USING ERRCODE = '22023';
  END IF;

  -- One run at a time: an overlapping call waits here, then reads what is new.
  SELECT s.* INTO STRICT v_state FROM smarter_private.chip_dump_scan_state s WHERE s.id FOR UPDATE;

  WITH fresh AS MATERIALIZED (
    SELECT h.id, h.created_at, h.pot_size, h.big_blind, h.players, h.winners, h.actions
      FROM public.hand_history h
     WHERE h.created_at >= v_state.scanned_through
       AND h.created_at < v_settled
       AND (h.created_at, h.id) > (v_state.scanned_through, v_state.scanned_id)
       AND h.tournament_id IS NULL
       AND h.ended_at IS NOT NULL
     ORDER BY h.created_at, h.id
     LIMIT v_cap
  ),
  spent AS MATERIALIZED (
    SELECT f.id, i.user_id, i.invested
      FROM fresh f
      CROSS JOIN LATERAL smarter_private.hand_chips_invested(f.actions) i
  ),
  -- Only a hand whose chips add up to its own pot is counted for anybody.
  reconciled AS MATERIALIZED (
    SELECT f.id, date_trunc('hour', f.created_at) AS hour, f.big_blind, f.players, w.winner_ids
      FROM fresh f
      JOIN (SELECT s.id, sum(s.invested) AS total FROM spent s GROUP BY s.id) t ON t.id = f.id
      CROSS JOIN LATERAL (
        SELECT array_agg(DISTINCT (x->>'userId')::uuid) FILTER (WHERE x->>'userId' IS NOT NULL) AS winner_ids
          FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(f.winners) = 'array' THEN f.winners ELSE '[]'::jsonb END) x
      ) w
     WHERE abs(t.total - f.pot_size) <= 0.01
  ),
  pair_write AS (
    INSERT INTO smarter_private.chip_dump_pair_hours AS p (hour, giver, receiver, hands, chips, big_blinds)
    SELECT r.hour, s.user_id, r.winner_ids[1], count(*)::integer, sum(s.invested),
           COALESCE(sum(s.invested / NULLIF(r.big_blind, 0)), 0)
      FROM reconciled r
      JOIN spent s ON s.id = r.id
     WHERE cardinality(r.winner_ids) = 1
       AND s.user_id <> r.winner_ids[1]
       AND s.invested > 0
     GROUP BY 1, 2, 3
    ON CONFLICT (hour, giver, receiver) DO UPDATE
      SET hands = p.hands + EXCLUDED.hands,
          chips = p.chips + EXCLUDED.chips,
          big_blinds = p.big_blinds + EXCLUDED.big_blinds
  ),
  player_write AS (
    INSERT INTO smarter_private.chip_dump_player_hours AS p (hour, player, hands, wins)
    SELECT r.hour, d.player, count(*)::integer, count(*) FILTER (WHERE d.player = ANY (r.winner_ids))::integer
      FROM reconciled r
      CROSS JOIN LATERAL (
        SELECT DISTINCT (x->>'userId')::uuid AS player
          FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END) x
         WHERE x->>'userId' IS NOT NULL
      ) d
     GROUP BY 1, 2
    ON CONFLICT (hour, player) DO UPDATE
      SET hands = p.hands + EXCLUDED.hands,
          wins = p.wins + EXCLUDED.wins
  )
  SELECT (SELECT count(*) FROM fresh),
         (SELECT count(*) FROM reconciled),
         (SELECT COALESCE(sum(s.invested), 0) FROM spent s),
         l.created_at, l.id
    INTO v_scanned, v_reconciled, v_chips, v_last_at, v_last_id
    FROM (SELECT 1) one
    LEFT JOIN LATERAL (
      SELECT f.created_at, f.id FROM fresh f ORDER BY f.created_at DESC, f.id DESC LIMIT 1
    ) l ON true;

  -- A scan that cannot see chips has not looked. Both refusals roll the whole
  -- run back, so the same hands are read again once the cause is fixed.
  IF v_scanned > 0 AND v_chips <= 0 THEN
    RAISE EXCEPTION 'chip-dump scan is blind: % hands scanned, no invested chips found in hand_history.actions', v_scanned
      USING ERRCODE = '55000';
  END IF;
  IF v_reconciled * 2 < v_scanned THEN
    RAISE EXCEPTION 'chip-dump scan cannot read the hand record: only % of % hands add up to their own pot', v_reconciled, v_scanned
      USING ERRCODE = '55000';
  END IF;

  IF v_scanned < v_cap THEN
    v_last_at := GREATEST(v_settled, v_state.scanned_through);
    v_last_id := CASE WHEN v_last_at = v_state.scanned_through THEN v_state.scanned_id
                      ELSE '00000000-0000-0000-0000-000000000000'::uuid END;
  END IF;

  UPDATE smarter_private.chip_dump_scan_state s
     SET scanned_through = v_last_at,
         scanned_id = v_last_id,
         last_run_at = now(),
         last_hands_scanned = v_scanned
   WHERE s.id;

  -- The longest window a caller may ask for is 14 days.
  DELETE FROM smarter_private.chip_dump_pair_hours p WHERE p.hour < now() - interval '15 days';
  DELETE FROM smarter_private.chip_dump_player_hours p WHERE p.hour < now() - interval '15 days';

  -- The window ends where the scan ends, so a run that is catching up after an
  -- outage still looks at every day it reads instead of skipping to today.
  v_end := LEAST(p_until, v_last_at);
  v_start := date_trunc('hour', v_end - (p_until - p_since));

  WITH directed AS MATERIALIZED (
    SELECT p.giver, p.receiver, sum(p.hands)::integer AS hands,
           sum(p.chips) AS chips, sum(p.big_blinds) AS big_blinds
      FROM smarter_private.chip_dump_pair_hours p
     WHERE p.hour >= v_start AND p.hour < v_end
     GROUP BY p.giver, p.receiver
  ),
  netted AS MATERIALIZED (
    SELECT d.giver, d.receiver,
           d.hands AS giver_losses,
           COALESCE(b.hands, 0) AS receiver_losses,
           d.chips - COALESCE(b.chips, 0) AS net_chips,
           d.big_blinds - COALESCE(b.big_blinds, 0) AS net_bb
      FROM directed d
      LEFT JOIN directed b ON b.giver = d.receiver AND b.receiver = d.giver
  ),
  -- Wider than any caller's bar (30 hands, 80% one way), so the caller decides.
  lopsided AS (
    SELECT n.*
      FROM netted n
     WHERE n.giver_losses + n.receiver_losses >= 15
       AND n.giver_losses >= 0.7 * (n.giver_losses + n.receiver_losses)
       AND n.net_chips > 0
     ORDER BY n.net_bb DESC, n.giver, n.receiver
     LIMIT 500
  )
  SELECT (SELECT count(*) FROM netted),
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
                    'giver', l.giver,
                    'receiver', l.receiver,
                    'giver_is_horse', COALESCE(pg.is_horse, false),
                    'receiver_is_horse', COALESCE(pr.is_horse, false),
                    'hands_together', l.giver_losses + l.receiver_losses,
                    'giver_losses_to_receiver', l.giver_losses,
                    'receiver_losses_to_giver', l.receiver_losses,
                    'net_transfer', round(l.net_chips, 2),
                    'net_transfer_bb', round(l.net_bb, 1),
                    'giver_total_hands', COALESCE(t.hands, 0),
                    'giver_total_wins', COALESCE(t.wins, 0)
                  ) ORDER BY l.net_bb DESC, l.giver, l.receiver)
             FROM lopsided l
             LEFT JOIN public.profiles pg ON pg.id = l.giver
             LEFT JOIN public.profiles pr ON pr.id = l.receiver
             LEFT JOIN LATERAL (
               SELECT sum(x.hands)::integer AS hands, sum(x.wins)::integer AS wins
                 FROM smarter_private.chip_dump_player_hours x
                WHERE x.player = l.giver AND x.hour >= v_start AND x.hour < v_end
             ) t ON true
         ), '[]'::jsonb)
    INTO v_compared, v_pairs;

  RETURN jsonb_build_object(
    'hands_scanned', v_scanned,
    'hands_reconciled', v_reconciled,
    'chips_invested', v_chips,
    'scanned_from', v_state.scanned_through,
    'scanned_through', v_last_at,
    'catching_up', v_scanned >= v_cap,
    'window_start', v_start,
    'window_end', v_end,
    'covered_from', v_state.covered_from,
    'window_fully_covered', v_start >= v_state.covered_from AND v_end > v_start,
    'pairs_compared', v_compared,
    'pairs', v_pairs
  );
END
$fn$;
REVOKE ALL ON FUNCTION public.detect_chip_dump_v2(timestamptz, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detect_chip_dump_v2(timestamptz, timestamptz, integer) TO service_role;

-- The same answer in the old shape, for the workers build that calls v1.
CREATE OR REPLACE FUNCTION public.detect_chip_dump_v1(
  p_since timestamptz,
  p_until timestamptz DEFAULT now(),
  p_max_hands integer DEFAULT 50000
)
RETURNS TABLE(
  giver text,
  receiver text,
  hands_together integer,
  giver_losses_to_receiver integer,
  net_transfer numeric,
  giver_total_hands integer,
  giver_total_wins integer,
  hands_scanned integer
)
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET statement_timeout TO '10s'
AS $fn$
DECLARE
  v_run jsonb := public.detect_chip_dump_v2(p_since, p_until, p_max_hands);
BEGIN
  RETURN QUERY
  SELECT x.giver, x.receiver, x.hands_together, x.giver_losses_to_receiver, x.net_transfer,
         x.giver_total_hands, x.giver_total_wins, (v_run->>'hands_scanned')::integer
    FROM jsonb_to_recordset(v_run->'pairs') AS x(
           giver text, receiver text, hands_together integer, giver_losses_to_receiver integer,
           net_transfer numeric, giver_total_hands integer, giver_total_wins integer);
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::text, NULL::text, 0, 0, 0::numeric, 0, 0, (v_run->>'hands_scanned')::integer;
  END IF;
END
$fn$;
REVOKE ALL ON FUNCTION public.detect_chip_dump_v1(timestamptz, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detect_chip_dump_v1(timestamptz, timestamptz, integer) TO service_role;

-- Both bodies run against the real record before this commits, on at most 200
-- hands, and everything they wrote is undone.
-- @probe-for: public.detect_chip_dump_v2
-- @probe-for: public.detect_chip_dump_v1
DO $probe$
DECLARE
  v_run jsonb;
  v_rows integer;
BEGIN
  v_run := public.detect_chip_dump_v2(now() - interval '24 hours', now(), 200);
  IF v_run->'hands_scanned' IS NULL THEN
    RAISE EXCEPTION 'CHIP_DUMP_V2_RETURNED_NO_RECEIPT' USING ERRCODE = '55000';
  END IF;
  SELECT count(*) INTO v_rows FROM public.detect_chip_dump_v1(now() - interval '24 hours', now(), 200);
  IF v_rows < 1 THEN
    RAISE EXCEPTION 'CHIP_DUMP_V1_RETURNED_NO_RECEIPT' USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
