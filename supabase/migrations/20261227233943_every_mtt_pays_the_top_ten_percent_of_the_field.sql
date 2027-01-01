-- EVERY MTT PAYS THE TOP TEN PERCENT OF THE FIELD (2026-12-27).
--
-- Owner, 2026-12-27 17:34 Chicago: "YOU NEED TO CHANGE IT FROM RIGHT NOW AND
-- MOVING FORWARD THAT ONLY 10% OF THE FIELD IN ANY MTT GET PAID! MAKE THIS
-- CORRECTION NOW FOR ANY AND ALL TOURNAMENTS, THAT ARE SCHEDULED, THIS INCLUDES
-- ANY TOURNAMENTS TODAY THAT HAVE NOT YET STARTED."
--
-- Replaces the 15 percent of October 29. The field is still every entry, rebuys
-- included (owner, December 26), rounded down: 1,390 entries pay 139 places.
--
--   1. The guard on tournaments writes 10 on every MTT, whatever creates it.
--   2. Every MTT that starts at or after the order (17:34 Chicago) and whose
--      payouts are not booked takes 10 now and its shown ladder is rebuilt. An
--      event already running at the order keeps 15; the four that were running
--      had booked their payouts before it. A booked ladder never moves.
--   3. fn_create_tournament refuses an event whose saved depth differs from the
--      one the page sent. A page opened before this still sends 15, so for an
--      MTT, whose depth only the guard decides, that comparison is dropped.
--
-- Satellites pay the seats their pool funds; Sit & Gos and Spins keep their own
-- ladders. No chips move. Rows are updated once, in id order, with no retry.
--
-- @live-proof: SELECT (SELECT prosrc LIKE '%v_depth := 10;%' FROM pg_proc WHERE oid = 'public.fn_ca_mtt_payout_depth_guard()'::regprocedure) AND NOT EXISTS (SELECT 1 FROM public.tournaments t WHERE t.start_time >= TIMESTAMPTZ '2026-12-27 23:34:00+00' AND t.status IN ('ANNOUNCED', 'SCHEDULED', 'PENDING', 'REGISTERING', 'RUNNING', 'PAUSED') AND NOT COALESCE(t.prize_pool_finalized, false) AND t.payout_depth_percent IS NOT NULL AND t.payout_depth_percent <> 10)

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

DO $preimages$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_mtt_payout_depth_guard()', 'c77386d2d43fe35433d4b0581ea77421', '21a94c6cd74a878fdc0024a188f0fc14'),
    ('public.fn_create_tournament(uuid,jsonb)', 'd3585069bf906c99bdb3ae795ac4304d', '59a6f12639d2ac8e15e4cbeaa3d51a73')
  ) AS x(signature, preimage, postimage) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) <> r.preimage THEN
      RAISE EXCEPTION '% changed since this was written; re-read it first', r.signature;
    END IF;
  END LOOP;
END $preimages$;

CREATE OR REPLACE FUNCTION public.fn_ca_mtt_payout_depth_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_mtt boolean;
  v_depth numeric;
BEGIN
  -- Payout terms that are already committed never move.
  IF TG_OP = 'UPDATE' AND COALESCE(OLD.prize_pool_finalized, false) THEN
    NEW.payout_depth_percent := OLD.payout_depth_percent;
    NEW.payout_percent := OLD.payout_percent;
    RETURN NEW;
  END IF;

  v_is_mtt := upper(COALESCE(NEW.tournament_type,'')) = 'MTT'
          AND lower(COALESCE(NEW.variant,'')) NOT IN ('spin','sng','satellite')
          AND NEW.satellite_target_id IS NULL
          AND NEW.satellite_target IS NULL
          AND NOT COALESCE(NEW.is_premium_spin, false);
  IF NOT v_is_mtt THEN
    NEW.payout_depth_percent := NULL;
    RETURN NEW;
  END IF;

  -- Owner December 27: every MTT pays the top ten percent.
  v_depth := 10;
  NEW.payout_percent := 10;

  -- Never produce a diff an UPDATE did not need (Diamond and lifecycle guards
  -- compare whole rows).
  IF TG_OP = 'UPDATE' AND OLD.payout_depth_percent IS NOT DISTINCT FROM v_depth THEN
    NEW.payout_depth_percent := OLD.payout_depth_percent;
  ELSE
    NEW.payout_depth_percent := v_depth;
  END IF;
  RETURN NEW;
END $function$;
REVOKE EXECUTE ON FUNCTION public.fn_ca_mtt_payout_depth_guard() FROM PUBLIC, anon, authenticated;

