-- ═══════════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Antigravity (money-and-accounting / operational alert twin performance & non-superuser safety)
-- AFFECTS:      public.fn_operational_alert_resolved_twin_closes_firing,
--               smarter_private.reconcile_stale_operational_alert_mirrors
-- IRREVERSIBLE: no (explicit paste-able ROLLBACK block included below)
--
-- WHY:
--   1. After binding b_operational_alert_resolved_twin_closes_firing on AFTER
--      INSERT OR UPDATE, updating a firing row in drift-incidents-updates or
--      financial-alerts-updates to status = 'resolved' re-entered
--      fn_operational_alert_resolved_twin_closes_firing recursively at
--      pg_trigger_depth() > 1, and split_part(f.event_key, ':', 1) = v_aid
--      could not use idx_operational_alert_events_firing_lookup (source,
--      alertname, event_key) WHERE status = 'firing'.
--   2. smarter_private.reconcile_stale_operational_alert_mirrors called
--      set_config('session_replication_role', 'replica', true) unconditionally,
--      which raises 42501 on non-superuser hosted postgres roles.
--
-- HOW:
--   1. Guard fn_operational_alert_resolved_twin_closes_firing() with
--      IF pg_trigger_depth() > 1 THEN RETURN NULL; END IF; and add B-tree
--      indexable prefix bounds (f.alertname = NEW.alertname AND (f.event_key =
--      v_aid OR (f.event_key >= v_aid || ':' AND f.event_key < v_aid || ';'))).
--   2. Wrap session_replication_role in BEGIN ... EXCEPTION WHEN
--      insufficient_privilege THEN NULL; END; in
--      smarter_private.reconcile_stale_operational_alert_mirrors(integer).
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_operational_alert_resolved_twin_closes_firing()'::regprocedure))
     IS DISTINCT FROM '0161f502b135f38bf3b2ccda5fb1d7df' THEN
    RAISE EXCEPTION 'pre-flight failed: fn_operational_alert_resolved_twin_closes_firing changed since review (got %)',
      md5(pg_get_functiondef('public.fn_operational_alert_resolved_twin_closes_firing()'::regprocedure));
  END IF;

  IF md5(pg_get_functiondef('smarter_private.reconcile_stale_operational_alert_mirrors(integer)'::regprocedure))
     IS DISTINCT FROM '2e45a61030cc1ca90816475f69afb259' THEN
    RAISE EXCEPTION 'pre-flight failed: reconcile_stale_operational_alert_mirrors changed since review (got %)',
      md5(pg_get_functiondef('smarter_private.reconcile_stale_operational_alert_mirrors(integer)'::regprocedure));
  END IF;
