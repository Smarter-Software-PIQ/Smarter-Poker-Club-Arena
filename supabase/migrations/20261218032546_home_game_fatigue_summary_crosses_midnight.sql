-- 20261218032546_home_game_fatigue_summary_crosses_midnight.sql
-- TIER:    2
-- AFFECTS: public.hg_fatigue_summaries() (body only; signature, owner, grants unchanged).
-- NEEDS:   public.hg_alert_fatigue (20261217183142_home_game_alert_fatigue_and_email).
-- IRREVERSIBLE: no.
--
-- WHY: a Home Game alert that is capped (the player already had six non-urgent
-- pushes that local day) stays in the bell only, and the player is promised one
-- "You Have N More Home Game Updates" summary once the capped alerts have been
-- quiet for 30 minutes. The installed function only counted capped alerts whose
-- local day, in their group's time zone, was TODAY. So an alert capped in the
-- last half hour before a group's midnight was never summarized: before
-- midnight its quiet period had not run, after midnight it was "yesterday's".
-- A player in groups on different zones got a wrong count instead (1 for 2).
-- Found because __tests__/home-game-alerts-postgres.test.mjs failed in CI at
-- 2026-12-18 00:22-00:30 UTC (its UTC group's alert had crossed UTC midnight)
-- and passed on rerun; the same hole at Chicago midnight was hidden in that
-- test by a clamp and an if() that skipped the assertions. Production held 0
-- capped notifications and 0 summaries when this was read (2026-12-18 03:13 UTC),
-- so no player missed a summary and nothing is backfilled.
--
-- HOW: a capped alert is pending until a summary created at or after it covers
-- it, whatever local day it fell on (within the existing 30-hour window). The
-- summary is dated on the player's current local day in the zone of their most
-- recent capped alert, and hg_alert_fatigue's primary key (user_id, day) keeps
-- it to at most one summary per player per local day. Alerts capped after the
-- day's summary roll into the next day's summary rather than being dropped.
-- The installed body is pinned by md5 before it is replaced.
--
-- Rollback: re-run the CREATE OR REPLACE of public.hg_fatigue_summaries from
-- 20261217183142_home_game_alert_fatigue_and_email.sql (md5 27f61e7d43b362494fcf860110ccf23e).
-- @live-proof: md5(pg_get_functiondef('public.hg_fatigue_summaries()'::regprocedure)) = 'b6084e8b619474acbd947a1bc18c44e0'
-- @live-proof: position('f.created_at>=x.created_at' IN pg_get_functiondef('public.hg_fatigue_summaries()'::regprocedure)) > 0
-- @live-proof: position('::date=(now() AT TIME ZONE' IN pg_get_functiondef('public.hg_fatigue_summaries()'::regprocedure)) = 0
BEGIN;
SET LOCAL lock_timeout='3s';

DO $pre$
BEGIN
  IF to_regclass('public.hg_alert_fatigue') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_alert_fatigue is missing';
  END IF;
  IF md5(pg_get_functiondef('public.hg_fatigue_summaries()'::regprocedure))
     IS DISTINCT FROM '27f61e7d43b362494fcf860110ccf23e' THEN
    RAISE EXCEPTION 'pre-flight failed: hg_fatigue_summaries changed since it was read (md5 %)',
      md5(pg_get_functiondef('public.hg_fatigue_summaries()'::regprocedure));
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.hg_fatigue_summaries() RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions AS $$
DECLARE item record; sent_ int:=0;
BEGIN
 FOR item IN
   -- One row per player across every group. A capped alert is pending until a
   -- summary created at or after it covers it, whatever local day it fell on:
   -- an alert capped just before a group's midnight is summarized after
   -- midnight, never dropped (2026-12-18). The summary is dated on the
   -- player's current local day in the zone of their latest capped alert; the
   -- primary key (user_id, day) keeps it to one summary per player per day.
   SELECT x.user_id,
     (array_agg(h.timezone ORDER BY x.created_at DESC,l.created_at DESC))[1] AS zone,
     count(*)::int AS capped
   FROM public.hg_alert_log l JOIN public.notifications x ON x.id=l.notification_id
   JOIN public.commander_home_groups h ON h.id=l.group_id
   WHERE l.created_at>now()-interval '30 hours' AND x.data->>'hg_capped'='true'
     AND NOT EXISTS(SELECT 1 FROM public.hg_alert_fatigue f WHERE f.user_id=x.user_id AND f.created_at>=x.created_at)
   GROUP BY 1
   HAVING max(x.created_at)<now()-interval '30 minutes' OR min(x.created_at)<now()-interval '3 hours'
 LOOP
   INSERT INTO public.hg_alert_fatigue(user_id,day,zone,capped)
     VALUES(item.user_id,(now() AT TIME ZONE item.zone)::date,item.zone,item.capped)
     ON CONFLICT DO NOTHING;
   IF NOT FOUND THEN CONTINUE; END IF;
   INSERT INTO public.notifications(user_id,type,title,message,link,data,read)
   VALUES(item.user_id,'home_game_digest',
     'You Have '||item.capped||' More Home Game Update'||CASE WHEN item.capped=1 THEN '' ELSE 's' END,
     'Open Your Notifications To Catch Up.','/hub/notifications',
     jsonb_build_object('source','home_game_fatigue','count',item.capped,'day',(now() AT TIME ZONE item.zone)::date),false);
   sent_:=sent_+1;
 END LOOP;
 RETURN sent_;
END $$;
REVOKE ALL ON FUNCTION public.hg_fatigue_summaries() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hg_fatigue_summaries() TO service_role;

DO $check$
DECLARE body text := pg_get_functiondef('public.hg_fatigue_summaries()'::regprocedure);
BEGIN
  IF position('f.created_at>=x.created_at' IN body) = 0
     OR position('::date=(now() AT TIME ZONE' IN body) > 0
     OR has_function_privilege('anon','public.hg_fatigue_summaries()','EXECUTE')
     OR has_function_privilege('authenticated','public.hg_fatigue_summaries()','EXECUTE')
     OR NOT has_function_privilege('service_role','public.hg_fatigue_summaries()','EXECUTE') THEN
    RAISE EXCEPTION 'post-apply assertion failed: hg_fatigue_summaries body or grants';
  END IF;
END $check$;

-- Function probe: runs the new body once and is always undone.
-- @probe-for: public.hg_fatigue_summaries
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_fatigue_summaries();
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