DO $creator$
DECLARE
  v_def text := pg_get_functiondef('public.fn_create_tournament(uuid,jsonb)'::regprocedure);
  c_old constant text := $n$  IF v_saved_pct IS DISTINCT FROM v_pct THEN
$n$;
  c_new constant text := $n$  -- Only the payout depth guard decides an MTT's paid depth (it alone leaves
  -- payout_depth_percent set), so a page still sending the last depth is fine.
  IF v_saved_pct IS DISTINCT FROM v_pct AND NOT EXISTS (
    SELECT 1 FROM public.tournaments t WHERE t.id = v_id AND t.payout_depth_percent IS NOT NULL
  ) THEN
$n$;
BEGIN
  IF length(v_def) - length(replace(v_def, c_old, '')) <> length(c_old) THEN
    RAISE EXCEPTION 'fn_create_tournament does not hold the expected text exactly once';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
END $creator$;

DO $postimages$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_mtt_payout_depth_guard()', 'c77386d2d43fe35433d4b0581ea77421', '21a94c6cd74a878fdc0024a188f0fc14'),
    ('public.fn_create_tournament(uuid,jsonb)', 'd3585069bf906c99bdb3ae795ac4304d', '59a6f12639d2ac8e15e4cbeaa3d51a73')
  ) AS x(signature, preimage, postimage) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) <> r.postimage THEN
      RAISE EXCEPTION '% was not installed as written', r.signature;
    END IF;
  END LOOP;
END $postimages$;

UPDATE public.ca_declared_money_triggers
   SET note = 'Owner December 27: every MTT pays the top 10%. Sets only NEW.payout_depth_percent and NEW.payout_percent; non-MTT formats and finalized ladders retain their own terms. No chip movement.'
 WHERE table_name = 'tournaments' AND trigger_name = 'ca_mtt_payout_depth_guard';

DO $events$
DECLARE
  v_event record;
  v_entries int;
  v_alive int;
  v_places int;
BEGIN
  FOR v_event IN
    SELECT t.id FROM public.tournaments t
     WHERE t.start_time >= TIMESTAMPTZ '2026-12-27 23:34:00+00'
       AND upper(COALESCE(t.tournament_type, '')) = 'MTT'
       AND lower(COALESCE(t.variant, '')) NOT IN ('spin', 'sng', 'satellite')
       AND t.satellite_target_id IS NULL AND t.satellite_target IS NULL
       AND NOT COALESCE(t.is_premium_spin, false)
       AND t.status IN ('ANNOUNCED', 'SCHEDULED', 'PENDING', 'REGISTERING', 'RUNNING', 'PAUSED')
       AND NOT COALESCE(t.prize_pool_finalized, false)
       AND NOT public.fn_tournament_payout_terms_committed_v1(t.id)
     ORDER BY t.id FOR NO KEY UPDATE OF t
  LOOP
    UPDATE public.tournaments SET payout_depth_percent = 10, payout_percent = 10
     WHERE id = v_event.id;
    PERFORM public.fn_ca_refresh_provisional_payout_structure(v_event.id);

    -- The stored ladder is now ten percent of the entries, or nothing installs.
    SELECT (count(*) + COALESCE(sum(GREATEST(COALESCE(tp.rebuys, 0), 0)), 0))::int,
           (count(*) FILTER (WHERE COALESCE(tp.status, '') NOT IN ('eliminated', 'winner')))::int
      INTO v_entries, v_alive
      FROM public.tournament_players tp WHERE tp.tournament_id = v_event.id;
    SELECT jsonb_array_length(public.fn_safe_jsonb_array(t.payout_structure::text)) INTO v_places
      FROM public.tournaments t WHERE t.id = v_event.id AND t.payout_depth_percent = 10;
    IF v_places IS NULL OR (v_entries > 0 AND v_places
         <> GREATEST(1, LEAST(floor(v_entries * 0.10)::int, v_alive / 2))) THEN
      RAISE EXCEPTION 'event % shows % paid places for % entries', v_event.id, v_places, v_entries;
    END IF;
  END LOOP;
END $events$;

-- Run the changed creator: with nobody signed in it answers, and writes nothing.
-- @probe-for: public.fn_create_tournament
DO $probe$
BEGIN
  IF public.fn_create_tournament(gen_random_uuid(), '{}'::jsonb) ->> 'error'
     IS DISTINCT FROM 'not_authenticated' THEN
    RAISE EXCEPTION 'the tournament creator no longer answers';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