END
$pre$;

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
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN NULL;
  END IF;

  BEGIN
    IF NEW.status IS DISTINCT FROM 'resolved' THEN
      RETURN NULL;
    END IF;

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
    ELSIF NEW.source = 'alertmanager' THEN
      UPDATE public.operational_alert_events o
         SET investigation_status = 'informational',
             investigation = coalesce(o.investigation, '{}'::jsonb) || jsonb_build_object(
               'closed_by', 'alert-quality-rule-2026-10-31', 'rule', 'resolved_twin_arrived', 'resolved_twin_id', NEW.id,
               'evidence', 'Alertmanager sent the resolved notice for this firing (same alertname, fingerprint, startsAt).')
       WHERE o.id IN (SELECT f.id FROM public.operational_alert_events f
                       WHERE f.source = 'alertmanager' AND f.status = 'firing' AND f.alertname = NEW.alertname
                         AND (f.payload -> 'alert') ->> 'fingerprint' = (NEW.payload -> 'alert') ->> 'fingerprint'
                         AND (f.payload -> 'alert') ->> 'startsAt' = (NEW.payload -> 'alert') ->> 'startsAt'
                         AND f.investigation_status = 'new' AND f.id <> NEW.id
                         AND f.severity IS DISTINCT FROM 'critical'
                       FOR UPDATE SKIP LOCKED);
      UPDATE public.operational_alert_events o
         SET status = 'resolved',
             payload = o.payload || jsonb_build_object('resolved_at', COALESCE(NEW.last_received_at, NEW.received_at), 'resolved_by_twin', NEW.id)
       WHERE o.id IN (SELECT f.id FROM public.operational_alert_events f
                       WHERE f.source = 'alertmanager' AND f.status = 'firing' AND f.alertname = NEW.alertname
                         AND (f.payload -> 'alert') ->> 'fingerprint' = (NEW.payload -> 'alert') ->> 'fingerprint'
                         AND (f.payload -> 'alert') ->> 'startsAt' = (NEW.payload -> 'alert') ->> 'startsAt'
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
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'resolved-twin classification skipped for inbox row %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors(p_batch_limit integer DEFAULT 3000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_lim integer := GREATEST(1, LEAST(COALESCE(p_batch_limit, 3000), 10000));
  v_fin integer := 0;
  v_drift integer := 0;
  v_am integer := 0;
BEGIN
  BEGIN
    PERFORM pg_catalog.set_config('session_replication_role', 'replica', true);
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  PERFORM pg_catalog.set_config('synchronous_commit', 'off', true);

  UPDATE public.operational_alert_events o
     SET status = 'resolved'
   WHERE o.id IN (
     SELECT o2.id
       FROM public.operational_alert_events o2
       JOIN public.financial_alerts fa
         ON fa.id::text = split_part(o2.event_key, ':', 1)
        AND fa.resolved = true
      WHERE o2.status = 'firing'
        AND o2.source IN ('financial-alerts-backfill', 'financial-alerts-updates')
      LIMIT v_lim
      FOR UPDATE OF o2 SKIP LOCKED
   );
  GET DIAGNOSTICS v_fin = ROW_COUNT;

  IF to_regclass('public.ca_drift_incidents') IS NOT NULL THEN
    UPDATE public.operational_alert_events o
       SET status = 'resolved'
     WHERE o.id IN (
       SELECT o2.id
         FROM public.operational_alert_events o2
         JOIN public.ca_drift_incidents di
           ON di.id::text = split_part(o2.event_key, ':', 1)
          AND (di.status = 'resolved' OR di.resolved_at IS NOT NULL)
        WHERE o2.status = 'firing'
          AND o2.source IN ('drift-incidents-backfill', 'drift-incidents-updates')
        LIMIT v_lim
        FOR UPDATE OF o2 SKIP LOCKED
     );
    GET DIAGNOSTICS v_drift = ROW_COUNT;
  END IF;

  UPDATE public.operational_alert_events f
     SET status = 'resolved'
   WHERE f.id IN (
     SELECT f2.id
       FROM public.operational_alert_events f2
      WHERE f2.source = 'alertmanager'
        AND f2.status = 'firing'
        AND EXISTS (
          SELECT 1
            FROM public.operational_alert_events r
           WHERE r.source = 'alertmanager'
             AND r.status = 'resolved'
             AND r.alertname = f2.alertname
             AND (r.payload -> 'alert') ->> 'fingerprint' = (f2.payload -> 'alert') ->> 'fingerprint'
             AND (r.payload -> 'alert') ->> 'startsAt' = (f2.payload -> 'alert') ->> 'startsAt'
             AND r.id <> f2.id
        )
      LIMIT v_lim
      FOR UPDATE OF f2 SKIP LOCKED
   );
  GET DIAGNOSTICS v_am = ROW_COUNT;

  RETURN jsonb_build_object(
    'financial_resolved', v_fin,
    'drift_resolved', v_drift,
    'alertmanager_resolved', v_am,
    'total_resolved', v_fin + v_drift + v_am
  );
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors(integer)
  FROM PUBLIC, anon, authenticated, service_role;

DO $post$
BEGIN
  IF has_function_privilege('service_role', 'smarter_private.reconcile_stale_operational_alert_mirrors(integer)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.reconcile_stale_operational_alert_mirrors(integer)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.reconcile_stale_operational_alert_mirrors(integer)'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply verification failed: private helper reconcile_stale_operational_alert_mirrors exposed';
  END IF;
END
$post$;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK (Tier 3 - paste as a new forward revert migration if needed)
-- ═══════════════════════════════════════════════════════════════════════════
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
-- -- Restore predecessor definitions (md5 0161f502b135f38bf3b2ccda5fb1d7df and
-- -- 2e45a61030cc1ca90816475f69afb259).
-- COMMIT;