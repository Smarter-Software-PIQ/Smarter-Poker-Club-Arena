-- 20261231054819_the_owner_reads_live_tournament_health.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- On December 30 the Nightly 35K (8dc7e413, 83 tables) was rebuilt in a loop
-- for 40 minutes and the owner heard about it from a player
-- (docs/changelog/2026-12-30-nightly-35k-restart-loop.md). Nothing he could
-- open showed, for one running event, how many of its tables were dealing.
--
-- fn_ca_tournament_live_health answers that in one read, from rows that exist
-- today: every RUNNING tournament the caller may see, its open tables and how
-- many of them recorded a hand inside the window (90 seconds, read in one pass
-- over the last half hour of hands), players left,
-- the level and when it began, the last recorded knockout, the busted players
-- still waiting to be ranked (fn_ca_absent_tournament_players) and one
-- verdict: frozen, slow, break, starting or healthy.
--
-- Measured against the incident (hand_history, 2026-12-31 02:20Z to 03:40Z):
-- before it 89 to 100 of 100 tables recorded a hand in any 90 seconds; during
-- it 0 to 42 of about 85 did, with one reading of 57 of 75. So fewer than
-- half the tables dealing is frozen and fewer than four in five is slow.
--
-- WHO MAY CALL IT. Signed-in accounts only. A platform admin reads every
-- running event; anyone else reads the events of clubs where they are owner,
-- co-owner or admin (is_club_admin) and of unions they own. Everyone else
-- gets no rows. It is a read: STABLE, no writes, no locks beyond a SELECT,
-- one creation and no change to any table, so it needs no maintenance window.

