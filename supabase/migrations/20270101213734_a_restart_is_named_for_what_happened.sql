-- 20270101213734_a_restart_is_named_for_what_happened.sql
--
-- A RESTART IS NAMED FOR WHAT HAPPENED (frozen tables lane, 2027-01-01).
--
-- WHAT WAS TRUE. Three alerts shared one headline, "Engine Restart Storm": one
-- restart of the engine, tables being rebuilt again and again, and pages using
-- the retired reload. On 2026-12-30 one restart at 9:27 PM Central was called a
-- storm.
--
-- WHAT THIS CHANGES (words only). Nothing else about the page
-- changes: not which alerts page, when, how often, or to whom.
--   EngineRestartedOutsideTheBreak: "The Engine Restarted", or "The Engine
--     Restarted 3 Times" when the rule counted more than one (its annotation
--     `restarts`; without it, one).
--   ClubArenaEngineKillStorm: the count and the time its detector reports, as
--     "63 Table Restarts In 15 Minutes".
--   TablesAreReloadingThemselves: "Tables Are Reloading Themselves".
-- The bell was kept off the phone by its old title. The three new titles join the
-- same list, fn_is_platform_operational_alert, so they stay off it too.
--
-- Messenger: this file sends nothing.
--
-- @replaces-md5: public.fn_ca_a_real_alert_reaches_the_owner()=186efc1b91136f8d0baafec1d3373459
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) = '471c878dc4c002debed02c657f21885f'
-- @replaces-md5: public.fn_is_platform_operational_alert(text,text,jsonb)=0d39501508fe6031984d9edf2dc5cb84
-- @live-proof: md5(pg_get_functiondef('public.fn_is_platform_operational_alert(text,text,jsonb)'::regprocedure)) = '683ff1986d5dc1c387524eee5e1ea971'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) IS DISTINCT FROM '186efc1b91136f8d0baafec1d3373459'
     OR md5(pg_get_functiondef('public.fn_is_platform_operational_alert(text,text,jsonb)'::regprocedure)) IS DISTINCT FROM '0d39501508fe6031984d9edf2dc5cb84' THEN
    RAISE EXCEPTION 'A_RESTART_IS_NAMED_FOR_WHAT_HAPPENED_20270101: pre-image drift';
  END IF;
END
$pre$;

-- The installed text is changed at two anchors, each there exactly once.
CREATE FUNCTION pg_temp.ca_restart_subst(p_signature regprocedure, p_old text[], p_new text[])
RETURNS void LANGUAGE plpgsql AS $h$
DECLARE
  v_def text := pg_get_functiondef(p_signature);
BEGIN
  FOR i IN 1..array_length(p_old, 1) LOOP
    IF (length(v_def) - length(replace(v_def, p_old[i], ''))) / length(p_old[i]) <> 1 THEN
      RAISE EXCEPTION 'A_RESTART_IS_NAMED_FOR_WHAT_HAPPENED_20270101: anchor % is not there exactly once', i;
    END IF;
    v_def := replace(v_def, p_old[i], p_new[i]);
  END LOOP;
  EXECUTE v_def;
END $h$;

SELECT pg_temp.ca_restart_subst('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure,
  ARRAY[
$o1$               WHEN 'restarts' THEN 'Engine Restart Storm'
$o1$,
$o2$  v_headline := COALESCE(v_headline, v_title);
$o2$],
  ARRAY[
$n1$               -- A_RESTART_IS_NAMED_FOR_WHAT_HAPPENED_20270101: one restart is no storm.
               -- fn_is_platform_operational_alert lists these three by their title.
               WHEN 'restarts' THEN CASE NEW.alertname
                 WHEN 'EngineRestartedOutsideTheBreak' THEN 'The Engine Restarted'
                 WHEN 'TablesAreReloadingThemselves' THEN 'Tables Are Reloading Themselves'
                 ELSE 'Tables Keep Restarting' END
$n1$,
$n2$  -- A number is said only when the detector sent it.
  IF v_kind = 'restarts' THEN
    v_headline := CASE
      WHEN NEW.alertname = 'EngineRestartedOutsideTheBreak'
           AND NEW.payload #>> '{alert,annotations,restarts}' ~ '^([2-9]|[1-9][0-9]{1,3})$'
        THEN format('The Engine Restarted %s Times', NEW.payload #>> '{alert,annotations,restarts}')
      WHEN NEW.alertname = 'ClubArenaEngineKillStorm'
           AND NEW.payload #>> '{original_event,summary}' ~ '^[0-9]{2,6} engine kills in [0-9]{1,4}min'
        THEN regexp_replace(NEW.payload #>> '{original_event,summary}', '^([0-9]+) engine kills in ([0-9]+)min.*$', '\1 Table Restarts In \2 Minutes')
      ELSE v_headline END;
  END IF;
  v_headline := COALESCE(v_headline, v_title);
$n2$]);

-- The bell is kept off the phone by its title, in this list. The old title stays
-- in it for the rows that already carry it.
SELECT pg_temp.ca_restart_subst('public.fn_is_platform_operational_alert(text,text,jsonb)'::regprocedure,
  ARRAY[$o3$'Money Check Failed','Engine Restart Storm',$o3$],
  ARRAY[$n3$'Money Check Failed','Engine Restart Storm','The Engine Restarted','Tables Keep Restarting','Tables Are Reloading Themselves',$n3$]);

-- Run once on the tables as they stand, and undone.
-- @probe-for: public.fn_is_platform_operational_alert
DO $probe$
BEGIN
  IF NOT public.fn_is_platform_operational_alert('system', 'The Engine Restarted', '{}') THEN
    RAISE EXCEPTION 'A_RESTART_IS_NAMED_FOR_WHAT_HAPPENED_20270101: the new title is not on the list';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) IS DISTINCT FROM '471c878dc4c002debed02c657f21885f'
     OR md5(pg_get_functiondef('public.fn_is_platform_operational_alert(text,text,jsonb)'::regprocedure)) IS DISTINCT FROM '683ff1986d5dc1c387524eee5e1ea971' THEN
    RAISE EXCEPTION 'A_RESTART_IS_NAMED_FOR_WHAT_HAPPENED_20270101: post-image drift';
  END IF;
END
$post$;

COMMIT;
