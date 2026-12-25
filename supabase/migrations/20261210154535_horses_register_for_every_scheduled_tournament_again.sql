-- HORSES REGISTER FOR EVERY SCHEDULED TOURNAMENT AGAIN (2026-12-10).
--
-- Owner, 2026-12-10 09:44 Chicago: every scheduled tournament runs normally
-- whoever plays it; horses register and play every booked tournament as
-- before; the only change asked for was a smaller daily schedule. This is a
-- deliberate owner-ordered rollback of the 20261210053018 guard: it restores
-- fn_register_horse_for_tournament to its exact pre-Dec-10 body so horses buy
-- into every booked tournament exactly as before. The Dec 8 calendar
-- reduction (fewer series, enforced at spawn time) is unchanged.
--
-- periodic-work: none added.
-- @live-proof: position('horse_skips_retired_series_booking' in pg_get_functiondef('public.fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure)) = 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
SET LOCAL ca.allow_function_rollback = 'public.fn_register_horse_for_tournament';

DO $restore$
DECLARE
  v_src text := pg_get_functiondef('public.fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure);
  v_from text := '  -- 20261210 a horse does not buy into a retired series booking (purchase';
  v_to text := '  -- 20261119052513 (075013fd lane L): a late entry shares its event''s lane.';
  v_a int;
  v_b int;
BEGIN
  v_a := position(v_from in v_src);
  v_b := position(v_to in v_src);
  IF v_a = 0 OR v_b = 0 OR v_b <= v_a THEN
    RAISE EXCEPTION 'HORSE_GUARD_NOT_FOUND';
  END IF;
  IF position(v_from in substr(v_src, v_a + 1)) > 0 THEN
    RAISE EXCEPTION 'HORSE_GUARD_NOT_UNIQUE';
  END IF;
  EXECUTE substr(v_src, 1, v_a - 1) || substr(v_src, v_b);
END $restore$;

DO $post$
BEGIN
  IF position('horse_skips_retired_series_booking' in pg_get_functiondef('public.fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure)) > 0 THEN
    RAISE EXCEPTION 'HORSE_GUARD_STILL_PRESENT';
  END IF;
  IF md5(pg_get_functiondef('public.fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure)) IS DISTINCT FROM '7ebcd833d30a509a6547eb469d2ebf07' THEN
    RAISE EXCEPTION 'HORSE_REGISTRATION_NOT_RESTORED_TO_PRE_DEC_10';
  END IF;
END $post$;

COMMIT;