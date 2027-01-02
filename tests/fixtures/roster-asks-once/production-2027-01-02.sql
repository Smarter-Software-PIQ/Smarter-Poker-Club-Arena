-- Production's own text of these two readers, read 2027-01-02 (md5 10482474e480bb8bed582117f53ae6f4 and
-- 7a8eaf7d5d037d56bf7ea331c4890166). Earlier migrations edited them in place, so no file holds them whole.
CREATE OR REPLACE FUNCTION public.fn_club_cashier_members(p_club_id uuid)
 RETURNS TABLE(user_id uuid, role text, role_rank integer, depth integer, chip_balance numeric, name text, username text, player_number text, avatar_url text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_scope text;
BEGIN
  IF v_actor IS NULL OR p_club_id IS NULL THEN RETURN; END IF;
  v_scope := public.fn_club_cashier_scope(p_club_id, v_actor);
  IF v_scope = 'none' THEN RETURN; END IF;
  RETURN QUERY
  WITH RECURSIVE
  edges AS (
    SELECT edge.child, edge.parent
      FROM public.fn_club_active_cashier_edges(p_club_id) edge
  ),
  tree AS (
    SELECT e.child, ARRAY[e.child] AS path, 1 AS depth
      FROM edges e WHERE e.parent = v_actor
    UNION ALL
    SELECT e.child, t.path || e.child, t.depth + 1
      FROM tree t JOIN edges e ON e.parent = t.child
     WHERE NOT (e.child = ANY(t.path)) AND t.depth < 20
  ),
  flat AS (
    SELECT t.child AS uid, min(t.depth)::int AS d FROM tree t GROUP BY t.child
  ),
  scoped AS (
    SELECT cm.user_id AS uid,
           coalesce(cm.role, 'player') AS r,
           coalesce(cm.chip_balance, 0)::numeric AS bal,
           coalesce(f.d, 0) AS d
      FROM public.club_members cm
      LEFT JOIN flat f ON f.uid = cm.user_id
     WHERE cm.club_id = p_club_id
       AND public.fn_cashier_member_is_active(cm.club_id, cm.user_id) AND (cm.user_id = v_actor OR public.fn_ca_listed_player(cm.user_id) OR NOT public.fn_ca_listed_player(v_actor))
       AND (v_scope = 'all' OR f.uid IS NOT NULL OR cm.user_id = v_actor)
  )
  SELECT s.uid, s.r,
         (CASE s.r
           WHEN 'owner' THEN 100 WHEN 'co_owner' THEN 90 WHEN 'admin' THEN 80
           WHEN 'super_agent' THEN 60 WHEN 'agent' THEN 40 WHEN 'sub_agent' THEN 20
           ELSE 0 END)::int,
         s.d, s.bal,
         public.fn_arena_name(pr.alias, pr.username, pr.display_name,
                              pr.first_name, pr.last_name, pr.full_name)::text,
         coalesce(pr.username, '')::text,
         coalesce(pr.player_number, '')::text,
         coalesce(btrim(pr.arena_avatar_url), '')::text
    FROM scoped s
    LEFT JOIN public.profiles pr ON pr.id = s.uid
   ORDER BY s.d ASC,
            (CASE s.r
              WHEN 'owner' THEN 100 WHEN 'co_owner' THEN 90 WHEN 'admin' THEN 80
              WHEN 'super_agent' THEN 60 WHEN 'agent' THEN 40 WHEN 'sub_agent' THEN 20
              ELSE 0 END) DESC,
            lower(public.fn_arena_name(pr.alias, pr.username, pr.display_name,
                                       pr.first_name, pr.last_name, pr.full_name));
END
$function$
;
CREATE OR REPLACE FUNCTION public.fn_club_tournament_stats(p_club_id uuid, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE("userId" uuid, username text, avatar text, "tournamentsPlayed" integer, wins integer, "finalTables" integer, "itmFinishes" integer, "totalPrizes" numeric, roi numeric, "biggestWin" numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
    WITH folded AS MATERIALIZED (
        SELECT * FROM public.fn_club_tournament_leaderboard_folded(p_club_id)
    ), boundary AS (
        SELECT COALESCE(max(folded_before), '-infinity'::timestamptz) AS folded_before FROM folded
    ), live AS (
        -- Everything the fold has not taken, read under the caller's own row
        -- security exactly as the full reader did: unfinished, recently
        -- finished, and every private tournament (whose fold key is NULL).
        -- The two halves of the tail are read as two index ranges joined by
        -- UNION ALL, never as one OR: inside this function the plan is
        -- generic, and an OR against the boundary sub-select made it walk
        -- every tournament of the club (Midway Union: 836,174 rows, 1.2 s).
        -- A fold key is NULL or a timestamp, so the halves are disjoint. The
        -- boundary stays a scalar sub-select so it is computed once and both
        -- columns of the index bound the second range.
        SELECT tp.user_id,
               count(*)::integer AS tournaments_played,
               (count(*) FILTER (WHERE tp.position = 1))::integer AS wins,
               (count(*) FILTER (WHERE tp.position IS NOT NULL AND tp.position <= 9))::integer AS final_tables,
               (count(*) FILTER (WHERE COALESCE(tp.prize, 0) > 0))::integer AS itm_finishes,
               COALESCE(sum(tp.prize), 0)::numeric AS total_prizes,
               sum(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0))::numeric AS total_buy_ins,
               COALESCE(max(tp.prize), 0)::numeric AS biggest_win,
               max(tp.username) AS username
          FROM (
                SELECT u.id, u.buy_in_amount, u.buy_in_fee
                  FROM tournaments u
                 WHERE u.club_id = p_club_id
                   AND (CASE WHEN u.is_private IS TRUE THEN NULL::timestamptz ELSE u.ended_at END) IS NULL
                UNION ALL
                SELECT u.id, u.buy_in_amount, u.buy_in_fee
                  FROM tournaments u
                 WHERE u.club_id = p_club_id
                   AND (CASE WHEN u.is_private IS TRUE THEN NULL::timestamptz ELSE u.ended_at END)
                       >= (SELECT b.folded_before FROM boundary b)
               ) t
          JOIN tournament_players tp ON tp.tournament_id = t.id
         WHERE tp.status IN ('eliminated', 'winner')
         GROUP BY tp.user_id
    ), parts AS (
        SELECT user_id, tournaments_played, wins, final_tables, itm_finishes, total_prizes, total_buy_ins, biggest_win, username
          FROM folded WHERE user_id IS NOT NULL
        UNION ALL
        SELECT user_id, tournaments_played, wins, final_tables, itm_finishes, total_prizes, total_buy_ins, biggest_win, username
          FROM live
    ), totals AS (
        SELECT user_id,
               sum(tournaments_played)::integer AS tournaments_played,
               sum(wins)::integer AS wins,
               sum(final_tables)::integer AS final_tables,
               sum(itm_finishes)::integer AS itm_finishes,
               sum(total_prizes) AS total_prizes,
               sum(total_buy_ins) AS total_buy_ins,
               max(biggest_win) AS biggest_win,
               max(username) AS username
          FROM parts
         GROUP BY user_id
    )
    SELECT
        x.user_id,
        COALESCE(pr.username, x.username)::text,
        pr.arena_avatar_url::text,
        x.tournaments_played,
        x.wins,
        x.final_tables,
        x.itm_finishes,
        x.total_prizes::numeric,
        (CASE WHEN x.total_buy_ins > 0
              THEN ((x.total_prizes - x.total_buy_ins) / x.total_buy_ins) * 100.0
              ELSE 0 END)::numeric,
        x.biggest_win::numeric
    FROM totals x
    JOIN profiles pr ON pr.id = x.user_id WHERE public.fn_ca_listed_player(x.user_id)
    -- user_id breaks ties: without it, two players on equal prizes can swap
    -- between pages and the same row appears twice while another never does.
    ORDER BY 8 DESC, x.user_id
    LIMIT GREATEST(p_limit, 0)
    OFFSET GREATEST(p_offset, 0);
$function$
;
