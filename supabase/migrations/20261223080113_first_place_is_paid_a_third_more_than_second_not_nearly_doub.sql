-- FIRST PLACE IS PAID A THIRD MORE THAN SECOND, NOT NEARLY DOUBLE (2026-12-23).
--
-- Owner rule, 2026-12-23: "the payouts in the mtt's are too top heavy. there is
-- too much of a gap between 1st and 2nd, and that money should be given more to
-- 2nd place ... adjust the payouts for the final table to be better, more
-- distributed, make the pay jumps a little more meaningful, but don't have 1st
-- place almost double what 2nd place is".
--
-- What was true. Every place weighed 1 / place^0.8, so first was paid 1.74
-- times second in every field with a second paid place (Nightly 35K, 809
-- entries: 11.57% and 6.65%; 40K Mystery Bounty, 557 entries: 12.98% and 7.45%).
--
-- Fix. The nine final table places carry their own weights, stated as multiples
-- of tenth place. First is 1.34 times second and each jump below it is smaller:
-- 34, 34, 28, 22, 18, 15, 13, 11, 10 percent going down from first. The nine
-- weights add up to what the old nine added up to, so the final table takes the
-- same share of the pool and tenth place down is paid as before.
--
-- Nothing else moves: paid places, rounding to exactly 100.00, rights. A pool
-- already finalized keeps its booked ladder; an open event takes the new one at
-- its next entry and at entry close, which rebuilds the ladder from this
-- function. A Mystery Bounty of ten or fewer entries keeps the owner's 50/30/20.
--
-- @live-proof: SELECT (public.fn_ca_payout_structure(809, 15) -> 0 ->> 'percentage')::numeric < 1.35 * (public.fn_ca_payout_structure(809, 15) -> 1 ->> 'percentage')::numeric

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- Refuse to overwrite a body this file was not written against.
DO $pre$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = 'public.fn_ca_payout_structure(integer,numeric)'::regprocedure)
     IS DISTINCT FROM '1b8fb29c68327cb50e56b8bce5a7f24c' THEN
    RAISE EXCEPTION 'fn_ca_payout_structure changed since this was written; re-read it first';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_ca_payout_structure(p_entrants integer, p_percent numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- Final table weights, first to ninth, as multiples of tenth place.
  c_final_table constant numeric[] := ARRAY[5.23, 3.90, 2.92, 2.28, 1.87, 1.585, 1.38, 1.22, 1.10];
  v_places int;
  v_pct    numeric;
  v_out    jsonb;
BEGIN
  v_pct := CASE WHEN p_percent > 0 AND p_percent <= 100 THEN p_percent ELSE 12.5 END;
  IF COALESCE(p_entrants,0) <= 0 THEN
    RETURN '[]'::jsonb;
  END IF;
  -- at least one place, never more places than players, rounded up
  v_places := GREATEST(1, LEAST(p_entrants, ceil(p_entrants * v_pct / 100.0)::int));

  WITH w AS (
    SELECT i AS place,
           CASE WHEN i <= 9 THEN c_final_table[i] ELSE power(10.0 / i, 0.8) END AS weight
      FROM generate_series(1, v_places) i
  ), n AS (
    SELECT place, 100.0 * weight / SUM(weight) OVER () AS exact FROM w
  ), f AS (
    SELECT place, floor(exact * 100) / 100 AS floored,
           (exact * 100) - floor(exact * 100) AS frac
      FROM n
  ), r AS (
    SELECT place, floored,
           row_number() OVER (ORDER BY frac DESC, place ASC) AS rk,
           round((100.0 - SUM(floored) OVER ()) * 100)::int AS cents_left
      FROM f
  )
  SELECT jsonb_agg(jsonb_build_object('place', place,
           'percentage', floored + CASE WHEN rk <= cents_left THEN 0.01 ELSE 0 END)
           ORDER BY place)
    INTO v_out FROM r;
  RETURN COALESCE(v_out, '[]'::jsonb);
END;
$function$;

COMMENT ON FUNCTION public.fn_ca_payout_structure(integer, numeric) IS
  'Payout table for p_entrants paying the top p_percent of the field (any value in (0,100], default 12.5). Places = ceil(entrants * percent / 100), min 1, never more than the field. Places 1-9 carry the final table weights (first is 1.34 times second), place 10 down weighs (10/place)^0.8; largest-remainder rounding to exactly 100.00.';

-- The installed function pays every field size exactly, in order, and never
-- lets first run away from second again; otherwise nothing is installed.
DO $post$
DECLARE
  v_field int;
  v_sum numeric;
  v_first numeric;
  v_second numeric;
  v_disorder int;
BEGIN
  FOREACH v_field IN ARRAY ARRAY[1, 6, 7, 14, 20, 29, 44, 60, 61, 67, 137, 315, 557, 809, 1500] LOOP
    SELECT sum(pct), max(pct) FILTER (WHERE place = 1), max(pct) FILTER (WHERE place = 2),
           count(*) FILTER (WHERE pct > prev)
      INTO v_sum, v_first, v_second, v_disorder
      FROM (SELECT (e ->> 'place')::int AS place, (e ->> 'percentage')::numeric AS pct,
                   lag((e ->> 'percentage')::numeric) OVER (ORDER BY (e ->> 'place')::int) AS prev
              FROM jsonb_array_elements(public.fn_ca_payout_structure(v_field, 15)) e) s;
    IF v_sum <> 100 OR v_disorder <> 0 OR v_first >= 1.35 * v_second THEN
      RAISE EXCEPTION 'payout curve for % entries is wrong: sum %, first %, second %, out of order %',
        v_field, v_sum, v_first, v_second, v_disorder;
    END IF;
  END LOOP;
END $post$;

COMMIT;
