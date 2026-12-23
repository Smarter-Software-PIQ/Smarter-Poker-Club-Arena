-- Phase 5 Engine-Alert Episode/Fingerprint Twin Closure, Owner Notification Data Parity,
-- and Odd-Minute pg_cron Startup-Timeout De-Collision (2026-12-23):
--   1. DB-P5-1: public.engine_alerts is an append-only bigserial event table where a
--      firing episode row (e.g. event_key = '3350') and its later resolved row (e.g.
--      event_key = '3353') carry distinct event_key integers while sharing
--      payload.original_event.labels.engine_alert_episode_id and/or
--      payload.original_event.fingerprint. Previously, BOTH triggers
--      a0_operational_alert_mirror_classify and
--      b_operational_alert_resolved_twin_closes_firing omitted 'engine-alerts-backfill'
--      and 'engine-alerts-updates' from their WHEN filter and functions, stranding
--      1,748 historical firing rows in public.operational_alert_events (including all
--      379 ClubArenaEngineKillStorm rows and 33 owner notification cards) even after
--      their resolved twins arrived. Adds engine-alerts episode_id + fingerprint twin
--      classification and closure to both triggers/functions and reconciles existing
--      stranded rows under a bounded wall-clock guard.
--   2. DB-P5-2: public.fn_ca_a_real_alert_reaches_the_owner() previously passed
--      v_action_url into fn_raise_notification without including 'action_url' and
--      'alert_source' inside notifications.data JSONB. Populates data.action_url and
--      data.alert_source for complete parity with fn_raise_operational_notification
--      and World Hub enrichOperationalResolution.
--   3. DB-P5-3: Live cron.job_run_details recorded repeated 'job startup timeout'
--      failures on odd minutes (:01, :11, :15, :21, :27, :31, :41, :51) where 13
--      every-minute (* * * * *) jobs, 8 odd-minute (1-59/2) jobs, 4 (1-59/5) jobs, and
--      3 identical (1-56/5) jobs piled 28+ concurrent startups onto cron.max_running_jobs
--      (32) while even minutes (0-58/2) carried only 2 two-minute jobs and (0-55/5)
--      carried 0 five-minute jobs. Rebalances 3 two-minute jobs to 0-58/2 and 4
--      five-minute jobs across 0-55/5, 2-57/5, and 3-58/5 via cron.alter_job without
--      changing active job count (207).
-- @live-proof: (strpos(pg_get_functiondef('public.fn_operational_alert_resolved_twin_closes_firing()'::regprocedure), 'engine_alert_episode_id') > 0 AND strpos(pg_get_triggerdef((SELECT oid FROM pg_trigger WHERE tgrelid = 'public.operational_alert_events'::regclass AND tgname = 'b_operational_alert_resolved_twin_closes_firing')), 'engine-alerts-backfill') > 0)
-- @live-proof: (strpos(pg_get_functiondef('public.fn_operational_alert_mirror_classify()'::regprocedure), 'engine_alert_resolution_receipt_of_captured_firing') > 0 AND strpos(pg_get_triggerdef((SELECT oid FROM pg_trigger WHERE tgrelid = 'public.operational_alert_events'::regclass AND tgname = 'a0_operational_alert_mirror_classify')), 'engine-alerts-backfill') > 0)
-- @live-proof: (strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), '''action_url'', v_action_url') > 0 AND strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), '''alert_source'', NEW.source') > 0 AND NOT has_function_privilege('anon', 'public.fn_ca_a_real_alert_reaches_the_owner()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_a_real_alert_reaches_the_owner()', 'EXECUTE'))
-- @live-proof: (NOT EXISTS (SELECT 1 FROM public.operational_alert_events f WHERE f.source IN ('engine-alerts-backfill', 'engine-alerts-updates') AND f.alertname = 'ClubArenaEngineKillStorm' AND f.status = 'firing' AND EXISTS (SELECT 1 FROM public.operational_alert_events r WHERE r.source IN ('engine-alerts-backfill', 'engine-alerts-updates') AND r.status = 'resolved' AND r.alertname = f.alertname AND COALESCE(r.last_received_at, r.received_at) >= f.received_at AND ((NULLIF(btrim(f.payload #>> '{original_event,labels,engine_alert_episode_id}'), '') IS NOT NULL AND r.payload #>> '{original_event,labels,engine_alert_episode_id}' = f.payload #>> '{original_event,labels,engine_alert_episode_id}') OR (NULLIF(btrim(f.payload #>> '{original_event,fingerprint}'), '') IS NOT NULL AND r.payload #>> '{original_event,fingerprint}' = f.payload #>> '{original_event,fingerprint}')))))
-- @live-proof: (EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'sp_prune_hand_state_snapshots_2m' AND schedule = '0-58/2 * * * *' AND active) AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-hand-fact-projection-receipts-retention' AND schedule = '2-57/5 * * * *' AND active) AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'lightning-prime-time-check-5m' AND schedule = '0-55/5 * * * *' AND active))
-- @probe-exempt: public.fn_operational_alert_mirror_classify trigger function exercised and unwound in $probe_phase5_db$ below
-- @probe-exempt: public.fn_operational_alert_resolved_twin_closes_firing trigger function exercised and unwound in $probe_phase5_db$ below
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function exercised and unwound in $probe_phase5_db$ below

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- -----------------------------------------------------------------------------
-- 1. DB-P5-1: Engine-alert episode & fingerprint twin classification & closure
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_operational_alert_mirror_classify()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_prefix text;
  v_aid text;
  v_rule text;
  v_prev_res boolean;
  v_prev_sr integer;
  v_ep_id text;
  v_fp text;
  v_resolved_at timestamptz;
BEGIN
  IF NEW.investigation_status IS DISTINCT FROM 'new' THEN RETURN NEW; END IF;
  IF NEW.source='owner-operational-notifications'
     AND NEW.payload#>>'{original_notification,type}'='financial_incident'
     AND EXISTS(SELECT 1 FROM public.ca_drift_incidents i
       WHERE i.id=CASE WHEN (NEW.payload#>>'{original_notification,data,incident_id}') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
         THEN (NEW.payload#>>'{original_notification,data,incident_id}')::uuid END
         AND i.status='resolved' AND i.closure_basis IS DISTINCT FROM 'aged_out_unverified'
         AND length(btrim(COALESCE(i.root_cause,'')))>=40
         AND NULLIF(btrim(i.resolution),'') IS NOT NULL
         AND i.correction_ref ~* '^(migration[[:space:]]+[^[:space:]]|PR[[:space:]]*#[0-9]|chip_ledger[[:space:]]+[^[:space:]]|correction:[^[:space:]]|(ruling:|verified:|no-change-needed:)[[:space:]]*[^[:space:]])'
         AND CASE WHEN pg_input_is_valid(NEW.payload#>>'{original_notification,created_at}','timestamp with time zone')
           THEN (NEW.payload#>>'{original_notification,created_at}')::timestamptz
             BETWEEN i.detected_at AND i.resolved_at ELSE false END) THEN
    NEW.status:='resolved';NEW.investigation_status:='informational';
    NEW.investigation:=NEW.investigation||jsonb_build_object('rule','original_drift_already_resolved',
      'resolution','Original drift source has an evidence-backed resolution before this notification arrived.');
    RETURN NEW;
  END IF;

  IF NEW.source IN ('financial-alerts-backfill', 'financial-alerts-updates', 'drift-incidents-backfill', 'drift-incidents-updates') THEN
    v_prefix := CASE WHEN NEW.source LIKE 'financial-alerts-%' THEN 'financial-alerts' ELSE 'drift-incidents' END;
    v_aid := split_part(NEW.event_key, ':', 1);
    IF NEW.source = v_prefix || '-updates' AND NEW.status = 'resolved' THEN
      v_rule := 'mirror_resolution_receipt';
    ELSIF NEW.source = v_prefix || '-updates' AND NEW.status = 'firing' THEN
      SELECT bool_or(o.status = 'resolved'), max(public.fn_operational_alert_severity_rank(o.severity))
        INTO v_prev_res, v_prev_sr
        FROM public.operational_alert_events o
       WHERE split_part(o.event_key, ':', 1) = v_aid AND o.source IN (v_prefix || '-backfill', v_prefix || '-updates');
      IF v_prev_sr IS NOT NULL AND NOT coalesce(v_prev_res, false)
         AND public.fn_operational_alert_severity_rank(NEW.severity) <= v_prev_sr THEN
        v_rule := 'mirror_duplicate_of_captured_original';
      END IF;
    ELSIF NEW.source = v_prefix || '-backfill' AND NEW.status = 'resolved' AND NEW.severity = 'info' THEN
      v_rule := 'info_captured_already_resolved';
    END IF;
  ELSIF NEW.source IN ('engine-alerts-backfill', 'engine-alerts-updates') AND NEW.status = 'resolved' THEN
    v_ep_id := NULLIF(btrim(NEW.payload #>> '{original_event,labels,engine_alert_episode_id}'), '');
    v_fp := NULLIF(btrim(NEW.payload #>> '{original_event,fingerprint}'), '');
    v_resolved_at := COALESCE(NEW.last_received_at, NEW.received_at);
    IF EXISTS (
      SELECT 1
        FROM public.operational_alert_events f
       WHERE f.source IN ('engine-alerts-backfill', 'engine-alerts-updates')
         AND f.status = 'firing'
         AND f.alertname = NEW.alertname
         AND (
           (v_ep_id IS NOT NULL AND NULLIF(btrim(f.payload #>> '{original_event,labels,engine_alert_episode_id}'), '') = v_ep_id)
           OR (
             v_fp IS NOT NULL
             AND NULLIF(btrim(f.payload #>> '{original_event,fingerprint}'), '') = v_fp
             AND f.received_at <= v_resolved_at
           )
         )
    ) THEN
      v_rule := 'engine_alert_resolution_receipt_of_captured_firing';
    ELSIF NEW.severity = 'info' THEN
      v_rule := 'info_captured_already_resolved';
    END IF;
  ELSIF NEW.source = 'alertmanager' AND NEW.status = 'resolved' THEN
    IF EXISTS (SELECT 1 FROM public.operational_alert_events f
                WHERE f.source = 'alertmanager' AND f.status = 'firing' AND f.alertname = NEW.alertname
                  AND (f.payload -> 'alert') ->> 'fingerprint' = (NEW.payload -> 'alert') ->> 'fingerprint'
                  AND (NEW.payload -> 'alert') ->> 'fingerprint' <> ''
                  AND f.received_at <= COALESCE(NEW.last_received_at, NEW.received_at)
                  AND (
                    (f.payload -> 'alert') ->> 'startsAt' IS NULL
                    OR (NEW.payload -> 'alert') ->> 'startsAt' IS NULL
                    OR (f.payload -> 'alert') ->> 'startsAt' <= (NEW.payload -> 'alert') ->> 'startsAt'
                  )) THEN
      v_rule := 'alertmanager_resolution_receipt_of_captured_firing';
    END IF;
  END IF;
  IF v_rule IS NOT NULL THEN
    NEW.investigation_status := 'informational';
    NEW.investigation := coalesce(NEW.investigation, '{}'::jsonb) || jsonb_build_object(
      'closed_by', 'alert-quality-rule-2026-10-31', 'rule', v_rule,
      'evidence', 'Classified on arrival: this receipt repeats or resolves an alert the inbox already holds.');
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
    RAISE;
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE TRIGGER a0_operational_alert_mirror_classify
  BEFORE INSERT ON public.operational_alert_events
  FOR EACH ROW
  WHEN (
    NEW.investigation_status = 'new'
    AND NEW.source IN (
      'financial-alerts-backfill',
      'financial-alerts-updates',
      'drift-incidents-backfill',
      'drift-incidents-updates',
      'engine-alerts-backfill',
      'engine-alerts-updates',
      'alertmanager',
      'owner-operational-notifications'
    )
  )
  EXECUTE FUNCTION public.fn_operational_alert_mirror_classify();

CREATE OR REPLACE FUNCTION public.fn_operational_alert_resolved_twin_closes_firing()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_prefix text;
  v_aid text;
  v_target_key text;
  v_resolved_at timestamptz;
  v_ep_id text;
  v_fp text;
  v_starts_at timestamptz;
BEGIN
  IF current_setting('app.in_operational_alert_twin_close', true) = '1' THEN
    RETURN NULL;
  END IF;

  BEGIN
    IF NEW.status IS DISTINCT FROM 'resolved' THEN
      RETURN NULL;
    END IF;

    PERFORM set_config('app.in_operational_alert_twin_close', '1', true);

    IF NEW.source IN ('financial-alerts-updates', 'drift-incidents-updates') THEN
      v_prefix := CASE WHEN NEW.source LIKE 'financial-alerts-%' THEN 'financial-alerts' ELSE 'drift-incidents' END;
      v_aid := split_part(NEW.event_key, ':', 1);
      UPDATE public.operational_alert_events o
         SET investigation_status = 'informational',
             investigation = coalesce(o.investigation, '{}'::jsonb) || jsonb_build_object(
               'closed_by', 'alert-quality-rule-2026-10-31', 'rule', 'resolved_twin_arrived', 'resolved_twin_id', NEW.id,
               'evidence', 'A later receipt of the same alert says it resolved.')
       WHERE o.id IN (SELECT f.id FROM public.operational_alert_events f
                       WHERE f.source IN (v_prefix || '-backfill', v_prefix || '-updates')
                         AND f.alertname = NEW.alertname
                         AND f.status = 'firing'
                         AND (f.event_key = v_aid OR (f.event_key >= v_aid || ':' AND f.event_key < v_aid || ';'))
                         AND split_part(f.event_key, ':', 1) = v_aid
                         AND f.investigation_status = 'new' AND f.id <> NEW.id
                         AND f.severity IS DISTINCT FROM 'critical'
                       FOR UPDATE SKIP LOCKED);
      UPDATE public.operational_alert_events o
         SET status = 'resolved',
             payload = o.payload || jsonb_build_object('resolved_at', COALESCE(NEW.last_received_at, NEW.received_at), 'resolved_by_twin', NEW.id)
       WHERE o.id IN (SELECT f.id FROM public.operational_alert_events f
                       WHERE f.source IN (v_prefix || '-backfill', v_prefix || '-updates')
                         AND f.alertname = NEW.alertname
                         AND f.status = 'firing'
                         AND (f.event_key = v_aid OR (f.event_key >= v_aid || ':' AND f.event_key < v_aid || ';'))
                         AND split_part(f.event_key, ':', 1) = v_aid
                         AND f.id <> NEW.id
                       FOR UPDATE SKIP LOCKED);
    ELSIF NEW.source IN ('engine-alerts-backfill', 'engine-alerts-updates') THEN
      v_resolved_at := COALESCE(NEW.last_received_at, NEW.received_at);
      v_aid := split_part(NEW.event_key, ':', 1);
      v_ep_id := NULLIF(btrim(NEW.payload #>> '{original_event,labels,engine_alert_episode_id}'), '');
      v_fp := NULLIF(btrim(NEW.payload #>> '{original_event,fingerprint}'), '');
      v_starts_at := CASE
        WHEN pg_input_is_valid(COALESCE(NEW.payload #>> '{original_event,starts_at}', ''), 'timestamp with time zone')
        THEN (NEW.payload #>> '{original_event,starts_at}')::timestamptz
      END;

      IF v_ep_id IS NOT NULL OR v_fp IS NOT NULL OR v_aid <> '' THEN
        UPDATE public.operational_alert_events o
           SET investigation_status = CASE
                 WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN 'informational'
                 ELSE o.investigation_status
               END,
               investigation = CASE
                 WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN
                   coalesce(o.investigation, '{}'::jsonb) || jsonb_build_object(
                     'closed_by', 'alert-quality-rule-2026-10-31',
                     'rule', 'resolved_twin_arrived',
                     'resolved_twin_id', NEW.id,
                     'evidence', 'Engine alerts recorded a resolved notice for this episode or fingerprint.'
                   )
                 ELSE o.investigation
               END,
               status = 'resolved',
               payload = o.payload || jsonb_build_object('resolved_at', v_resolved_at, 'resolved_by_twin', NEW.id)
         WHERE o.id IN (
           SELECT f.id
             FROM public.operational_alert_events f
            WHERE f.source IN ('engine-alerts-backfill', 'engine-alerts-updates')
              AND f.status = 'firing'
              AND f.alertname = NEW.alertname
              AND f.id <> NEW.id
              AND (
                (v_aid <> '' AND split_part(f.event_key, ':', 1) = v_aid)
                OR (
                  v_ep_id IS NOT NULL
                  AND NULLIF(btrim(f.payload #>> '{original_event,labels,engine_alert_episode_id}'), '') = v_ep_id
                )
                OR (
                  v_fp IS NOT NULL
                  AND NULLIF(btrim(f.payload #>> '{original_event,fingerprint}'), '') = v_fp
                  AND f.received_at <= v_resolved_at
                  AND (
                    v_starts_at IS NULL
                    OR NOT pg_input_is_valid(COALESCE(f.payload #>> '{original_event,starts_at}', ''), 'timestamp with time zone')
                    OR (f.payload #>> '{original_event,starts_at}')::timestamptz <= v_starts_at
                  )
                )
              )
            FOR UPDATE SKIP LOCKED
         );
      END IF;
    ELSIF NEW.source = 'alertmanager' THEN
      v_resolved_at := COALESCE(NEW.last_received_at, NEW.received_at);
      UPDATE public.operational_alert_events o
         SET investigation_status = 'informational',
             investigation = coalesce(o.investigation, '{}'::jsonb) || jsonb_build_object(
               'closed_by', 'alert-quality-rule-2026-10-31', 'rule', 'resolved_twin_arrived', 'resolved_twin_id', NEW.id,
               'evidence', 'Alertmanager sent a resolved notice for this alertname and fingerprint at or after its firing episode.')
       WHERE o.id IN (SELECT f.id FROM public.operational_alert_events f
                       WHERE f.source = 'alertmanager' AND f.status = 'firing' AND f.alertname = NEW.alertname
                         AND (f.payload -> 'alert') ->> 'fingerprint' = (NEW.payload -> 'alert') ->> 'fingerprint'
                         AND (NEW.payload -> 'alert') ->> 'fingerprint' <> ''
                         AND f.received_at <= v_resolved_at
                         AND (
                           (f.payload -> 'alert') ->> 'startsAt' IS NULL
                           OR (NEW.payload -> 'alert') ->> 'startsAt' IS NULL
                           OR (f.payload -> 'alert') ->> 'startsAt' <= (NEW.payload -> 'alert') ->> 'startsAt'
                         )
                         AND f.investigation_status = 'new' AND f.id <> NEW.id
                         AND f.severity IS DISTINCT FROM 'critical'
                       FOR UPDATE SKIP LOCKED);
      UPDATE public.operational_alert_events o
         SET status = 'resolved',
             payload = o.payload || jsonb_build_object('resolved_at', v_resolved_at, 'resolved_by_twin', NEW.id)
       WHERE o.id IN (SELECT f.id FROM public.operational_alert_events f
                       WHERE f.source = 'alertmanager' AND f.status = 'firing' AND f.alertname = NEW.alertname
                         AND (f.payload -> 'alert') ->> 'fingerprint' = (NEW.payload -> 'alert') ->> 'fingerprint'
                         AND (NEW.payload -> 'alert') ->> 'fingerprint' <> ''
                         AND f.received_at <= v_resolved_at
                         AND (
                           (f.payload -> 'alert') ->> 'startsAt' IS NULL
                           OR (NEW.payload -> 'alert') ->> 'startsAt' IS NULL
                           OR (f.payload -> 'alert') ->> 'startsAt' <= (NEW.payload -> 'alert') ->> 'startsAt'
                         )
                         AND f.id <> NEW.id
                       FOR UPDATE SKIP LOCKED);
    ELSIF jsonb_typeof(NEW.payload -> 'resolves_event_ids') = 'array'
       OR jsonb_typeof(NEW.payload -> 'resolves') = 'string'
       OR NEW.event_key LIKE '%:resolved' THEN
      v_resolved_at := COALESCE(
        CASE WHEN pg_input_is_valid(COALESCE(NEW.payload ->> 'resolved_at', ''), 'timestamp with time zone')
             THEN (NEW.payload ->> 'resolved_at')::timestamptz END,
        NEW.last_received_at,
        NEW.received_at
      );
      v_target_key := COALESCE(
        CASE WHEN jsonb_typeof(NEW.payload -> 'resolves') = 'string' THEN NULLIF(NEW.payload ->> 'resolves', '') END,
        CASE WHEN NEW.event_key LIKE '%:resolved' THEN NULLIF(regexp_replace(NEW.event_key, ':resolved$', ''), '') END
      );

      IF jsonb_typeof(NEW.payload -> 'resolves_event_ids') = 'array' THEN
        UPDATE public.operational_alert_events o
           SET investigation_status = CASE
                 WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN 'informational'
                 ELSE o.investigation_status
               END,
               investigation = CASE
                 WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN
                   coalesce(o.investigation, '{}'::jsonb) || jsonb_build_object(
                     'closed_by', 'alert-quality-rule-2026-10-31', 'rule', 'resolved_twin_arrived', 'resolved_twin_id', NEW.id,
                     'evidence', 'A later resolved twin named this firing row in resolves_event_ids.')
                 ELSE o.investigation
               END,
               status = 'resolved',
               payload = o.payload || jsonb_build_object('resolved_at', v_resolved_at, 'resolved_by_twin', NEW.id)
         WHERE o.id IN (
           SELECT f.id
             FROM public.operational_alert_events f
            WHERE f.id IN (
                    SELECT elem::bigint
                      FROM jsonb_array_elements_text(NEW.payload -> 'resolves_event_ids') AS elem
                     WHERE elem ~ '^[0-9]{1,18}$'
                  )
              AND f.source = NEW.source
              AND f.alertname = NEW.alertname
              AND f.status = 'firing'
              AND f.id <> NEW.id
            FOR UPDATE SKIP LOCKED
         );
      END IF;

      IF v_target_key IS NOT NULL THEN
        UPDATE public.operational_alert_events o
           SET investigation_status = CASE
                 WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN 'informational'
                 ELSE o.investigation_status
               END,
               investigation = CASE
                 WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN
                   coalesce(o.investigation, '{}'::jsonb) || jsonb_build_object(
                     'closed_by', 'alert-quality-rule-2026-10-31', 'rule', 'resolved_twin_arrived', 'resolved_twin_id', NEW.id,
                     'evidence', 'A later resolved twin named this firing event_key.')
                 ELSE o.investigation
               END,
               status = 'resolved',
               payload = o.payload || jsonb_build_object('resolved_at', v_resolved_at, 'resolved_by_twin', NEW.id)
         WHERE o.id IN (
           SELECT f.id
             FROM public.operational_alert_events f
            WHERE f.source = NEW.source
              AND f.event_key = v_target_key
              AND f.alertname = NEW.alertname
              AND f.status = 'firing'
              AND f.id <> NEW.id
              AND f.last_received_at <= GREATEST(v_resolved_at, COALESCE(NEW.last_received_at, NEW.received_at))
            FOR UPDATE SKIP LOCKED
         );
      END IF;
    END IF;

    PERFORM set_config('app.in_operational_alert_twin_close', '', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.in_operational_alert_twin_close', '', true);
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'resolved-twin classification skipped for inbox row %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END
$function$;

CREATE OR REPLACE TRIGGER b_operational_alert_resolved_twin_closes_firing
  AFTER INSERT OR UPDATE OF status, delivery_count, payload ON public.operational_alert_events
  FOR EACH ROW
  WHEN (
    NEW.status = 'resolved'
    AND NEW.event_key NOT LIKE '%:firing'
    AND (
      NEW.source IN (
        'financial-alerts-updates',
        'drift-incidents-updates',
        'engine-alerts-backfill',
        'engine-alerts-updates',
        'alertmanager'
      )
      OR jsonb_typeof(NEW.payload -> 'resolves_event_ids') = 'array'
      OR jsonb_typeof(NEW.payload -> 'resolves') = 'string'
      OR NEW.event_key LIKE '%:resolved'
    )
  )
  EXECUTE FUNCTION public.fn_operational_alert_resolved_twin_closes_firing();

-- Bounded, wall-clock-guarded backfill closing existing stranded engine-alerts
-- firing rows that already have a resolved twin in operational_alert_events,
-- prioritizing ClubArenaEngineKillStorm (owner-paged alerts) first so the 8s
-- statement_timeout can never be exceeded even with per-row reliability triggers.
DO $backfill_engine_alert_twins$
DECLARE
  v_deadline timestamptz := clock_timestamp() + interval '4.5 seconds';
  v_updated integer := 0;
BEGIN
  LOOP
    EXIT WHEN clock_timestamp() >= v_deadline;

    WITH resolved_rows AS MATERIALIZED (
      SELECT t.id AS twin_id,
             t.alertname,
             NULLIF(btrim(t.payload #>> '{original_event,labels,engine_alert_episode_id}'), '') AS episode_id,
             NULLIF(btrim(t.payload #>> '{original_event,fingerprint}'), '') AS fingerprint,
             CASE
               WHEN pg_input_is_valid(COALESCE(t.payload #>> '{original_event,starts_at}', ''), 'timestamp with time zone')
               THEN (t.payload #>> '{original_event,starts_at}')::timestamptz
             END AS starts_at,
             COALESCE(t.last_received_at, t.received_at) AS resolved_at
        FROM public.operational_alert_events t
       WHERE t.source IN ('engine-alerts-backfill', 'engine-alerts-updates')
         AND t.status = 'resolved'
    ),
    resolved_by_episode AS (
      SELECT DISTINCT ON (alertname, episode_id)
             alertname, episode_id, twin_id, resolved_at
        FROM resolved_rows
       WHERE episode_id IS NOT NULL
       ORDER BY alertname, episode_id, resolved_at DESC, twin_id DESC
    ),
    resolved_by_fp AS (
      SELECT DISTINCT ON (alertname, fingerprint)
             alertname, fingerprint, starts_at, twin_id, resolved_at
        FROM resolved_rows
       WHERE fingerprint IS NOT NULL
       ORDER BY alertname, fingerprint, resolved_at DESC, twin_id DESC
    ),
    candidate_batch AS (
      SELECT f.id AS firing_id,
             COALESCE(ep.twin_id, fp.twin_id) AS twin_id,
             COALESCE(ep.resolved_at, fp.resolved_at) AS resolved_at
        FROM public.operational_alert_events f
        LEFT JOIN resolved_by_episode ep
          ON ep.alertname = f.alertname
         AND ep.episode_id = NULLIF(btrim(f.payload #>> '{original_event,labels,engine_alert_episode_id}'), '')
        LEFT JOIN resolved_by_fp fp
          ON ep.twin_id IS NULL
         AND fp.alertname = f.alertname
         AND fp.fingerprint = NULLIF(btrim(f.payload #>> '{original_event,fingerprint}'), '')
         AND fp.resolved_at >= f.received_at
         AND (
           fp.starts_at IS NULL
           OR NOT pg_input_is_valid(COALESCE(f.payload #>> '{original_event,starts_at}', ''), 'timestamp with time zone')
           OR (f.payload #>> '{original_event,starts_at}')::timestamptz <= fp.starts_at
         )
       WHERE f.source IN ('engine-alerts-backfill', 'engine-alerts-updates')
         AND f.status = 'firing'
         AND COALESCE(ep.twin_id, fp.twin_id) IS NOT NULL
       ORDER BY CASE WHEN f.alertname = 'ClubArenaEngineKillStorm' THEN 0 ELSE 1 END,
                f.received_at DESC
       LIMIT 400
       FOR UPDATE OF f SKIP LOCKED
    )
    UPDATE public.operational_alert_events o
       SET investigation_status = CASE
             WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN 'informational'
             ELSE o.investigation_status
           END,
           investigation = CASE
             WHEN o.investigation_status = 'new' AND o.severity IS DISTINCT FROM 'critical' THEN
               coalesce(o.investigation, '{}'::jsonb) || jsonb_build_object(
                 'closed_by', 'alert-quality-rule-2026-10-31',
                 'rule', 'resolved_twin_arrived',
                 'resolved_twin_id', m.twin_id,
                 'evidence', 'Engine alerts recorded a resolved notice for this episode or fingerprint.'
               )
             ELSE o.investigation
           END,
           status = 'resolved',
           payload = o.payload || jsonb_build_object('resolved_at', m.resolved_at, 'resolved_by_twin', m.twin_id)
      FROM candidate_batch m
     WHERE o.id = m.firing_id
       AND o.status = 'firing';

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    EXIT WHEN v_updated = 0;
  END LOOP;
END;
$backfill_engine_alert_twins$;

-- -----------------------------------------------------------------------------
-- 2. DB-P5-2: fn_ca_a_real_alert_reaches_the_owner data.action_url & alert_source parity
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $owner_page$
DECLARE
  c_new_episode CONSTANT interval := interval '3 hours';
  c_reminder CONSTANT interval := interval '12 hours';
  c_flap_window CONSTANT interval := interval '24 hours';
  c_flap_threshold CONSTANT integer := 3;
  c_flap_cooldown CONSTANT interval := interval '6 hours';
  v_table_id text;
  v_tournament_id text;
  v_entity_tag text;
  v_action_url text;
  v_raw_delay_kind text;
  v_raw_delay_shape text;
  v_delay_kind_label text;
  v_delay_shape_label text;
  v_next_window_start timestamptz;
  v_next_pages_in_window integer;
  v_kind text;
  v_state public.ca_owner_page_state%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_page boolean;
  v_title text;
  v_summary text;
  v_rec uuid;
BEGIN
  v_kind := public.fn_ca_owner_page_kind(NEW.source, NEW.alertname, NEW.severity);
  IF v_kind IS NULL THEN RETURN NULL; END IF;

  IF v_kind = 'dealing' AND NEW.source = 'alertmanager'
     AND NEW.alertname IN ('SLOTableHasStalled', 'MttPlayStopped', 'MttFleetNotDealing')
     AND NOT public.fn_ca_stall_watch_confirms_people_stuck() THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_state FROM public.ca_owner_page_state WHERE kind = v_kind FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  v_page := v_state.last_firing_at IS NULL
         OR v_now - v_state.last_firing_at >= c_new_episode
         OR v_state.last_paged_at IS NULL
         OR v_now - v_state.last_paged_at >= c_reminder;

  -- Anti-flap dampening (2026-11-21): after 3 pages in 24h, enforce a 6h
  -- minimum cooldown from last_paged_at even if quiet gaps exceed 3h.
  IF v_page
     AND v_state.last_paged_at IS NOT NULL
     AND v_state.window_started_at IS NOT NULL
     AND v_now - v_state.window_started_at < c_flap_window
     AND v_state.pages_in_window >= c_flap_threshold
     AND v_now - v_state.last_paged_at < c_flap_cooldown THEN
    v_page := false;
  END IF;

  IF NOT v_page THEN
    UPDATE public.ca_owner_page_state
       SET last_firing_at = v_now, held_since_page = held_since_page + 1
     WHERE kind = v_kind;
    RETURN NULL;
  END IF;

  v_title := CASE v_kind
               WHEN 'dealing' THEN 'Tables Have Stopped Dealing'
               WHEN 'restarts' THEN 'Engine Restart Storm'
               WHEN 'releases' THEN 'Engine Update Missed At 4 AM'
               WHEN 'daily_window' THEN '3 AM Lobby Close Keeps Failing'
               WHEN 'migrations' THEN 'Merged Migration Not Installed'
               WHEN 'cutover_readiness' THEN '4 AM Engine Update At Risk'
               WHEN 'hand_delay' THEN 'Unintended Delay Between Hands'
               WHEN 'domain_renewal' THEN 'Domain Renewal Due'
               WHEN 'certificate_expiry' THEN 'Certificate Renewal Failed'
               WHEN 'hetzner_blocked' THEN 'Hetzner Blocked Our Servers'
               WHEN 'engine_unreachable' THEN 'Engine Unreachable From Outside'
               ELSE 'Money Check Failed'
             END;

  IF v_kind = 'hand_delay' THEN
    v_raw_delay_kind := btrim(COALESCE(NEW.payload->'original_event'->'context'->>'kind', ''));
    v_raw_delay_shape := btrim(COALESCE(NEW.payload->'original_event'->'context'->>'shape', ''));
    v_delay_kind_label := CASE lower(v_raw_delay_kind)
      WHEN 'tournament' THEN 'Tournament'
      WHEN 'cash' THEN 'Cash'
      ELSE initcap(replace(v_raw_delay_kind, '_', ' '))
    END;
    v_delay_shape_label := CASE lower(v_raw_delay_shape)
      WHEN 'all_in_showdown' THEN 'All-In Showdown'
      WHEN 'showdown_river_chips' THEN 'Showdown River Chips'
      WHEN 'showdown_checked_river' THEN 'Showdown Checked River'
      WHEN 'cash_bust' THEN 'Cash Bust'
      WHEN 'rit' THEN 'Run-It-Twice'
      WHEN 'fold' THEN 'Fold'
      ELSE regexp_replace(initcap(replace(v_raw_delay_shape, '_', ' ')), '^All In(\M|\s)', 'All-In\1')
    END;
  END IF;

  -- OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000).
  v_summary := btrim(COALESCE(
      NULLIF(CASE WHEN v_kind = 'hand_delay' THEN format(
        '%s %s hands have been delayed for %s minutes (p95 +%s ms over the %s ms budget).%s',
        v_delay_kind_label, v_delay_shape_label,
        NEW.payload->'original_event'->'context'->>'sustained_minutes',
        NEW.payload->'original_event'->'context'->>'unintended_p95_ms',
        NEW.payload->'original_event'->'context'->>'budget_ms',
        COALESCE(' ' || NULLIF(NEW.payload->'original_event'->'context'->>'attribution', ''), '')) END, ''),
      NULLIF(CASE WHEN v_kind IN ('releases', 'daily_window', 'migrations', 'cutover_readiness') THEN NEW.payload->>'summary' END, ''),
      NULLIF(NEW.payload->'alert'->'annotations'->>'summary', ''),
      NULLIF(NEW.payload->'original_event'->>'summary', ''),
      NULLIF(NEW.payload->>'summary', ''),
      NULLIF(btrim(NEW.payload->'original_notification'->>'message'), ''),
      NULLIF(NEW.payload->'original_notification'->>'title', ''),
      NEW.alertname));
  IF length(v_summary) > 500 THEN
    v_summary := regexp_replace(left(v_summary, 497), '\s+\S*$', '') || '...';
  END IF;

  IF v_state.window_started_at IS NULL OR v_now - v_state.window_started_at >= c_flap_window THEN
    v_next_window_start := v_now;
    v_next_pages_in_window := 1;
  ELSE
    v_next_window_start := v_state.window_started_at;
    v_next_pages_in_window := COALESCE(v_state.pages_in_window, 0) + 1;
  END IF;

  v_table_id := COALESCE(
    NULLIF(btrim(NEW.payload->'original_event'->'context'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'original_event'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'alert'->'labels'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'original_notification'->'data'->>'table_id'), ''));
  v_tournament_id := COALESCE(
    NULLIF(btrim(NEW.payload->'original_event'->'context'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'original_event'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'alert'->'labels'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'original_notification'->'data'->>'tournament_id'), ''));
  v_entity_tag := concat_ws(' ',
    CASE WHEN v_table_id IS NOT NULL AND position(left(v_table_id, 8) in v_summary) = 0
         THEN format('[table %s]', left(v_table_id, 8)) END,
    CASE WHEN v_tournament_id IS NOT NULL AND position(left(v_tournament_id, 8) in v_summary) = 0
         THEN format('[tournament %s]', left(v_tournament_id, 8)) END);
  IF v_entity_tag <> '' THEN
    v_summary := left(v_summary || ' ' || v_entity_tag, 540);
  END IF;

  v_action_url := CASE
    WHEN v_kind = 'money' THEN '/hub/club-arena/financial-incidents'
    WHEN v_tournament_id IS NOT NULL THEN '/hub/club-arena/tournaments/' || v_tournament_id
    WHEN v_table_id IS NOT NULL THEN '/hub/club-arena/table/' || v_table_id
    ELSE '/hub/club-arena'
  END;

  FOR v_rec IN
    SELECT DISTINCT r.user_id FROM public.ca_incident_recipients r
     WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
  LOOP
    PERFORM public.fn_raise_notification(
      v_rec, 'system', v_title,
      v_summary || CASE WHEN v_state.held_since_page > 0
                        THEN format(' %s more of this kind since the last alert.', v_state.held_since_page)
                        ELSE '' END,
      v_action_url,
      jsonb_build_object(
        'source', 'owner-real-alert',
        'alert_source', NEW.source,
        'kind', v_kind,
        'alert', NEW.alertname,
        'inbox_id', NEW.id,
        'held_since_last_page', v_state.held_since_page,
        'pages_in_24h', v_next_pages_in_window,
        'table_id', v_table_id,
        'tournament_id', v_tournament_id,
        'action_url', v_action_url
      ));
  END LOOP;

  UPDATE public.ca_owner_page_state
     SET last_firing_at = v_now, last_paged_at = v_now, held_since_page = 0,
         pages_sent = pages_sent + 1,
         window_started_at = v_next_window_start,
         pages_in_window = v_next_pages_in_window
   WHERE kind = v_kind;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
    RAISE;
  END IF;
  RAISE WARNING 'fn_ca_a_real_alert_reaches_the_owner failed for %: %', NEW.id, SQLERRM;
  RETURN NULL;
END;
$owner_page$;

REVOKE ALL ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() TO service_role;

-- -----------------------------------------------------------------------------
-- 3. DB-P5-3: Rebalance odd-minute 2m & 5m pg_cron pileups causing job startup timeout
-- -----------------------------------------------------------------------------
DO $balance_odd_minute_crons$
DECLARE
  v_pair record;
  v_job_id bigint;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    FOR v_pair IN
      SELECT * FROM (VALUES
        ('sp_prune_hand_state_snapshots_2m', '0-58/2 * * * *'),
        ('daily-missions-outbox-minute-s3', '0-58/2 * * * *'),
        ('reliability-controller-runbooks', '0-58/2 * * * *'),
        ('ca-hand-fact-projection-receipts-retention', '2-57/5 * * * *'),
        ('ca-union-treasury-log-5m', '3-58/5 * * * *'),
        ('lightning-prime-time-check-5m', '0-55/5 * * * *'),
        ('ca-engine-cutover-watch-5m', '0-55/5 * * * *')
      ) AS t(jobname, new_schedule)
    LOOP
      SELECT j.jobid INTO v_job_id
        FROM cron.job j
       WHERE j.jobname = v_pair.jobname
         AND j.active IS TRUE
       LIMIT 1;
      IF v_job_id IS NOT NULL THEN
        PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);
      END IF;
    END LOOP;
  END IF;
END;
$balance_odd_minute_crons$;

-- -----------------------------------------------------------------------------
-- 4. Rolled-back end-to-end verification probe
-- -----------------------------------------------------------------------------
DO $probe_phase5_db$
DECLARE
  v_ep_firing_id bigint;
  v_ep_resolved_id bigint;
  v_ep_status text;
  v_ep_twin bigint;
  v_ep_res_inv text;
  v_fp_firing_id bigint;
  v_fp_resolved_id bigint;
  v_fp_status text;
  v_fp_twin bigint;
  v_owner_event_id bigint;
  v_notif record;
  v_expected_table_id constant text := '22222222-3333-4444-8555-666666666666';
BEGIN
  -- Probe 1: engine-alerts-backfill resolved row with distinct bigserial event_key
  -- closes earlier firing row sharing engine_alert_episode_id and classifies itself informational.
  INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, received_at, last_received_at, payload)
  VALUES (
    'engine-alerts-backfill',
    '999999001',
    'ProbePhase5KillStorm',
    'firing',
    'warning',
    '2026-12-23 01:00:00+00'::timestamptz,
    '2026-12-23 01:00:00+00'::timestamptz,
    jsonb_build_object(
      'original_event', jsonb_build_object(
        'id', 999999001,
        'status', 'firing',
        'fingerprint', 'ProbePhase5KillStorm:club-arena-engine',
        'starts_at', '2026-12-23T01:00:00Z',
        'labels', jsonb_build_object('engine_alert_episode_id', 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')
      )
    )
  )
  RETURNING id INTO v_ep_firing_id;

  INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, received_at, last_received_at, payload)
  VALUES (
    'engine-alerts-backfill',
    '999999002',
    'ProbePhase5KillStorm',
    'resolved',
    'info',
    '2026-12-23 01:15:00+00'::timestamptz,
    '2026-12-23 01:15:00+00'::timestamptz,
    jsonb_build_object(
      'original_event', jsonb_build_object(
        'id', 999999002,
        'status', 'resolved',
        'fingerprint', 'ProbePhase5KillStorm:club-arena-engine',
        'starts_at', '2026-12-23T01:00:00Z',
        'labels', jsonb_build_object('engine_alert_episode_id', 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')
      )
    )
  )
  RETURNING id, investigation_status INTO v_ep_resolved_id, v_ep_res_inv;

  SELECT o.status, (o.payload->>'resolved_by_twin')::bigint
    INTO v_ep_status, v_ep_twin
    FROM public.operational_alert_events o
   WHERE o.id = v_ep_firing_id;

  IF v_ep_status IS DISTINCT FROM 'resolved'
     OR v_ep_twin IS DISTINCT FROM v_ep_resolved_id
     OR v_ep_res_inv IS DISTINCT FROM 'informational' THEN
    RAISE EXCEPTION 'expected engine-alerts episode twin closure (status=%, twin=%, res_inv=%)',
      v_ep_status, v_ep_twin, v_ep_res_inv;
  END IF;

  -- Probe 2: fingerprint-only engine-alerts-backfill resolved row closes earlier firing row.
  INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, received_at, last_received_at, payload)
  VALUES (
    'engine-alerts-backfill',
    '999999003',
    'ProbePhase5StatsLag',
    'firing',
    'warning',
    '2026-12-23 02:00:00+00'::timestamptz,
    '2026-12-23 02:00:00+00'::timestamptz,
    jsonb_build_object(
      'original_event', jsonb_build_object(
        'id', 999999003,
        'status', 'firing',
        'fingerprint', 'ProbePhase5StatsLag:club-arena-engine',
        'starts_at', '2026-12-23T02:00:00Z',
        'labels', jsonb_build_object('component', 'club-arena-engine')
      )
    )
  )
  RETURNING id INTO v_fp_firing_id;

  INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, received_at, last_received_at, payload)
  VALUES (
    'engine-alerts-updates',
    '999999004',
    'ProbePhase5StatsLag',
    'resolved',
    'info',
    '2026-12-23 02:10:00+00'::timestamptz,
    '2026-12-23 02:10:00+00'::timestamptz,
    jsonb_build_object(
      'original_event', jsonb_build_object(
        'id', 999999004,
        'status', 'resolved',
        'fingerprint', 'ProbePhase5StatsLag:club-arena-engine',
        'starts_at', '2026-12-23T02:05:00Z',
        'labels', jsonb_build_object('component', 'club-arena-engine')
      )
    )
  )
  RETURNING id INTO v_fp_resolved_id;

  SELECT o.status, (o.payload->>'resolved_by_twin')::bigint
    INTO v_fp_status, v_fp_twin
    FROM public.operational_alert_events o
   WHERE o.id = v_fp_firing_id;

  IF v_fp_status IS DISTINCT FROM 'resolved' OR v_fp_twin IS DISTINCT FROM v_fp_resolved_id THEN
    RAISE EXCEPTION 'expected engine-alerts fingerprint twin closure (status=%, twin=%)',
      v_fp_status, v_fp_twin;
  END IF;

  -- Probe 3: fn_ca_a_real_alert_reaches_the_owner writes data.action_url & data.alert_source.
  IF EXISTS (SELECT 1 FROM public.ca_owner_page_state WHERE kind = 'dealing')
     AND EXISTS (SELECT 1 FROM public.ca_incident_recipients WHERE scope = 'platform' AND active AND senior AND user_id IS NOT NULL) THEN
    UPDATE public.ca_owner_page_state
       SET last_firing_at = NULL,
           last_paged_at = NULL,
           window_started_at = NULL,
           pages_in_window = 0
     WHERE kind = 'dealing';

    INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload)
    VALUES (
      'ca-stall-watch',
      'probe:phase5:stall:' || v_expected_table_id,
      'TableStoppedDealing',
      'firing',
      'critical',
      jsonb_build_object('table_id', v_expected_table_id, 'summary', 'Probe stall alert')
    )
    RETURNING id INTO v_owner_event_id;

    SELECT n.link, n.action_url, n.data->>'action_url' AS data_action_url, n.data->>'alert_source' AS data_alert_source
      INTO v_notif
      FROM public.notifications n
     WHERE n.data->>'inbox_id' = v_owner_event_id::text
     LIMIT 1;

    IF v_notif.link IS DISTINCT FROM ('/hub/club-arena/table/' || v_expected_table_id)
       OR v_notif.action_url IS DISTINCT FROM ('/hub/club-arena/table/' || v_expected_table_id)
       OR v_notif.data_action_url IS DISTINCT FROM ('/hub/club-arena/table/' || v_expected_table_id)
       OR v_notif.data_alert_source IS DISTINCT FROM 'ca-stall-watch' THEN
      RAISE EXCEPTION 'expected owner-real-alert data.action_url and data.alert_source parity, got %', v_notif;
    END IF;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
END;
$probe_phase5_db$;

COMMIT;
