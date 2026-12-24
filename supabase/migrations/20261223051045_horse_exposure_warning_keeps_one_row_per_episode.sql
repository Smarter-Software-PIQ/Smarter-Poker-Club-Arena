-- 20261223051045_horse_exposure_warning_keeps_one_row_per_episode.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- ONE HORSE EXPOSURE EPISODE IS ONE ALERT ROW
--
-- PersonBeatsHorsesBeyondTwoSE is meant to open one row per person and game per
-- episode; a repeat run only bumps it. That held for a person's first episode
-- and never for a later one. The key of the first episode is
-- exposure:<game>:<user>. Once that row is resolved, step 4 adds the run's own
-- minute to the key, and because the first row stays resolved for ever it did
-- so again on every hourly run of the second episode: a new key, a new row.
-- Production, 2026-12-21 22:46 to 2026-12-23 04:46 UTC: 31 firing rows
-- (462195 to 463047) for one person in one game, most with identical figures.
--
-- FIX: while a row for that person and game is firing, the run uses that row's
-- own key. Only a run that finds none open makes a new key. The oldest open row
-- is chosen, so the 31 rows already open collapse onto 462195. They all resolve
-- together when the episode ends, as before.
--
-- NOT CHANGED: what fires, the windows, the figures, the payload, the severity,
-- the resolve step, the settings, the owner, the grants and the schedule. No
-- table is altered or locked and no row is written by this migration.
-- Native proof: scripts/ci/test-a-person-beating-the-horses-reaches-production-alerts.py
--
-- @replaces-md5: public.fn_ca_horse_exposure_watch(timestamp with time zone, boolean)=9c99b7622c726fd4b88803b368f83c92
-- @probe-exempt: public.fn_ca_horse_exposure_watch scans 60 days of hand_history and writes run and alert rows; verified by exact pre-image and post-image MD5 and by its native proof
-- @rehearsal-schema-only-exempt: one exact guarded text substitution to an existing production function (pre-image and post-image MD5 verified)
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_horse_exposure_watch(timestamp with time zone, boolean)'::regprocedure)) = '10e16fa9e5519128e771d2b2ee5f8602'
--
-- ROLLBACK (a new migration, one BEGIN/COMMIT): the same substitution reversed,
--   restoring md5 9c99b7622c726fd4b88803b368f83c92.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $one_row$
DECLARE
  c_fn constant regprocedure := 'public.fn_ca_horse_exposure_watch(timestamp with time zone, boolean)'::regprocedure;
  c_pre constant text := '9c99b7622c726fd4b88803b368f83c92';
  c_post constant text := '10e16fa9e5519128e771d2b2ee5f8602';
  c_old constant text := $old$    v_key := 'exposure:' || (v_f->>'game') || ':' || (v_f->>'user_id');
    IF EXISTS (SELECT 1 FROM public.operational_alert_events
                WHERE source = c_source AND event_key = v_key AND status <> 'firing') THEN
      v_key := v_key || ':' || to_char(p_at AT TIME ZONE c_tz, 'YYYYMMDDHH24MI');
    END IF;
$old$;
  c_new constant text := $new$    -- The open episode keeps its own key: a key is made only when none is open (2026-12-23).
    SELECT e.event_key INTO v_key FROM public.operational_alert_events e
     WHERE e.source = c_source AND e.alertname = c_alert AND e.status = 'firing'
       AND e.payload->>'user_id' = v_f->>'user_id' AND e.payload->>'game' = v_f->>'game'
     ORDER BY e.id LIMIT 1;
    IF v_key IS NULL THEN
      v_key := 'exposure:' || (v_f->>'game') || ':' || (v_f->>'user_id');
      IF EXISTS (SELECT 1 FROM public.operational_alert_events
                  WHERE source = c_source AND event_key = v_key) THEN
        v_key := v_key || ':' || to_char(p_at AT TIME ZONE c_tz, 'YYYYMMDDHH24MI');
      END IF;
    END IF;
$new$;
  v_def text := pg_get_functiondef(c_fn);
BEGIN
  IF md5(v_def) IS DISTINCT FROM c_pre THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_horse_exposure_watch: got %, expected %', md5(v_def), c_pre
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_old, ''))) IS DISTINCT FROM length(c_old) THEN
    RAISE EXCEPTION 'fn_ca_horse_exposure_watch does not carry the key step exactly once'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM c_post THEN
    RAISE EXCEPTION 'fn_ca_horse_exposure_watch is not the reviewed body: got %', md5(pg_get_functiondef(c_fn))
      USING ERRCODE = '55000';
  END IF;
END
$one_row$;

COMMIT;
