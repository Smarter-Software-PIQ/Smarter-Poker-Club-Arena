-- 20261210133715_runtime_settings_publish_keeps_the_retirement_pace_pinned.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: (strpos(pg_get_functiondef('public.fn_ca_engine_runtime_settings_publish(jsonb,text,text)'::regprocedure), 'RUNTIME_SETTING_PINNED') > 0 AND (public.fn_ca_engine_runtime_settings_current() #>> '{settings,horseAdaptiveJournal.minRetirementPassGapMs}')::numeric >= 1800000 AND NOT has_function_privilege('anon', 'public.fn_ca_engine_runtime_settings_publish(jsonb,text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_engine_runtime_settings_publish(jsonb,text,text)', 'EXECUTE'))
-- periodic-work: none. No cron job, trigger or loop is added; the check runs only inside a publish.
--
-- WHY (cost and capacity review, 2026-12-08). The horse journal retirement
-- pace, live setting horseAdaptiveJournal.minRetirementPassGapMs (built
-- 2026-12-07, PR #12891), only works while the published runtime settings
-- version carries it. A version is a whole replacement: a key left out falls
-- back to its compiled default (1000 ms, the old one-second pace). The review
-- found the setting absent from the active version, and the version history
-- shows how a key drops without anyone choosing to drop it: version 25 was a
-- rollback to version 23 and silently removed the key version 24 had added.
-- The setting was published as version 27 on 2026-12-10 (01:35 Chicago,
-- 30 minutes, 1800000 ms) and the serving engine a12559230a06 adopted it.
--
-- WHAT THIS CHANGES. public.fn_ca_engine_runtime_settings_publish (and so
-- fn_ca_engine_runtime_settings_rollback, which publishes through it) refuses
-- a version that leaves out a PINNED key the active version carries, with
-- RUNTIME_SETTING_PINNED naming the key and the two ways forward:
--   - publish the key again (any registered value; 1000 turns the pace off), or
--   - say "unpin <key>" in the note, a deliberate, recorded removal.
-- The pinned list is one key today. Nothing else about publishing changes:
-- same signature, grants, shape refusal, note and actor rules, one-publisher
-- advisory lock, dense versions. The check reads one row (the active
-- version) after the lock, so it cannot race another publisher.
--
-- WHAT IT DOES NOT CHANGE: the engine, any setting's value, any hand, seat,
-- wallet or player-visible path. Horses are treated as players everywhere
-- (CLAUDE.md 10.5); this only decides whether a settings version is accepted.
--
-- UNDO: re-run the CREATE OR REPLACE of fn_ca_engine_runtime_settings_publish
-- whose md5 is pinned below (production body before this file; it is the
-- function as installed by the runtime settings migration of 2026-11-19).
--
-- Law test: server/src/services/horseAdaptiveJournal/theRetirementPaceStaysPublished.law.test.ts

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_engine_runtime_settings_publish(jsonb,text,text)'::regprocedure))
     IS DISTINCT FROM '7fbc211cf3b929545bac92b3c4517a6e' THEN
    RAISE EXCEPTION 'RUNTIME_SETTINGS_PUBLISH_PREIMAGE_DRIFT: fn_ca_engine_runtime_settings_publish is not the pinned preimage';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.fn_ca_engine_runtime_settings_publish(p_settings jsonb, p_note text, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_refusal text := public.fn_ca_engine_runtime_settings_shape_refusal(p_settings);
  v_version bigint;
  -- A pinned key cannot leave the live version by accident (2026-12-10).
  c_pinned constant text[] := ARRAY['horseAdaptiveJournal.minRetirementPassGapMs'];
  v_active jsonb;
  v_key text;
BEGIN
  IF v_refusal IS NOT NULL THEN
    RAISE EXCEPTION '%', v_refusal;
  END IF;
  IF p_note IS NULL OR length(btrim(p_note)) NOT BETWEEN 3 AND 2000 THEN
    RAISE EXCEPTION 'a note of 3 to 2000 characters says why';
  END IF;
  IF p_actor IS NULL OR length(btrim(p_actor)) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'an actor is required';
  END IF;
  -- one publisher at a time: versions are dense and strictly increasing
  PERFORM pg_advisory_xact_lock(hashtext('ca_engine_runtime_settings_publish'));
  SELECT v.settings INTO v_active
    FROM public.ca_engine_runtime_settings_active a
    JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version
   WHERE a.singleton;
  FOREACH v_key IN ARRAY c_pinned LOOP
    IF v_active ? v_key AND NOT p_settings ? v_key AND strpos(p_note, 'unpin ' || v_key) = 0 THEN
      RAISE EXCEPTION 'RUNTIME_SETTING_PINNED: % is live at % and this version leaves it out. Publish the key again (any registered value) or write "unpin %" in the note to remove it on purpose.',
        v_key, v_active ->> v_key, v_key;
    END IF;
  END LOOP;
  SELECT coalesce(max(version), 0) + 1 INTO v_version FROM public.ca_engine_runtime_settings_versions;
  INSERT INTO public.ca_engine_runtime_settings_versions (version, settings, note, actor)
  VALUES (v_version, p_settings, btrim(p_note), btrim(p_actor));
  INSERT INTO public.ca_engine_runtime_settings_active AS a (singleton, version, activated_at, actor)
  VALUES (true, v_version, now(), btrim(p_actor))
  ON CONFLICT (singleton) DO UPDATE
    SET version = excluded.version, activated_at = excluded.activated_at, actor = excluded.actor;
  RETURN jsonb_build_object('version', v_version, 'settings', p_settings);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_engine_runtime_settings_publish(jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_runtime_settings_publish(jsonb, text, text) TO service_role;

-- @probe-for: public.fn_ca_engine_runtime_settings_publish
-- Rolled back: a version without the pinned key is refused while the live one
-- carries it; the same version with the key, and one that says "unpin", pass.
DO $probe$
DECLARE
  k constant text := 'horseAdaptiveJournal.minRetirementPassGapMs';
  v_live jsonb;
  v_refused boolean := false;
BEGIN
  SELECT v.settings INTO v_live
    FROM public.ca_engine_runtime_settings_active a
    JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version
   WHERE a.singleton;
  IF v_live ? k THEN
    BEGIN
      PERFORM public.fn_ca_engine_runtime_settings_publish(v_live - k, 'probe: drops the pinned key', 'migration probe');
    EXCEPTION WHEN raise_exception THEN
      v_refused := SQLERRM LIKE 'RUNTIME_SETTING_PINNED:%';
    END;
    IF NOT v_refused THEN
      RAISE EXCEPTION 'PIN_PROBE: a version without % was not refused', k;
    END IF;
    PERFORM public.fn_ca_engine_runtime_settings_publish(v_live, 'probe: keeps the pinned key', 'migration probe');
    PERFORM public.fn_ca_engine_runtime_settings_publish(v_live - k, 'probe: unpin ' || k, 'migration probe');
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- Declare the post-image, so a later migration that pins this body knows it.
DO $post_images$
BEGIN
 IF md5(pg_get_functiondef('public.fn_ca_engine_runtime_settings_publish(jsonb,text,text)'::regprocedure)) IS DISTINCT FROM '46479aeadd510fd95d9fe36e10c1e4c0' THEN
  RAISE EXCEPTION 'Post-image differs for public.fn_ca_engine_runtime_settings_publish(jsonb,text,text)'; END IF;
END $post_images$;

COMMIT;
