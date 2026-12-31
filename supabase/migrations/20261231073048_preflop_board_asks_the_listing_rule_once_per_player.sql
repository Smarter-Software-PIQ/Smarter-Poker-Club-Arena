-- The VPIP and PFR leaderboards ask who is listed once per player.
--
-- WHY. 20261230021509 added public.fn_ca_listed_player(t.uid) after the board's
-- totals. PostgreSQL moved that condition below the GROUP BY, because it filters
-- on the grouped column, and asked it for every member's every day: 43,575 rows
-- for Midway's all-time board, at about a millisecond each. From 2026-12-30 07Z to
-- 23Z all 139 calls ran into the 8 s limit and none succeeded.
-- WHAT. The totals are added up first, then the rule is asked once per player.
-- The club's accounting cutoff is also read once instead of once per row. The
-- same reads on production took 285 ms for the week, 353 ms for the month and
-- 970 ms for all time. Ranks, figures and who is listed stay as they are.
-- @replaces-md5: public.fn_ca_club_preflop_board(uuid,text,text,integer,integer,integer,uuid)=95d0bba43566c37153e11cb2c38fe496
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_club_preflop_board(uuid,text,text,integer,integer,integer,uuid)'::regprocedure)) = 'b3ac7ac7ae5dfc623ed7ab1eca4d804f'
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $migration$
DECLARE
  body text := pg_get_functiondef('public.fn_ca_club_preflop_board(uuid,text,text,integer,integer,integer,uuid)'::regprocedure);
  totals constant text := $needle$ WITH totals AS (
$needle$;
  cutoff constant text := $needle$IS NOT DISTINCT FROM public.fn_ca_launch_accounting_cutoff('club',p_club_id)$needle$;
BEGIN
  IF md5(body) <> '95d0bba43566c37153e11cb2c38fe496' THEN
    RAISE EXCEPTION 'PREFLOP_BOARD_PREIMAGE_MISMATCH';
  END IF;
  IF cardinality(string_to_array(body, totals)) <> 2 OR cardinality(string_to_array(body, cutoff)) <> 2 THEN
    RAISE EXCEPTION 'PREFLOP_BOARD_NEEDLE_MISMATCH';
  END IF;
  EXECUTE replace(replace(body, totals, $replacement$ WITH totals AS MATERIALIZED (
   -- MATERIALIZED keeps the listing rule below above this GROUP BY. Without it
   -- PostgreSQL asks the rule once per member per day instead of once per player.
$replacement$), cutoff,
    $replacement$IS NOT DISTINCT FROM (SELECT public.fn_ca_launch_accounting_cutoff('club',p_club_id))$replacement$);
  IF md5(pg_get_functiondef('public.fn_ca_club_preflop_board(uuid,text,text,integer,integer,integer,uuid)'::regprocedure)) <> 'b3ac7ac7ae5dfc623ed7ab1eca4d804f' THEN
    RAISE EXCEPTION 'PREFLOP_BOARD_POSTIMAGE_MISMATCH';
  END IF;
END
$migration$;

-- @probe-for: public.fn_ca_club_preflop_board
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated','sub',COALESCE((SELECT c.owner_id FROM public.clubs c WHERE c.id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'),'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  BEGIN
    PERFORM public.fn_ca_club_preflop_board('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,'vpip','weekly',0,50,0,NULL::uuid);
  EXCEPTION WHEN insufficient_privilege THEN
    -- Only a copy without the KINGS CLUB owner may be refused.
    IF (SELECT c.owner_id FROM public.clubs c WHERE c.id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4') IS NOT NULL THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
