-- 20261230231641_a_lightning_host_table_keeps_its_engine.sql
--
-- A LIGHTNING GAME'S HOST TABLE KEEPS ITS ENGINE, AND A FINISHED HAND WAITS FOR IT (2026-12-30).
--
-- WHAT HAPPENED (read from rows and the request log). Hands 63836304 and 63836307 of game f26f6efa finished at 01:18:04
-- and 01:18:05 Chicago and were voided at 01:21:15. Their winners, up 2.00 and 0.50, were not paid. It was not the
-- 01:00 cutover: that break ended at 01:05:00. All fourteen players of the pool sat at tables 924d71d6, bf35db51 and
-- 8fc87d70, so the game's front table 160a17ed, which every one of its hands binds to and settles under, had no chair
-- taken. At 01:18:03.994 the engine asked cash_tables_needing_engine, which lists only tables with a seat. At
-- 01:18:04.095 it released a table lease, and the five hands in play on 160a17ed lost theirs: the idle sweep
-- (GameServer.sweepIdleCashTables, 2026-12-06) retires a table with no chair taken and nobody watching. Three of the
-- hands were voided as host_lease_lost and these two kept their results.
--
-- The kept results were then asked for eight times each, from 01:18:06 to 01:20:51, and none settled. Nothing listed
-- 160a17ed, so discovery brought no engine back to it, and without its lease every ask is refused before it is tried
-- (host_table_has_no_live_engine). The eighth ask ended the wait. No hand was dealt in the game for those three minutes
-- either. Four hands on 019b8da5 were voided as host_lease_lost at 01:19 on 2026-12-28, fourteen minutes after a break.
--
-- 1. cash_tables_needing_engine lists the front table of every game whose pool is open, and the table of every hand
--    still dealing or settling, when no chair at it is taken. It answers one player: enough that the idle sweep leaves
--    the engine alone, and below every deal threshold (at least two), so no stall check expects hands of it. A table
--    with a chair taken is answered exactly as before. A table that lost its engine gets one from the next discovery.
-- 2. lightning_kept_hands_due asks only when the host table has the live lease the settlement runs under, and counts
--    only those asks. Waiting for an engine spends nothing. If none comes, the wait ends at the hand's deadline or
--    fifteen minutes after the result was kept, whichever is later: the void and its alert are then what they were.
--
-- Neither function moves a chip. The two winners are not paid here.
--
-- @replaces-md5: public.cash_tables_needing_engine(integer)=1cbddfd86a63f3d78dc45b854858adde
-- @replaces-md5: smarter_private.lightning_kept_hands_due(uuid)=ef420b0985b48e20240b7d6a40845821
-- @live-proof: (SELECT position('fn_cash_cluster_front_table' in pg_get_functiondef('public.cash_tables_needing_engine(integer)'::regprocedure)) > 0 AND position('engine_table_leases' in pg_get_functiondef('smarter_private.lightning_kept_hands_due(uuid)'::regprocedure)) > 0)
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.cash_tables_needing_engine(p_min integer DEFAULT 2)
 RETURNS TABLE(table_id uuid, player_count bigint, human_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT ts.table_id,
         count(*) AS player_count,
         count(*) FILTER (WHERE p.is_horse IS NOT TRUE) AS human_count
    FROM table_seats ts
    JOIN tables t ON t.id = ts.table_id
    LEFT JOIN profiles p ON p.id = ts.user_id
   WHERE ts.left_at IS NULL
     AND t.tournament_id IS NULL
     AND t.status IN ('waiting', 'running', 'active')
   GROUP BY ts.table_id
  -- HORSES ARE PLAYERS (Dan 2026-08-27). The old second clause gave a lone
  -- HUMAN an engine and denied one to a lone HORSE. Any occupied table
  -- qualifies now. p_min is kept in the signature but no longer gates.
  -- human_count stays in the result: "needs an engine" and "should be dealing"
  -- remain two different questions.
  HAVING count(*) >= 1
  UNION ALL
  -- THE TABLE A LIGHTNING GAME IS DEALT AT NEEDS ITS ENGINE, SEATED OR NOT (2026-12-30).
  -- Every Lightning hand binds to its game's front table and settles under that table's
  -- engine lease, while its players sit at any table of the game. A front table with no
  -- chair taken used to be missing here, so its engine was retired as idle and the game
  -- it was dealing died with it. It is listed while the game's pool is open, and while a
  -- hand bound to it is still to be settled. It counts one, a table that needs an engine
  -- and is not expected to deal hands of its own.
  SELECT t.id, 1::bigint, 0::bigint
    FROM (SELECT fn_cash_cluster_front_table(o.cluster_id) AS id
            FROM (SELECT DISTINCT ps.cluster_id FROM lightning_pool_session ps WHERE ps.exited_at IS NULL) o
          UNION
          SELECT lh.host_table_id
            FROM lightning_instance li
            JOIN lightning_hand lh ON lh.hand_id = li.hand_id
           WHERE li.state IN ('dealing', 'settling')) h
    JOIN tables t ON t.id = h.id
   WHERE t.tournament_id IS NULL
     AND t.status IN ('waiting', 'running', 'active')
     AND NOT EXISTS (SELECT 1 FROM table_seats ts WHERE ts.table_id = t.id AND ts.left_at IS NULL);
$function$;

CREATE OR REPLACE FUNCTION smarter_private.lightning_kept_hands_due(p_cluster_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  k        record;
  v_now    timestamptz := clock_timestamp();
  v_frozen boolean;
  v_engine boolean;
  v_offer  uuid[] := '{}';
  v_hold   uuid[] := '{}';
  v_over   uuid[] := '{}';
BEGIN
  FOR k IN
    SELECT u.hand_id, u.offers, u.offered_at, u.refused_at, u.kept_at, u.host_table_id, li.id AS instance_id, li.deadline_at
      FROM smarter_private.lightning_unsettled_hands u
      JOIN public.lightning_hand lh ON lh.hand_id = u.hand_id
      JOIN public.lightning_instance li ON li.id = lh.lightning_instance_id
      JOIN public.cash_games cg ON cg.id = li.cluster_id
     WHERE lh.settled_at IS NULL AND lh.voided_at IS NULL
       AND li.state IN ('dealing', 'settling')
       AND cg.cluster_mode IS DISTINCT FROM 'frozen'
       AND (p_cluster_id IS NULL OR li.cluster_id = p_cluster_id)
     ORDER BY u.kept_at, u.hand_id
  LOOP
    v_frozen := coalesce(v_frozen, public.fn_platform_frozen());
    -- The lease fn_lightning_settle_kept_hand settles under. Without it every ask is refused before it is tried.
    v_engine := EXISTS (SELECT 1 FROM public.engine_table_leases el
                         WHERE el.table_id = k.host_table_id AND el.protocol_version = 2
                           AND el.heartbeat_at >= v_now - make_interval(secs => public.fn_engine_lease_stale_seconds()));
    IF k.refused_at IS NOT NULL
       OR (NOT v_frozen AND k.offers >= 8 AND k.offered_at <= v_now - interval '15 seconds')
       -- No engine came: the players are not held for ever.
       OR (NOT v_frozen AND NOT v_engine
           AND v_now >= GREATEST(k.deadline_at, k.kept_at + interval '15 minutes')) THEN
      v_over := v_over || k.instance_id;
      CONTINUE;
    END IF;
    v_hold := v_hold || k.instance_id;
    -- A frozen platform refuses every chip: the hand waits, and the wait is not counted.
    -- Nor is a wait for the host table's engine: nobody can settle the hand, so nobody is asked.
    CONTINUE WHEN v_frozen OR NOT v_engine;
    v_offer := v_offer || k.hand_id;
    IF k.offered_at IS NULL OR k.offered_at <= v_now - interval '10 seconds' THEN
      UPDATE smarter_private.lightning_unsettled_hands u
         SET offers = u.offers + 1, offered_at = v_now
       WHERE u.hand_id IN (SELECT x.hand_id FROM smarter_private.lightning_unsettled_hands x
                            WHERE x.hand_id = k.hand_id AND x.offered_at IS NOT DISTINCT FROM k.offered_at
                              FOR UPDATE SKIP LOCKED);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('offer', to_jsonb(v_offer), 'hold', to_jsonb(v_hold), 'over', to_jsonb(v_over));
END
$function$;

-- As it stands already: only the owner and service_role may call it.
REVOKE ALL ON FUNCTION smarter_private.lightning_kept_hands_due(uuid) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.lightning_kept_hands_due
DO $probe$
BEGIN
  PERFORM smarter_private.lightning_kept_hands_due(NULL);
  PERFORM count(*) FROM public.cash_tables_needing_engine(2);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
