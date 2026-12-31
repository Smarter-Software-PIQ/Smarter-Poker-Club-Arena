-- 20261231043504_a_short_event_is_late_only_once_its_refund_is.sql
--
-- A SHORT EVENT IS LATE ONLY ONCE ITS REFUND IS (2026-12-31)
--
-- Since #15236 the engine settles a standalone club's short event by itself: 30
-- minutes past its start, still short, with no horse in the club to fill it, it
-- is cancelled and every entry refunded. The owner was still paged at 15
-- minutes ("Tournament Did Not Start ... it has 2 of the 3 players it needs"),
-- about an event waiting exactly as designed, and an event that filled at 20
-- minutes and started at once was reported as a late start.
--
-- fn_ca_tournament_demand_start already answers "when was this event really
-- due" for an event held for a person, and all four readings ask it:
-- fn_tournament_metrics (TournamentNeverStarted), ca_owner_alert_subject (what
-- the page names), fn_tournament_launch_lateness_metrics (MttStartedLate) and
-- fn_ca_launch_health. So the rule is written once, there. For a scheduled event
-- of a club outside any union, with no horse among its members:
--   - filled: due when the last player it needed entered;
--   - short, somebody entered, nobody seated: due at the refund, 30 minutes on.
-- TournamentNeverStarted therefore pages from 45 minutes, which is a refund
-- that did not happen. A launch stuck with players already seated, an event
-- nobody entered, a union's event, the Diamond Arena's and any club with a horse
-- read exactly as before.
--
-- Read only: the function returns a time and writes nothing.
--
-- Regression: tests/unit/aShortEventIsLateOnlyOnceItsRefundIs.pg.test.ts.
--
-- @replaces-md5: public.fn_ca_tournament_demand_start(uuid,timestamptz)=17dbce58d0853f350eab9f82d526aae6
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_tournament_demand_start(uuid,timestamptz)'::regprocedure)) = 'ac3b906d27f3cf9163bdc99d301fa8e5'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_tournament_demand_start(uuid,timestamptz)'::regprocedure)) <> '17dbce58d0853f350eab9f82d526aae6' THEN
    RAISE EXCEPTION 'fn_ca_tournament_demand_start is not the pinned text';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_ca_tournament_demand_start(p_tournament_id uuid, p_start_time timestamp with time zone)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT GREATEST(
           p_start_time,
           COALESCE((SELECT LEAST(COALESCE(h.released_at, h.hold_until), h.hold_until)
                       FROM public.tournament_demand_holds h
                      WHERE h.tournament_id = p_tournament_id
                        AND h.start_time = p_start_time), p_start_time),
           -- A STANDALONE CLUB'S SHORT EVENT WAITS FOR PEOPLE (20261231043504).
           -- No horse can fill it, so it is due when its last needed player
           -- entered, or, still short with nobody seated, when the engine
           -- refunds everyone (30 minutes, EMPTY_PAST_START_CANCEL_AFTER_MS).
           COALESCE((
             SELECT CASE
                      WHEN r.entered >= e.field THEN r.filled_at
                      WHEN r.entered >= 1 AND NOT r.seated THEN e.start_time + interval '30 minutes'
                    END
               FROM (SELECT t.id, t.club_id, t.start_time,
                            GREATEST(CASE t.format_contract WHEN 'mtt-v2' THEN 3 ELSE 2 END,
                                     COALESCE(NULLIF(t.min_players, 0), 3)) AS field
                       FROM public.tournaments t
                      WHERE t.id = p_tournament_id AND t.union_id IS NULL
                        AND t.format_contract IN ('mtt-v1', 'mtt-v2')
                        AND t.start_time = p_start_time AND t.start_time < now()) e
              CROSS JOIN LATERAL (
                     SELECT count(*) AS entered,
                            COALESCE(bool_or(tp.status = 'playing'), false) AS seated,
                            (array_agg(tp.registered_at ORDER BY tp.registered_at))[e.field] AS filled_at
                       FROM public.tournament_players tp
                      WHERE tp.tournament_id = e.id) r
              WHERE EXISTS (SELECT 1 FROM public.clubs c
                             WHERE c.id = e.club_id AND c.asset IS DISTINCT FROM 'diamonds')
                AND NOT EXISTS (SELECT 1 FROM public.club_members m
                                  JOIN public.profiles p ON p.id = m.user_id AND p.is_horse
                                 WHERE m.club_id = e.club_id)), p_start_time));
$function$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_tournament_demand_start(uuid,timestamptz)'::regprocedure)) <> 'ac3b906d27f3cf9163bdc99d301fa8e5' THEN
    RAISE EXCEPTION 'fn_ca_tournament_demand_start was not installed as reviewed';
  END IF;
  -- Runs to an answer: an event that does not exist is due when it says it is.
  IF public.fn_ca_tournament_demand_start(gen_random_uuid(), '2026-12-31 00:00Z')
     IS DISTINCT FROM '2026-12-31 00:00Z'::timestamptz THEN
    RAISE EXCEPTION 'fn_ca_tournament_demand_start moved an unknown event';
  END IF;
END $post$;

COMMIT;
