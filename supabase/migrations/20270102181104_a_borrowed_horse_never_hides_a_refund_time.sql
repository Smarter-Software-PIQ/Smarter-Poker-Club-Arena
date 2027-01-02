-- 20270102181104_a_borrowed_horse_never_hides_a_refund_time.sql
--
-- A BORROWED HORSE NEVER HIDES A REFUND TIME (2027-01-02)
--
-- The engine refunds a short event thirty minutes past its start when nobody can be sent to fill it. A club outside a union
-- waits for no fleet, so its pool is empty to the engine (clubMemberIdsForScope) and its refund comes on time. This read,
-- which tells the players when that is, still looked for a Horse's member row in the club. A club that had borrowed a Horse
-- even once keeps such a row, so its players were never told a refund time again. The refund itself was never affected.
--
-- Now it asks what the engine asks: for a club outside a union, nothing. Unchanged for a union's event and for a union club.
--
-- Read only. Replaces one function; its grants are restated; no table is locked.
--
-- Regression: tests/unit/aShortEventSaysWhatItNeeds.pg.test.ts and
-- scripts/ci/borrowed-horses-in-events/cases/15-a-short-event-is-refunded-on-time.sql, both on real PostgreSQL.
--
-- @standalone-clubs: borrowed Horses exist only in a club outside a union.
-- @replaces-md5: public.fn_ca_short_event_notice(uuid) = 8eb0949ce507dfc1571f3eac539b7d71
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_short_event_notice(uuid)'::regprocedure)) = '21ab0fd09f6e4676031fe22a2540e568'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_short_event_notice(uuid)'::regprocedure)) IS DISTINCT FROM '8eb0949ce507dfc1571f3eac539b7d71' THEN
    RAISE EXCEPTION 'fn_ca_short_event_notice is not the body this file was written against';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_ca_short_event_notice(p_tournament_id uuid)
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
            -- A club outside a union waits for no fleet: its Horses are borrowed, and the engine's pool for it is empty.
            AND (e.union_id IS NULL AND EXISTS (
                  SELECT 1 FROM public.clubs h
                   WHERE h.id = e.club_id AND h.union_id IS NULL)
              OR NOT EXISTS (
                  SELECT 1
                    FROM public.club_members m
                    JOIN public.profiles p ON p.id = m.user_id AND p.is_horse
                   WHERE m.club_id IN (
                     SELECT e.club_id
                     UNION SELECT c.id FROM public.clubs c WHERE c.union_id = e.union_id
                     UNION SELECT u.club_id FROM public.union_clubs u WHERE u.union_id = e.union_id)))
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

-- As before: signed-in callers and the engine, never a visitor.
REVOKE ALL ON FUNCTION public.fn_ca_short_event_notice(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_short_event_notice(uuid) TO authenticated, service_role;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_short_event_notice(uuid)'::regprocedure)) IS DISTINCT FROM '21ab0fd09f6e4676031fe22a2540e568' THEN
    RAISE EXCEPTION 'fn_ca_short_event_notice is not the body this file installs';
  END IF;
END $post$;

COMMIT;
