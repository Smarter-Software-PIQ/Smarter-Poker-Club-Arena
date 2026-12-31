-- 20261231041637_a_short_event_says_what_it_needs.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A SHORT EVENT SAYS WHAT IT NEEDS (2026-12-30)
--
-- On December 30 a standalone club's tournament sat one player short for hours
-- and nobody in it was told why, or what would happen to their buy-in. The
-- engine now refunds such an event thirty minutes past its start
-- (server/src/tournament/emptyPastStartEvent.ts, shouldRefundUnfillableShortEvent);
-- this read lets the tournament screen say so.
--
-- From ten minutes before the scheduled start, for a registration-first event
-- still short of its field, it returns one row: how many more players it needs,
-- and when everyone is refunded if it stays short (NULL when that rule does not
-- apply or cannot be known). No row means there is nothing to say. It never
-- says why a refund time is missing, and it answers only a caller who may
-- already read the event's roster.
--
-- The conditions are the engine's own: the field size is the launch's
-- (TournamentManagerBase requiredField), the pool is clubMemberIdsForScope's
-- (every club_members row of the host club, or of every club of the union).
-- The Diamond Arena's pool also draws on clubs named only in engine code, so
-- its answer here is always "not known".
--
-- Read only. New function; nothing is replaced and no table is locked.
--
-- Regression: tests/unit/aShortEventSaysWhatItNeeds.pg.test.ts on real PostgreSQL.
--
-- @live-proof: to_regprocedure('public.fn_ca_short_event_notice(uuid)') IS NOT NULL AND NOT has_function_privilege('anon', 'public.fn_ca_short_event_notice(uuid)', 'EXECUTE')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF to_regprocedure('public.fn_ca_short_event_notice(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'fn_ca_short_event_notice already exists';
  END IF;
END $pre$;

CREATE FUNCTION public.fn_ca_short_event_notice(p_tournament_id uuid)
RETURNS TABLE (players_needed integer, refund_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT (e.launch_field - r.entered)::integer,
         CASE
           WHEN r.entered >= 1
            AND r.entered < e.refund_field
            AND NOT r.seated
            AND e.club_id IS NOT NULL
            AND (e.union_id IS NOT NULL OR EXISTS (
                  SELECT 1 FROM public.clubs h
                   WHERE h.id = e.club_id AND h.asset IS DISTINCT FROM 'diamonds'))
            AND NOT EXISTS (
                  SELECT 1
                    FROM public.club_members m
                    JOIN public.profiles p ON p.id = m.user_id AND p.is_horse
                   WHERE m.club_id IN (
                     SELECT e.club_id
                     UNION SELECT c.id FROM public.clubs c WHERE c.union_id = e.union_id
                     UNION SELECT u.club_id FROM public.union_clubs u WHERE u.union_id = e.union_id))
           THEN e.start_time + interval '30 minutes'
         END
    FROM (
      SELECT t.id, t.club_id, t.union_id, t.start_time,
             -- The launch's own floor: three for mtt-v2, two for mtt-v1.
             GREATEST(CASE t.format_contract WHEN 'mtt-v2' THEN 3 ELSE 2 END,
                      COALESCE(NULLIF(t.min_players, 0), 3)) AS launch_field,
             -- The refund rule's own count.
             COALESCE(NULLIF(t.min_players, 0), 3) AS refund_field
        FROM public.tournaments t
       WHERE t.id = p_tournament_id
         AND t.status = 'REGISTERING'
         AND t.format_contract IN ('mtt-v1', 'mtt-v2')
         AND t.prize_pool_finalized IS NOT TRUE
         AND t.start_time <= now() + interval '10 minutes'
    ) e
   CROSS JOIN LATERAL (
      SELECT count(*) AS entered, COALESCE(bool_or(tp.status = 'playing'), false) AS seated
        FROM public.tournament_players tp
       WHERE tp.tournament_id = e.id AND tp.status IN ('registered', 'playing')
    ) r
   WHERE r.entered < e.launch_field
     AND public.fn_ca_can_read_tournament_roster(p_tournament_id)
$function$;

COMMENT ON FUNCTION public.fn_ca_short_event_notice(uuid) IS
  '2026-12-30: for a scheduled event short of its field near or past its start, how many more players it needs and when everyone is refunded if it stays short (NULL when that rule does not apply). No row: nothing to say. Read only.';

REVOKE ALL ON FUNCTION public.fn_ca_short_event_notice(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_short_event_notice(uuid) TO authenticated, service_role;

DO $post$
BEGIN
  IF has_function_privilege('anon', 'public.fn_ca_short_event_notice(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_ca_short_event_notice(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_ca_short_event_notice grants are wrong';
  END IF;
  -- An event that does not exist has nothing to say.
  IF EXISTS (SELECT 1 FROM public.fn_ca_short_event_notice(gen_random_uuid())) THEN
    RAISE EXCEPTION 'fn_ca_short_event_notice answered for no event';
  END IF;
END $post$;

COMMIT;
