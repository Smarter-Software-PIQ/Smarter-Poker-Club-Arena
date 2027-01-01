-- 20261231155528_a_standalone_club_runs_the_same_cash_stakes_as_midway.sql
--
-- A STANDALONE CLUB RUNS THE SAME CASH STAKES AS MIDWAY (owner, 2026-12-31):
-- "MAKE SURE THAT THEY HAVE ALL THE SAME CAPACITIES, ABILITIES AND FEATURES AS
-- A CLUB IN THE UNION ... TRULY A 1:1 CLONE".
--
-- Two rules read Midway's id and gave every other club less:
--   1. fn_cash_game_max_stake_guard refused any big blind over 5 outside Midway
--      (owner, 2026-10-28, replaced by the order above), while the create
--      screen offered every owner the ladder up to 50/100.
--   2. fn_cash_game_category_key gave only Midway a 0.50/1 Lightning game
--      beside its 1/2 one.
-- Both now answer the same for every chip club. Fixed Limit still stops at 5/10
-- everywhere, and the Diamond Arena keeps its 2/5 ceiling: it is the platform's
-- room, not a club anyone builds. No game is opened, closed or changed.
--
-- The category key is an index expression, so its index is rebuilt in this
-- transaction. cash_games is a small catalogue; the lock is asked for once.
--
-- Regression: tests/unit/aStandaloneClubRunsMidwaysCashStakes.pg.test.ts.
--
-- @replaces-md5: public.fn_cash_game_max_stake_guard()=0b96f739189220d3523f01dbff08b359
-- @replaces-md5: public.fn_cash_game_category_key(uuid,text,numeric,numeric)=565441b5d149e49c2aecec58b7da41d7
-- @live-proof: md5(pg_get_functiondef('public.fn_cash_game_max_stake_guard()'::regprocedure)) = '168c8fb201459fb7f120c4e8b87fae6f' AND md5(pg_get_functiondef('public.fn_cash_game_category_key(uuid,text,numeric,numeric)'::regprocedure)) = 'bba3bcce818e53229e86fa8df339ff3e'

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_game_max_stake_guard()'::regprocedure)) <> '0b96f739189220d3523f01dbff08b359'
     OR md5(pg_get_functiondef('public.fn_cash_game_category_key(uuid,text,numeric,numeric)'::regprocedure)) <> '565441b5d149e49c2aecec58b7da41d7' THEN
    RAISE EXCEPTION 'a cash stake rule changed since it was read';
  END IF;
END $pre$;

LOCK TABLE public.cash_games IN SHARE ROW EXCLUSIVE MODE;

CREATE OR REPLACE FUNCTION public.fn_cash_game_max_stake_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT COALESCE(NEW.enabled, false) THEN RETURN NEW; END IF;

  IF NEW.variant IN ('flh', 'flo8') THEN
    IF NEW.sb <= 5 AND NEW.bb <= 10 THEN RETURN NEW; END IF;
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = 'Fixed Limit Games Are Capped At 5/10 Blinds';
  END IF;

  -- Every chip club runs the full ladder, inside Midway or on its own (owner
  -- order 2026-12-31). Only the Diamond Arena keeps the 2/5 ceiling.
  IF COALESCE(NEW.bb, 0) > 5.00
     AND EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = NEW.club_id AND c.is_platform IS TRUE) THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = 'Diamond Arena Cash Games Are Capped At 2/5 Blinds';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_game_category_key(p_club uuid, p_variant text, p_sb numeric, p_bb numeric)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN p_variant IN ('nlh','plo4','plo5','plo6','plo8')
    AND p_sb = 0.50 AND p_bb = 1.00 THEN 'half_one'
    ELSE public.fn_cash_stake_band(p_bb) END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_game_category_key(uuid, text, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cash_game_category_key(uuid, text, numeric, numeric) TO authenticated, service_role;

REINDEX INDEX public.cash_games_one_per_band_action_madness;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_game_max_stake_guard()'::regprocedure)) <> '168c8fb201459fb7f120c4e8b87fae6f'
     OR md5(pg_get_functiondef('public.fn_cash_game_category_key(uuid,text,numeric,numeric)'::regprocedure)) <> 'bba3bcce818e53229e86fa8df339ff3e' THEN
    RAISE EXCEPTION 'the cash stake rules were not installed as reviewed';
  END IF;
END $post$;

COMMIT;
