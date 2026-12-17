-- 20261217183659_home_game_delivery_report_emails.sql
-- TIER:    2
-- AFFECTS: public.hg_alert_control(uuid,text,jsonb), report mode only.
-- NEEDS:   public.hg_alert_emails (20261217183142_home_game_alert_fatigue_and_email).
--
-- WHY: urgent Home Game alerts now fall back to email for players with no
-- working push device, but the host's delivery report only counted push, so a
-- player reached by email looked "Unconfirmed". The report gains two counts,
-- emailed and email_failed, per alert batch.
--
-- HOW: the function is edited in place rather than retyped: its installed
-- definition must match the fingerprint read on 2026-12-17, each insertion
-- point must occur exactly once, and the result must contain both counts.
-- Anything else stops the migration with nothing changed.
--
-- Rollback: restore the 2026-12-17 definition (md5 4ff6f2e4ff3d43fe837d876dc09c202f)
-- by removing the em join and the two counts with the same replace() in reverse.
-- @live-proof: position('AS email_failed' IN pg_get_functiondef('public.hg_alert_control(uuid,text,jsonb)'::regprocedure)) > 0
-- @live-proof: md5(pg_get_functiondef('public.hg_alert_control(uuid,text,jsonb)'::regprocedure)) = '5b024ad030ecdeb9b1e2dbb26396441f'
BEGIN;
SET LOCAL lock_timeout='3s';

DO $migration$
DECLARE
  body text := pg_get_functiondef('public.hg_alert_control(uuid,text,jsonb)'::regprocedure);
  join_at constant text := E'      AND o.created_at BETWEEN l.created_at-interval ''1 minute'' AND l.created_at+interval ''1 minute'' LIMIT 1) p ON true\n';
  count_at constant text := E'      count(*) FILTER(WHERE p.status=''failed'' OR (p.id IS NULL AND NOT (n.data ? ''_push''))) AS unconfirmed\n';
BEGIN
  IF to_regclass('public.hg_alert_emails') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_alert_emails is missing';
  END IF;
  IF md5(body) <> '4ff6f2e4ff3d43fe837d876dc09c202f' THEN
    RAISE EXCEPTION 'pre-flight failed: hg_alert_control drifted (md5 %)', md5(body);
  END IF;
  IF (length(body) - length(replace(body, join_at, ''))) / length(join_at) <> 1
     OR (length(body) - length(replace(body, count_at, ''))) / length(count_at) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: insertion points are not unique';
  END IF;
  body := replace(body, join_at, join_at
    || E'    LEFT JOIN public.hg_alert_emails em ON em.notification_id=l.notification_id\n');
  body := replace(body, count_at, rtrim(count_at, E'\n')
    || E',\n      count(*) FILTER(WHERE em.status=''sent'') AS emailed,'
    || E'\n      count(*) FILTER(WHERE em.status=''failed'') AS email_failed\n');
  EXECUTE body;
END $migration$;

DO $check$
DECLARE body text := pg_get_functiondef('public.hg_alert_control(uuid,text,jsonb)'::regprocedure);
BEGIN
  IF position('AS emailed' IN body) = 0 OR position('AS email_failed' IN body) = 0
     OR position('LEFT JOIN public.hg_alert_emails em' IN body) = 0 THEN
    RAISE EXCEPTION 'post-apply assertion failed: delivery report email counts';
  END IF;
END $check$;

-- Function probes (Club Arena law a-migration-proves-its-functions-before-commit):
-- each runs the new body once as the first account found (or none), accepts the
-- function's own refusals for the made-up ids it is given, and is always undone.
-- @probe-for: public.hg_alert_control
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_alert_control(gen_random_uuid(), 'report', '{}'::jsonb);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
