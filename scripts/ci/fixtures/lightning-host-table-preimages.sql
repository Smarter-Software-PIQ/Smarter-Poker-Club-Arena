-- Production's installed bodies, read 2026-12-30 (md5 cash_tables_needing_engine 1cbddfd86a63f3d78dc45b854858adde,
-- fn_cash_cluster_front_table bba02d8d999ba6c0bee0092054064b94).
CREATE OR REPLACE FUNCTION public.fn_cash_cluster_front_table(p_game_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(
    -- The Cluster's Main 1, on the index that already exists for it.
    (SELECT t.id FROM public.tables t
      WHERE t.cluster_id = p_game_id AND t.role = 'main' AND t.main_index = 1
        AND t.lifecycle <> 'closed' AND coalesce(t.is_deleted, false) = false
      ORDER BY t.created_at, t.id LIMIT 1),
    -- Otherwise its oldest live table that is not breaking. A breaking table
    -- refuses every player it is sent (TABLE_CLOSING), so it must not be what
    -- the controller keys its eligible-horse map on.
    (SELECT t.id FROM public.tables t
      WHERE t.cluster_id = p_game_id
        AND t.lifecycle NOT IN ('closed', 'breaking') AND coalesce(t.is_deleted, false) = false
      ORDER BY t.created_at, t.id LIMIT 1),
    -- And only if every table it has is breaking, the oldest of those: a game
    -- that still exists is better represented by a closing table than by
    -- nothing at all.
    (SELECT t.id FROM public.tables t
      WHERE t.cluster_id = p_game_id
        AND t.lifecycle <> 'closed' AND coalesce(t.is_deleted, false) = false
      ORDER BY t.created_at, t.id LIMIT 1));
$function$;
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
  HAVING count(*) >= 1;
$function$;
