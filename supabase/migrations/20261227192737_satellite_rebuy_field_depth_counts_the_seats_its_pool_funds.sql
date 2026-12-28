-- A SATELLITE'S FIELD IS MEASURED IN THE SEATS ITS POOL FUNDS (2026-12-27).
--
-- Owner, 2026-12-27 00:03 Chicago: "THAT SHOULD NEVER ... HAPPEN EVER WHERE RE
-- ENTRY IS OVER AND PLAYERS ARE IN THE MONEY OR CLOSE TO IT". 20261227061845
-- answers that with: while fewer players are left than three times the paid
-- places, every eligible Horse bust buys back in.
--
-- What was still wrong. fn_ca_rebuy_field_depth counted the paid places of every
-- event as payout percent of entries. A satellite does not pay a percent of its
-- field: it pays one seat for each ticket its pool holds, and one cash place for
-- what is left over. The 12:15 PM satellite of December 27 closed with 57
-- entries and a 1,039.50 pool: 10 seats and a cash place, counted as 5. So the
-- field read as deep at 15 players, and the flat 70 percent draw kept saying no.
-- Satellites of December 25 to 27 closed with as few as 9 players for 7 places.
--
-- Rule: a started satellite counts places as fn_materialize_satellite_entitlements_locked
-- books them, from the same frozen terms (tournament_satellite_economic_snapshots)
-- and the pool as it stands. Every other event is counted exactly as before.
-- Read only: no balance, prize, seat or payout is written or read back from this.
--
-- @live-proof: SELECT prosrc LIKE '%tournament_satellite_economic_snapshots%' FROM pg_proc WHERE oid = 'public.fn_ca_rebuy_field_depth(uuid)'::regprocedure

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_ca_rebuy_field_depth(uuid)'::regprocedure)
     IS DISTINCT FROM '28fb9ac968f3a0ef96844b1bd7a51319' THEN
    RAISE EXCEPTION 'fn_ca_rebuy_field_depth changed since this was written; re-read it first';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_ca_rebuy_field_depth(p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
           'players_left', f.players_left,
           'entries', f.entries,
           'paid_places', CASE WHEN e.tournament_id IS NULL
             THEN GREATEST(1, floor(f.entries
               * public.fn_ca_effective_payout_depth(t.payout_depth_percent, t.payout_percent) / 100.0)::integer)
             -- A satellite pays the seats its pool funds, never more than its
             -- players, and one cash place when chips are left over.
             ELSE GREATEST(1, LEAST(f.players, s.seats
               + CASE WHEN COALESCE(t.prize_pool, 0) > s.seats * e.ticket_value THEN 1 ELSE 0 END))
             END)
    FROM public.tournaments t
   CROSS JOIN LATERAL (
     SELECT count(*) FILTER (WHERE tp.status = 'registered'
                                OR (tp.status = 'playing' AND COALESCE(tp.chips, 0) > 0))::integer AS players_left,
            count(*)::integer AS players,
            (count(*) + COALESCE(sum(GREATEST(COALESCE(tp.rebuys, 0), 0)), 0))::integer AS entries
       FROM public.tournament_players tp
      WHERE tp.tournament_id = t.id) f
    LEFT JOIN public.tournament_satellite_economic_snapshots e
      ON e.tournament_id = t.id AND e.ticket_value > 0
   CROSS JOIN LATERAL (
     SELECT GREATEST(COALESCE(e.configured_seats, 0),
                     floor(COALESCE(t.prize_pool, 0) / e.ticket_value)::integer) AS seats) s
   WHERE t.id = p_tournament_id;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_rebuy_field_depth(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_rebuy_field_depth(uuid) TO service_role;
COMMENT ON FUNCTION public.fn_ca_rebuy_field_depth(uuid) IS
  'Players still in with chips, entries (players plus rebuys) and the places the event pays: a percent of entries, or for a started satellite the seats its pool funds plus a cash place for the rest (20261227192737).';

-- Run the new body, reading only: a finished satellite must count the places it booked.
-- @probe-for: public.fn_ca_rebuy_field_depth
DO $probe$
DECLARE
  v record;
  v_depth jsonb;
BEGIN
  FOR v IN
    SELECT t.id, count(en.*)::integer AS booked
      FROM (SELECT x.id FROM public.tournaments x
             WHERE x.variant = 'satellite' AND x.status = 'COMPLETED'
               AND x.start_time > now() - interval '2 days'
             ORDER BY x.start_time DESC LIMIT 5) t
      JOIN public.tournament_satellite_entitlements en ON en.tournament_id = t.id
     GROUP BY t.id
  LOOP
    v_depth := public.fn_ca_rebuy_field_depth(v.id);
    IF (v_depth ->> 'paid_places')::integer IS DISTINCT FROM v.booked THEN
      RAISE EXCEPTION 'satellite % booked % places and is counted as %', v.id, v.booked, v_depth;
    END IF;
  END LOOP;
  IF public.fn_ca_rebuy_field_depth(gen_random_uuid()) IS NOT NULL THEN
    RAISE EXCEPTION 'an unknown event has a field depth';
  END IF;
END $probe$;

COMMIT;
