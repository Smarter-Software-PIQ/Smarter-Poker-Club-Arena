-- 20261226180613_a_lightning_table_asks_its_own_game_which_table_is_fuller.sql
--
-- fn_lightning_pool_prefers_another_table (20261201153659) asks whether another table of the same Lightning game, with a
-- free chair, is fuller. It holds for one or two tables, but Postgres counted the free chairs of every open cash table on
-- the platform first (116 of them, 1.1 ms and 75 pages each) and only then looked for the game. One answer took 124 ms and
-- 9,000 pages; fn_cash_hourly_table_admissions asks it for each open table every 30 seconds, and every Horse taking a cash
-- chair asks it too.
--
-- The same question in the right order: this game's open tables, then the fuller ones among them, and a free chair last.
-- Production, December 26, read only: 45 tables, no answer differs, 5,580 ms before and 28 ms after.
-- Same arguments, answers, owner, search path, volatility and privileges. No table, row or index changes.
-- Proof: scripts/ci/test-a-lightning-table-asks-its-own-game.py
-- @replaces-md5: public.fn_lightning_pool_prefers_another_table(uuid)=bb03ec08fb90d3e51e026c2b267921da
-- @live-proof: (SELECT position('THIS GAME FIRST' in pg_get_functiondef('public.fn_lightning_pool_prefers_another_table(uuid)'::regprocedure)) > 0)
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_lightning_pool_prefers_another_table(p_table_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- A LIGHTNING POOL FILLS ITS FULLEST TABLE FIRST (20261201153659). True when
 -- the table belongs to a game running as a pool and another live table of the
 -- same game with a free chair holds more players (or as many and is older).
 -- THIS GAME FIRST (2026-12-26): its open tables, then the fuller ones, and
 -- the free chair last. Each step waits for the one before it (MATERIALIZED,
 -- OFFSET 0); in one join the chairs of every cash table were counted first.
 WITH me AS MATERIALIZED (
  SELECT t.id, t.cluster_id, t.created_at,
         (SELECT count(*) FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.left_at IS NULL) AS seated
    FROM public.tables t JOIN public.cash_games g ON g.id = t.cluster_id
   WHERE t.id = p_table_id AND g.cluster_mode = 'lightning'),
 fuller AS MATERIALIZED (
  SELECT s.id
    FROM me CROSS JOIN LATERAL (
      SELECT t.id, t.created_at,
             (SELECT count(*) FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.left_at IS NULL) AS seated
        FROM public.tables t
       WHERE t.cluster_id = me.cluster_id
         AND t.lifecycle <> 'closed' AND t.lifecycle IN ('live', 'opening')
         AND t.status IN ('waiting', 'running', 'active')
         AND t.tournament_id IS NULL AND coalesce(t.is_deleted, false) = false
      OFFSET 0) s
   WHERE s.id <> me.id
     AND (s.seated > me.seated
          OR (s.seated = me.seated AND (s.created_at, s.id) < (me.created_at, me.id))))
 SELECT EXISTS (SELECT 1 FROM fuller f WHERE public.fn_cash_game_open_seats(f.id) > 0);
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_pool_prefers_another_table(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_pool_prefers_another_table(uuid) TO service_role;

-- @probe-for: public.fn_lightning_pool_prefers_another_table
DO $probe$
BEGIN
  PERFORM public.fn_lightning_pool_prefers_another_table(coalesce(
    (SELECT t.id FROM public.tables t JOIN public.cash_games g ON g.id = t.cluster_id
      WHERE g.cluster_mode = 'lightning' AND t.lifecycle = 'live' LIMIT 1), gen_random_uuid()));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
