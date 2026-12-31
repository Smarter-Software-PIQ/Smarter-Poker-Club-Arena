-- @replaces-md5: public.fn_cash_effective_buyin(uuid)=07f14ac2563b45f5c13d8fdab8a13378
-- @live-proof: (SELECT position('floor_expires_at' IN pg_get_functiondef('public.fn_cash_effective_buyin(uuid)'::regprocedure))>0 AND position('floor_remaining_seconds' IN pg_get_functiondef('public.fn_cash_effective_buyin(uuid)'::regprocedure))>0 AND has_function_privilege('authenticated','public.fn_cash_effective_buyin(uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_cash_effective_buyin(uuid)','EXECUTE'))
-- 20261231092435_the_buy_in_window_says_when_a_rejoin_floor_ends.sql
--
-- Landed 2026-12-31 from #12567. The client half shipped on December 2 (#12556) and
-- has read floor_expires_at ever since; this function never sent it, so the countdown
-- in the buy-in window has never been shown.
--
-- Expose additive floor_expires_at and floor_remaining_seconds from
-- fn_cash_effective_buyin so BuyInModal can show players when a rejoin floor
-- expires instead of appearing like a permanent lockout. Preserves all existing
-- JSONB keys and GREATEST(v_max, v_eff) behavior.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $$
DECLARE
  v_md5 text;
BEGIN
  IF to_regprocedure('public.fn_cash_effective_buyin(uuid)') IS NULL THEN
    RAISE EXCEPTION 'cash_effective_buyin_missing';
  END IF;
  SELECT md5(pg_get_functiondef('public.fn_cash_effective_buyin(uuid)'::regprocedure)) INTO v_md5;
  IF current_user IN ('postgres', 'supabase_admin') THEN
    IF v_md5 <> '07f14ac2563b45f5c13d8fdab8a13378' THEN
      RAISE EXCEPTION 'cash_effective_buyin_preimage_refused: %', v_md5;
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.fn_cash_effective_buyin(p_table_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_min numeric; v_max numeric; v_bb numeric; v_floor numeric; v_eff numeric;
  v_barred_secs integer;
  v_scope text;
  v_floor_expires_at timestamptz;
  v_floor_remaining_secs integer;
BEGIN
  SELECT t.min_buy_in, t.max_buy_in, t.big_blind INTO v_min, v_max, v_bb
    FROM public.tables t WHERE t.id = p_table_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'table_not_found');
  END IF;
  IF COALESCE(v_min, 0) <= 0 THEN v_min := COALESCE(v_bb, 0) * 40; END IF;
  IF COALESCE(v_max, 0) <= 0 THEN v_max := COALESCE(v_bb, 0) * 200; END IF;
  v_eff := v_min;
  IF v_uid IS NOT NULL THEN
    BEGIN
      v_floor := public.fn_cash_rejoin_floor(v_uid, p_table_id);
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM LIKE 'VPIP_BARRED:%' THEN
        v_barred_secs := nullif(regexp_replace(SQLERRM, '^VPIP_BARRED:', ''), '')::integer;
      ELSE
        RAISE;
      END IF;
    END;
    IF v_floor IS NOT NULL THEN
      v_eff := GREATEST(v_min, v_floor);
      v_max := GREATEST(v_max, v_eff);
      IF v_eff > v_min THEN
        v_scope := public.fn_cash_game_scope_of_table(p_table_id);
        IF v_scope IS NOT NULL THEN
          SELECT max(c.expires_at) INTO v_floor_expires_at
            FROM public.cash_rejoin_constraints c
           WHERE c.player_id = v_uid
             AND c.game_scope = v_scope
             AND c.expires_at > now()
             AND c.required_stack > v_min;
          IF v_floor_expires_at IS NOT NULL THEN
            v_floor_remaining_secs := GREATEST(0, ceil(extract(epoch FROM (v_floor_expires_at - now())))::integer);
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'ok', true,
    'min', v_eff,
    'max', v_max,
    'table_min', v_min,
    'floor_applied', v_floor IS NOT NULL AND v_eff > v_min,
    'barred_seconds', v_barred_secs,
    'floor_expires_at', v_floor_expires_at,
    'floor_remaining_seconds', v_floor_remaining_secs
  );
END;
$function$;

-- @probe-for: public.fn_cash_effective_buyin
DO $probe$
BEGIN
  PERFORM public.fn_cash_effective_buyin(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.fn_cash_effective_buyin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cash_effective_buyin(uuid) TO authenticated, service_role;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_effective_buyin(uuid)'::regprocedure))
     <> '48dbf38b2f403a741202e8abdee2a31f' THEN
    RAISE EXCEPTION 'POSTIMAGE: public.fn_cash_effective_buyin(uuid) is not the qualified body';
  END IF;
END
$postimage$;

COMMIT;
