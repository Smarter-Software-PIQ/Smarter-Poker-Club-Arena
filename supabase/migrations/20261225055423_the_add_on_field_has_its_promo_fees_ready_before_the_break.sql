-- 20261225055423_the_add_on_field_has_its_promo_fees_ready_before_the_break.sql
--
-- On December 24 the Nightly 35K add-on break closed with 113 of 621 Horses unserved. One event's add-ons are bought
-- one at a time, and about 75 ms of each 190 ms purchase went into adding up the buyer's promo fees while every other
-- buyer of the event waited. The total is kept for two hours (ca_promo_fee_state_cache), but 16 of 21 sampled players
-- of that field had no current one.
--
-- New door, for the engine only: it brings those totals current for the field, before the break opens, holding no
-- tournament lane, table or seat. It moves no chips and sells nothing. It calls the same fn_ca_promo_fee_state_ensure
-- the purchase calls, for the same accounts (an open promo with chips in the player's own wallet), so what a purchase
-- reads, and every rule it applies, is unchanged. The purchase still checks the total and adds it up itself if this
-- has not. It serves everybody in the field, people and Horses alike.
--
-- p_part of p_parts lets the engine ask several times at once for different players. A call stops starting work after
-- 3 s, keeps what it did, and answers with the last player it looked at.
-- @live-proof: to_regprocedure('public.fn_ca_ready_tournament_addon_fees(uuid,integer,integer,uuid)') IS NOT NULL AND NOT has_function_privilege('authenticated', 'public.fn_ca_ready_tournament_addon_fees(uuid,integer,integer,uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_ready_tournament_addon_fees(uuid,integer,integer,uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ca_ready_tournament_addon_fees(uuid,integer,integer,uuid)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_ready_tournament_addon_fees(
  p_tournament_id uuid, p_part integer DEFAULT 0, p_parts integer DEFAULT 1, p_after uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn_ready_addon_fees$
DECLARE
  v_rec record;
  v_cursor uuid := p_after;
  v_ready integer := 0;
  v_failed integer := 0;
  v_done boolean := true;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_ready_tournament_addon_fees is engine-only' USING ERRCODE = '28000';
  END IF;
  IF p_tournament_id IS NULL OR p_parts IS NULL OR p_parts NOT BETWEEN 1 AND 8
     OR p_part IS NULL OR p_part < 0 OR p_part >= p_parts THEN
    RAISE EXCEPTION 'a tournament and one part of 1 to 8 are required' USING ERRCODE = '22023';
  END IF;
  -- Nothing is written while the platform is frozen. The purchases that follow add up their own totals.
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('ok', true, 'ready', 0, 'failed', 0, 'cursor', p_after, 'done', true);
  END IF;
  FOR v_rec IN
    SELECT tp.club_id, tp.user_id
      FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id
       AND tp.status = 'playing' AND tp.chips > 0 AND tp.add_on IS NOT TRUE AND tp.club_id IS NOT NULL
       AND (p_after IS NULL OR tp.user_id > p_after)
       AND (hashtextextended(tp.user_id::text, 0) & 2147483647) % p_parts = p_part
       AND EXISTS (SELECT 1 FROM public.ca_promo_play_through_settings s
                    WHERE s.id AND s.enforced_from <= clock_timestamp())
       AND EXISTS (SELECT 1 FROM public.ca_promo_principal_custody c
                     JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
                    WHERE g.club_id = tp.club_id AND g.user_id = tp.user_id AND g.closed_at IS NULL
                      AND c.kind = 'player_wallet' AND c.entity_id = tp.user_id AND c.amount > 0)
     ORDER BY tp.user_id
  LOOP
    IF clock_timestamp() - statement_timestamp() > interval '3 seconds' THEN
      v_done := false;
      EXIT;
    END IF;
    BEGIN
      PERFORM public.fn_ca_promo_fee_state_ensure(v_rec.club_id, v_rec.user_id);
      v_ready := v_ready + 1;
    EXCEPTION
      WHEN query_canceled THEN RAISE;
      -- This player's purchase meets the same answer and reports it. It is not this door's to refuse.
      WHEN OTHERS THEN v_failed := v_failed + 1;
    END;
    v_cursor := v_rec.user_id;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'ready', v_ready, 'failed', v_failed, 'cursor', v_cursor, 'done', v_done);
END;
$fn_ready_addon_fees$;

REVOKE ALL ON FUNCTION public.fn_ca_ready_tournament_addon_fees(uuid, integer, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_ready_tournament_addon_fees(uuid, integer, integer, uuid) TO service_role;

-- @probe-for: public.fn_ca_ready_tournament_addon_fees
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_ca_ready_tournament_addon_fees('00000000-0000-4000-8000-000000000000'::uuid, 0, 3, NULL);
  IF (v_res->>'done')::boolean IS NOT TRUE OR (v_res->>'ready')::integer <> 0 THEN
    RAISE EXCEPTION 'fn_ca_ready_tournament_addon_fees probe failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