--
-- @live-proof: to_regprocedure('public.fn_ca_tournament_live_health(integer)') IS NOT NULL
-- @live-proof: NOT has_function_privilege('anon', 'public.fn_ca_tournament_live_health(integer)', 'EXECUTE')
-- @live-proof: (SELECT p.provolatile = 's' AND p.prosecdef FROM pg_proc p WHERE p.oid = 'public.fn_ca_tournament_live_health(integer)'::regprocedure)

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_tournament_live_health(p_window_seconds integer DEFAULT 90)
RETURNS TABLE (
  tournament_id uuid,
  tournament_name text,
  club_id uuid,
  club_name text,
  started_at timestamptz,
  tables_total integer,
  tables_dealing integer,
  last_hand_at timestamptz,
  players_left integer,
  current_level integer,
  level_started_at timestamptz,
  on_break boolean,
  break_ends_at timestamptz,
  last_knockout_at timestamptz,
  unranked_busted integer,
  oldest_unranked_minutes numeric,
  health text,
  health_reason text,
  window_seconds integer,
  read_at timestamptz
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
  WITH caller AS (
    SELECT auth.uid() AS uid,
           public.fn_is_platform_admin() AS platform_admin,
           GREATEST(30, LEAST(COALESCE(p_window_seconds, 90), 600)) AS secs,
           -- A declared maintenance break stops every table on purpose.
           public.fn_ca_engine_live_minutes(now() - interval '2 minutes', now()) < 1.5 AS maintenance
  ),
  live AS (
    SELECT t.id, t.name, t.club_id, t.started_at, t.start_time, t.current_level,
           t.level_started_at, t.break_ends_at,
           (t.on_break IS TRUE
            OR COALESCE(t.break_ends_at > now(), false)
            OR COALESCE(t.addon_from_start IS NOT TRUE
                        AND t.addon_period_started_at <= now()
                        AND t.addon_period_ends_at > now(), false)) AS on_break,
           c.secs, c.maintenance
      FROM public.tournaments t
     CROSS JOIN caller c
     WHERE t.status = 'RUNNING'
       AND c.uid IS NOT NULL
       AND (c.platform_admin
            OR public.is_club_admin(t.club_id)
            OR EXISTS (SELECT 1 FROM public.unions u
                        WHERE u.id = t.union_id AND u.owner_id = c.uid))
  ),
  hands AS (
    -- One pass over the last half hour of the listed events' hands, on
    -- idx_hand_history_tournament_created. Never one scan per event.
    SELECT h.tournament_id,
           count(DISTINCT h.table_id) FILTER (
             WHERE h.created_at > now() - make_interval(secs => l.secs))::integer AS tables_dealing,
           max(h.created_at) AS last_hand_at
      FROM live l
      JOIN public.hand_history h ON h.tournament_id = l.id
     WHERE h.created_at > now() - interval '30 minutes'
     GROUP BY h.tournament_id
  ),
  facts AS (
    SELECT l.*,
           (SELECT cl.name FROM public.clubs cl WHERE cl.id = l.club_id) AS club_name,
           (SELECT count(*)::integer FROM public.tables tb
             WHERE tb.tournament_id = l.id
               AND tb.status <> 'closed'
               AND tb.is_deleted IS NOT TRUE) AS tables_total,
           COALESCE(hd.tables_dealing, 0) AS tables_dealing,
           hd.last_hand_at,
           (SELECT count(*)::integer FROM public.tournament_players p
             WHERE p.tournament_id = l.id
               AND p.status IN ('playing', 'registered')) AS players_in,
           (SELECT max(p.eliminated_at) FROM public.tournament_players p
             WHERE p.tournament_id = l.id
               AND p.status = 'eliminated') AS last_knockout_at,
           COALESCE(a.absent_players, 0)::integer AS unranked_busted,
           a.oldest_absence_minutes AS oldest_unranked_minutes
      FROM live l
      LEFT JOIN hands hd ON hd.tournament_id = l.id
      LEFT JOIN public.fn_ca_absent_tournament_players(1) a ON a.tournament_id = l.id
  ),
  judged AS (
    SELECT f.*,
           GREATEST(0, f.players_in - f.unranked_busted) AS players_left,
           -- With no hand in the half hour read, quiet is counted from the
           -- start, and never from further back than that half hour.
           extract(epoch FROM (now() - COALESCE(
             f.last_hand_at,
             GREATEST(f.started_at, f.start_time, now() - interval '30 minutes')))) AS secs_quiet,
           -- A long hand at the last few tables is not a stopped event.
           CASE WHEN f.tables_total >= 4 THEN f.secs ELSE f.secs * 2 END AS quiet_limit
      FROM facts f
  ),
  verdict AS (
    SELECT j.*,
           CASE
             WHEN j.maintenance OR j.on_break THEN 'break'
             WHEN j.last_hand_at IS NULL
                  AND COALESCE(GREATEST(j.started_at, j.start_time), now()) > now() - interval '3 minutes'
               THEN 'starting'
             WHEN j.tables_total > 0 AND j.players_left > 1
                  AND j.tables_dealing = 0 AND j.secs_quiet > j.quiet_limit THEN 'frozen'
             WHEN j.tables_total >= 4 AND j.tables_dealing * 2 < j.tables_total THEN 'frozen'
             WHEN j.unranked_busted > 0 AND COALESCE(j.oldest_unranked_minutes, 0) >= 3 THEN 'frozen'
             WHEN j.tables_total >= 4 AND j.tables_dealing * 5 < j.tables_total * 4 THEN 'slow'
             WHEN j.unranked_busted > 0 THEN 'slow'
             ELSE 'healthy'
           END AS health
      FROM judged j
  )
  SELECT v.id, v.name, v.club_id, v.club_name, v.started_at,
         v.tables_total, v.tables_dealing, v.last_hand_at, v.players_left,
         v.current_level, v.level_started_at, v.on_break, v.break_ends_at,
         v.last_knockout_at, v.unranked_busted, v.oldest_unranked_minutes,
         v.health,
         CASE
           WHEN v.maintenance THEN 'Maintenance Break'
           WHEN v.health = 'break' THEN 'On Break'
           WHEN v.health = 'starting' THEN 'Starting'
           WHEN v.health = 'healthy' THEN 'Dealing Normally'
           WHEN v.tables_dealing = 0 AND v.secs_quiet > v.quiet_limit AND v.last_hand_at IS NULL
             THEN 'No Table Has Dealt A Hand For At Least '
                  || round(v.secs_quiet / 60.0) || ' Minutes'
           WHEN v.tables_dealing = 0 AND v.secs_quiet > v.quiet_limit
             THEN 'No Table Has Dealt A Hand For ' || round(v.secs_quiet / 60.0, 1) || ' Minutes'
           WHEN v.tables_total >= 4 AND v.tables_dealing * 5 < v.tables_total * 4
             THEN 'Only ' || v.tables_dealing || ' Of ' || v.tables_total
                  || ' Tables Dealt A Hand In The Last ' || v.secs || ' Seconds'
           WHEN v.unranked_busted = 1
             THEN '1 Busted Player Has Waited ' || COALESCE(v.oldest_unranked_minutes, 0)
                  || ' Minutes To Be Ranked'
           ELSE v.unranked_busted || ' Busted Players Have Waited '
                || COALESCE(v.oldest_unranked_minutes, 0) || ' Minutes To Be Ranked'
         END,
         v.secs, now()
    FROM verdict v
   ORDER BY CASE v.health WHEN 'frozen' THEN 0 WHEN 'slow' THEN 1 WHEN 'break' THEN 2
                          WHEN 'starting' THEN 3 ELSE 4 END,
            v.tables_total DESC, v.name
$fn$;

COMMENT ON FUNCTION public.fn_ca_tournament_live_health(integer) IS
  'Owner and admin read of every RUNNING tournament they manage: tables open and dealing inside the window, players left, level, last knockout, busted players waiting to be ranked, and one verdict (frozen, slow, break, starting, healthy). Read only. Added after the Nightly 35K restart loop of 2026-12-30.';

REVOKE ALL ON FUNCTION public.fn_ca_tournament_live_health(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_live_health(integer) TO authenticated, service_role;

COMMIT;
