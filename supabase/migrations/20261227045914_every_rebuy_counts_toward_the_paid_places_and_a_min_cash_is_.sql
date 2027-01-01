-- EVERY REBUY COUNTS TOWARD THE PAID PLACES, AND A MIN CASH IS SMALL (2026-12-26).
--
-- Owner, 2026-12-26 22:52 Chicago, on the Nightly 35K: "THE MIN CASH IS TOO ...
-- HIGH! ... IT PAYS 15% OF THE TOTAL FIELD WITH FIXED PERCENTAGES... PAYING 5X
-- FOR A MIN CASH IS CRAZY. AND EACH REBUY SHOULD BE CONSIDERED ANOTHER PAY OUT.
-- IT SHOULD BE 208 PLACES PAID?" And at 22:53: "DO NOT CHANGE TODAYS' PAYOUTS...
-- WE WILL RESTRUCTURE THIS FOR FUTURE EVENTS".
--
-- What was true. Paid places were 15 percent of the PLAYERS: 725 players who
-- made 1,390 entries paid 109 places, and the last of them got 5.2 buy-ins.
--
-- Rule, for an MTT that starts at or after 12:00 Chicago on December 27:
--   * places = 15 percent of entries (players plus rebuys and re-entries),
--     rounded down: 1,390 entries pay 208. Add-ons are not entries;
--   * never more than half of the players still in when entries close. The
--     December 24 Dinner Break PLO had 193 entries and 22 players left: 28
--     places would have paid people who were already out;
--   * places 10 down weigh (10/place)^0.9 and pay in bands (threes to 18, nines
--     to 54, eighteens to 108, then thirty-sixes); the final table keeps the
--     owner's December 23 ratios (first is 1.34 times second) and 1.3 times the
--     weight; the last paid place sits 0.01 of a percent under its band.
-- Those 1,390 entries and 64,470.00: the last band is paid 64.47, 1.8 buy-ins.
--
-- fn_ca_payout_structure is untouched and still pays every event that starts
-- before the cutoff, every satellite and every Sit & Go. A mystery bounty of ten
-- or fewer entries keeps 50/30/20. A finalized pool keeps its booked ladder.
-- The three callers ask the new function first and fall back on NULL. Their
-- bodies are replaced by exact text, once each, or nothing is installed.
--
-- @live-proof: SELECT to_regprocedure('public.fn_ca_entry_payout_structure(uuid,numeric)') IS NOT NULL AND (SELECT bool_and(prosrc LIKE '%fn_ca_entry_payout_structure%') FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('fn_ca_provisional_payout_structure', 'fn_finalize_tournament_entry_pool_locked', 'fn_ca_fund_overlay_on_lock'))

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_entry_payout_structure(p_tournament_id uuid, p_percent numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- Final table weights, first to ninth: the owner's December 23 weights times 1.3.
  c_final_table constant numeric[] := ARRAY[6.799, 5.07, 3.796, 2.964, 2.431, 2.0605, 1.794, 1.586, 1.43];
  v_pct     numeric;
  v_entries int;
  v_alive   int;
  v_places  int;
  v_out     jsonb;
BEGIN
  -- NULL means "not this rule": the caller keeps the ladder it had. Events that
  -- start before the cutoff finish on the terms their players entered on.
  PERFORM 1 FROM public.tournaments t
   WHERE t.id = p_tournament_id
     AND t.start_time >= TIMESTAMPTZ '2026-12-27 18:00:00+00'
     AND upper(COALESCE(t.tournament_type, '')) = 'MTT'
     AND lower(COALESCE(t.variant, '')) NOT IN ('spin', 'sng', 'satellite')
     AND t.satellite_target_id IS NULL
     AND t.satellite_target IS NULL
     AND NOT COALESCE(t.is_premium_spin, false);
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT (count(*) + COALESCE(sum(GREATEST(COALESCE(tp.rebuys, 0), 0)), 0))::int,
         (count(*) FILTER (WHERE COALESCE(tp.status, '') NOT IN ('eliminated', 'winner')))::int
    INTO v_entries, v_alive
    FROM public.tournament_players tp
   WHERE tp.tournament_id = p_tournament_id;
  IF v_entries < 1 THEN RETURN NULL; END IF;

  v_pct := CASE WHEN p_percent > 0 AND p_percent <= 100 THEN p_percent ELSE 15 END;
  -- 1,390 entries at 15 percent pay 208. Never more than half of the players
  -- still in, so nobody already out is in the money and there is a bubble.
  v_places := GREATEST(1, LEAST(floor(v_entries * v_pct / 100.0)::int, v_alive / 2));

  WITH w AS (
    SELECT i AS place,
           -- the first place of the pay band this place is in
           CASE WHEN i <= 9   THEN i
                WHEN i <= 18  THEN 10 + 3 * ((i - 10) / 3)
                WHEN i <= 54  THEN 19 + 9 * ((i - 19) / 9)
                WHEN i <= 108 THEN 55 + 18 * ((i - 55) / 18)
                ELSE 109 + 36 * ((i - 109) / 36) END AS band,
           CASE WHEN i <= 9 THEN c_final_table[i] ELSE power(10.0 / i, 0.9) END AS weight
      FROM generate_series(1, v_places) i
  ), b AS (
    SELECT place, band, avg(weight) OVER (PARTITION BY band) AS weight FROM w
  ), n AS (
    SELECT place, band, 10000 * weight / SUM(weight) OVER () AS exact FROM b
  ), t AS (
    -- Below the final table: whole hundredths of a percent, equal across a
    -- band. The last paid place takes the cents left over when prizes are
    -- rounded, so it sits one hundredth under its band and those cents cannot
    -- lift it above the player who beat it.
    SELECT place,
           (GREATEST(1, floor(exact))
            - CASE WHEN place = v_places AND place > band AND floor(exact) >= 2
                   THEN 1 ELSE 0 END)::int AS bp
      FROM n WHERE place > 9
  ), f AS (
    -- The final table shares everything else by its weights.
    SELECT place, (10000 - COALESCE((SELECT SUM(bp) FROM t), 0))
                  * exact / SUM(exact) OVER () AS exact
      FROM n WHERE place <= 9
  ), r AS (
    SELECT place, floor(exact)::int AS floored,
           row_number() OVER (ORDER BY exact - floor(exact) DESC, place) AS rk,
           round(SUM(exact) OVER ())::int - (SUM(floor(exact)) OVER ())::int AS left_over
      FROM f
  ), a AS (
    SELECT place, floored + CASE WHEN rk <= left_over THEN 1 ELSE 0 END AS bp FROM r
    UNION ALL
    SELECT place, bp FROM t
  )
  SELECT jsonb_agg(jsonb_build_object('place', place, 'percentage', round(bp / 100.0, 2))
                   ORDER BY place)
    INTO v_out FROM a;
  RETURN v_out;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_entry_payout_structure(uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_entry_payout_structure(uuid, numeric) TO service_role;

COMMENT ON FUNCTION public.fn_ca_entry_payout_structure(uuid, numeric) IS
  'Payout table of an MTT starting at or after 2026-12-27 12:00 Chicago: floor(entries * percent / 100) places, where entries are players plus rebuys, at most half of the players still in. NULL for any other event, whose caller uses fn_ca_payout_structure.';

DO $callers$
DECLARE
  c record;
  v_oid oid;
  v_def text;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('public.fn_ca_provisional_payout_structure(uuid)', '759fe393c47ae2bea6822dec9a7311ac',
     ARRAY[$n$SELECT public.fn_ca_payout_structure(
           (SELECT count(*)::integer FROM public.tournament_players tp
             WHERE tp.tournament_id = t.id),
           public.fn_ca_effective_payout_depth(t.payout_depth_percent, t.payout_percent))
$n$],
     ARRAY[$n$SELECT COALESCE(public.fn_ca_entry_payout_structure(t.id,
           public.fn_ca_effective_payout_depth(t.payout_depth_percent, t.payout_percent)),
         public.fn_ca_payout_structure(
           (SELECT count(*)::integer FROM public.tournament_players tp
             WHERE tp.tournament_id = t.id),
           public.fn_ca_effective_payout_depth(t.payout_depth_percent, t.payout_percent)))
$n$]),
    ('public.fn_finalize_tournament_entry_pool_locked(uuid,text,text)', '5d8e6d27c695b500eb0443cfb54bf39a',
     ARRAY[$n$ELSE public.fn_ca_payout_structure(
      v_field,public.fn_ca_effective_payout_depth(v_t.payout_depth_percent,v_t.payout_percent)) END;$n$],
     ARRAY[$n$ELSE COALESCE(public.fn_ca_entry_payout_structure(
      p_tournament_id,public.fn_ca_effective_payout_depth(v_t.payout_depth_percent,v_t.payout_percent)),
      public.fn_ca_payout_structure(
      v_field,public.fn_ca_effective_payout_depth(v_t.payout_depth_percent,v_t.payout_percent))) END;$n$]),
    ('public.fn_ca_fund_overlay_on_lock()', '82a4cbb3ab21eb829954fed645632be6',
     ARRAY[$n$ELSE GREATEST(1, LEAST(v_entrants,
                    ceil(v_entrants * public.fn_ca_effective_payout_depth(NEW.payout_depth_percent,NEW.payout_percent) / 100.0)::int)) END;$n$,
           $n$ELSE public.fn_ca_payout_structure(
                                  v_entrants, public.fn_ca_effective_payout_depth(NEW.payout_depth_percent,NEW.payout_percent))::text END;$n$],
     ARRAY[$n$ELSE COALESCE(jsonb_array_length(public.fn_ca_entry_payout_structure(
                    NEW.id, public.fn_ca_effective_payout_depth(NEW.payout_depth_percent,NEW.payout_percent))),
                  GREATEST(1, LEAST(v_entrants,
                    ceil(v_entrants * public.fn_ca_effective_payout_depth(NEW.payout_depth_percent,NEW.payout_percent) / 100.0)::int))) END;$n$,
           $n$ELSE COALESCE(public.fn_ca_entry_payout_structure(
                                  NEW.id, public.fn_ca_effective_payout_depth(NEW.payout_depth_percent,NEW.payout_percent)),
                                public.fn_ca_payout_structure(
                                  v_entrants, public.fn_ca_effective_payout_depth(NEW.payout_depth_percent,NEW.payout_percent)))::text END;$n$])
  ) x(signature, preimage, old_text, new_text) LOOP
    v_oid := c.signature::regprocedure;
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM c.preimage THEN
      RAISE EXCEPTION '% changed since this was written; re-read it first', c.signature;
    END IF;
    v_def := pg_get_functiondef(v_oid);
    FOR i IN 1..array_length(c.old_text, 1) LOOP
      IF (length(v_def) - length(replace(v_def, c.old_text[i], ''))) <> length(c.old_text[i]) THEN
        RAISE EXCEPTION '% does not hold the expected text exactly once', c.signature;
      END IF;
      v_def := replace(v_def, c.old_text[i], c.new_text[i]);
    END LOOP;
    EXECUTE v_def;
  END LOOP;
END $callers$;

-- Run the new bodies on a real upcoming event, reading only: the ladder pays 15
-- percent of its entries, sums to 100.00 in order, and the provisional caller
-- returns the same one. An event before the cutoff is not this function's.
-- @probe-for: public.fn_ca_entry_payout_structure
DO $probe$
DECLARE
  v_id uuid;
  v_ladder jsonb;
  v_entries int;
BEGIN
  SELECT t.id INTO v_id FROM public.tournaments t
   WHERE t.start_time >= TIMESTAMPTZ '2026-12-27 18:00:00+00'
     AND t.status = 'REGISTERING' AND t.tournament_type = 'MTT'
     AND lower(COALESCE(t.variant, '')) NOT IN ('spin', 'sng', 'satellite')
     AND t.satellite_target_id IS NULL AND t.satellite_target IS NULL
     AND NOT COALESCE(t.is_premium_spin, false)
     AND NOT COALESCE(t.prize_pool_finalized, false)
     AND COALESCE(t.current_players, 0) > 0
   ORDER BY t.current_players DESC LIMIT 1;
  v_ladder := public.fn_ca_entry_payout_structure(COALESCE(v_id, gen_random_uuid()), 15);
  IF v_id IS NOT NULL THEN
    SELECT count(*) + COALESCE(sum(GREATEST(COALESCE(tp.rebuys, 0), 0)), 0) INTO v_entries
      FROM public.tournament_players tp WHERE tp.tournament_id = v_id;
    IF jsonb_array_length(v_ladder) IS DISTINCT FROM GREATEST(1, floor(v_entries * 0.15)::int)
       OR (SELECT sum((e ->> 'percentage')::numeric) FROM jsonb_array_elements(v_ladder) e) <> 100
       OR EXISTS (SELECT 1 FROM (
            SELECT (e ->> 'percentage')::numeric AS pct,
                   lag((e ->> 'percentage')::numeric) OVER (ORDER BY (e ->> 'place')::int) AS prev
              FROM jsonb_array_elements(v_ladder) e) x WHERE pct > prev OR pct <= 0) THEN
      RAISE EXCEPTION 'the entry ladder of % is wrong for % entries: %', v_id, v_entries, v_ladder;
    END IF;
    IF public.fn_ca_provisional_payout_structure(v_id) IS DISTINCT FROM v_ladder THEN
      RAISE EXCEPTION 'the provisional ladder of % is not the entry ladder', v_id;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.tournaments t
              WHERE t.start_time BETWEEN now() - interval '2 days' AND TIMESTAMPTZ '2026-12-27 17:59:59+00'
                AND public.fn_ca_entry_payout_structure(t.id, 15) IS NOT NULL) THEN
    RAISE EXCEPTION 'an event before the cutoff was given the new ladder';
  END IF;
  IF public.fn_finalize_tournament_entry_pool_locked(gen_random_uuid(), 'probe', 'addon') ->> 'reason'
     IS DISTINCT FROM 'not_found' THEN
    RAISE EXCEPTION 'the entry close no longer answers for an unknown event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
