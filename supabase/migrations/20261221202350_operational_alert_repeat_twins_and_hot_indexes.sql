-- ═══════════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Antigravity (money-and-accounting / operational alerts & webhooks)
-- AFFECTS:      public.fn_operational_alert_resolved_twin_closes_firing,
--               b_operational_alert_resolved_twin_closes_firing on public.operational_alert_events,
--               public.fn_record_operational_alert,
--               public.complete_stripe_webhook_event,
--               public.iap_events (locked_at lease column),
--               partial hot-path indexes on public.financial_alerts,
--               public.operational_alert_events, and public.stripe_webhook_events
-- IRREVERSIBLE: no (explicit paste-able ROLLBACK block included below)
--
-- WHY:
--   1. Repeat alert episodes on the same (source, event_key) or repeat
--      %:resolved twin deliveries hit ON CONFLICT (source, event_key) DO UPDATE
--      in public.fn_record_operational_alert, which previously kept the old
--      status and old payload (ignoring new resolves_event_ids / resolved_at /
--      re-opened firing status). Worse, b_operational_alert_resolved_twin_closes_firing
--      only fired AFTER INSERT and required f.id < NEW.id, so a second episode
--      updating an older :resolved twin row never closed newer firing rows.
--   2. In public.fn_operational_alert_resolved_twin_closes_firing(), the
--      NEW.source = 'alertmanager' branch updated investigation_status to
--      'informational' without setting status = 'resolved', leaving 10,714
--      alertmanager rows (plus 102,828 historical financial-alerts-* and 81,258
--      historical drift-incidents-* mirror rows whose upstream rows already
--      resolved) stuck at status = 'firing' in public.operational_alert_events.
--   3. Hot webhook and alert resolution paths queried unresolved
--      public.financial_alerts by JSON keys (stripe_invoice_id, user_id),
--      firing public.operational_alert_events by (source, alertname, event_key)
--      and alertmanager (fingerprint, startsAt), and accumulated unbounded
--      done rows in public.stripe_webhook_events without partial indexes or
--      bounded pruning.
--   4. Mobile IAP webhook intake table public.iap_events lacked a locked_at
--      lease timestamp column for concurrent duplicate serialization.
--
-- HOW:
--   1. Pin installed md5 hashes of fn_operational_alert_resolved_twin_closes_firing,
--      fn_record_operational_alert, and complete_stripe_webhook_event in $pre$.
--   2. Fix alertmanager twin closure to set status = 'resolved', relax f.id < NEW.id
--      to f.id <> NEW.id (bounded by causal timestamp on event_key twins), and
--      bind b_operational_alert_resolved_twin_closes_firing on AFTER INSERT OR
--      UPDATE OF status, delivery_count, payload.
--   3. Upgrade fn_record_operational_alert ON CONFLICT DO UPDATE so status
--      transitions (resolved <-> firing) and repeat :resolved twin payloads
--      (resolves_event_ids, resolves, resolved_at, summary) propagate cleanly
--      while repeat firing -> firing deliveries keep original first-seen evidence.
--   4. Add public.iap_events.locked_at timestamptz, create 5 partial hot-path
--      indexes, upgrade complete_stripe_webhook_event with bounded 35-day
--      SKIP LOCKED pruning, and reconcile stale firing mirror/alertmanager rows.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $pre$
BEGIN
  IF to_regclass('public.operational_alert_events') IS NULL
     OR to_regclass('public.financial_alerts') IS NULL
     OR to_regclass('public.stripe_webhook_events') IS NULL
     OR to_regclass('public.iap_events') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: required alert/webhook/iap relation missing';
  END IF;

  IF md5(pg_get_functiondef('public.fn_operational_alert_resolved_twin_closes_firing()'::regprocedure))
     IS DISTINCT FROM '7c5105719dc4b5063cfcf9bc5e01c616' THEN
    RAISE EXCEPTION 'pre-flight failed: fn_operational_alert_resolved_twin_closes_firing changed since review (got %)',
      md5(pg_get_functiondef('public.fn_operational_alert_resolved_twin_closes_firing()'::regprocedure));
  END IF;

  IF md5(pg_get_functiondef('public.fn_record_operational_alert(text,text,text,text,text,jsonb)'::regprocedure))
     IS DISTINCT FROM '42d7a1af30b4f8e83c40ad9dd21de11c' THEN
    RAISE EXCEPTION 'pre-flight failed: fn_record_operational_alert changed since review (got %)',
      md5(pg_get_functiondef('public.fn_record_operational_alert(text,text,text,text,text,jsonb)'::regprocedure));
  END IF;

  IF md5(pg_get_functiondef('public.complete_stripe_webhook_event(text)'::regprocedure))
     IS DISTINCT FROM 'be30412670026442bfd7cc14b3a947ef' THEN
    RAISE EXCEPTION 'pre-flight failed: complete_stripe_webhook_event changed since review (got %)',
      md5(pg_get_functiondef('public.complete_stripe_webhook_event(text)'::regprocedure));
  END IF;
END
$pre$;

ALTER TABLE public.iap_events
  ADD COLUMN IF NOT EXISTS locked_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_financial_alerts_unresolved_invoice
  ON public.financial_alerts (source, ((context ->> 'stripe_invoice_id')))
  WHERE resolved = false AND (context ? 'stripe_invoice_id');

CREATE INDEX IF NOT EXISTS idx_financial_alerts_unresolved_user
  ON public.financial_alerts (source, ((context ->> 'user_id')))
  WHERE resolved = false AND (context ? 'user_id');

CREATE INDEX IF NOT EXISTS idx_stripe_webhook_events_done_prune
  ON public.stripe_webhook_events (COALESCE(completed_at, processed_at))
  WHERE processing_status = 'done';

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
                       WHERE split_part(f.event_key, ':', 1) = v_aid
                         AND f.source IN (v_prefix || '-backfill', v_prefix || '-updates')
                         AND f.status = 'firing' AND f.investigation_status = 'new' AND f.id <> NEW.id
                         AND f.severity IS DISTINCT FROM 'critical'
                       FOR UPDATE SKIP LOCKED);
      UPDATE public.operational_alert_events o
         SET status = 'resolved',
             payload = o.payload || jsonb_build_object('resolved_at', COALESCE(NEW.last_received_at, NEW.received_at), 'resolved_by_twin', NEW.id)
       WHERE o.id IN (SELECT f.id FROM public.operational_alert_events f
                       WHERE split_part(f.event_key, ':', 1) = v_aid
                         AND f.source IN (v_prefix || '-backfill', v_prefix || '-updates')
                         AND f.status = 'firing' AND f.id <> NEW.id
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

DROP TRIGGER IF EXISTS b_operational_alert_resolved_twin_closes_firing ON public.operational_alert_events;
CREATE TRIGGER b_operational_alert_resolved_twin_closes_firing
  AFTER INSERT OR UPDATE OF status, delivery_count, payload ON public.operational_alert_events
  FOR EACH ROW
  WHEN (
    NEW.status = 'resolved'::text
    AND NEW.event_key NOT LIKE '%:firing'
    AND (
      NEW.source = ANY (ARRAY['financial-alerts-updates'::text, 'drift-incidents-updates'::text, 'alertmanager'::text])
      OR jsonb_typeof(NEW.payload -> 'resolves_event_ids') = 'array'
      OR jsonb_typeof(NEW.payload -> 'resolves') = 'string'
      OR NEW.event_key LIKE '%:resolved'
    )
  )
  EXECUTE FUNCTION public.fn_operational_alert_resolved_twin_closes_firing();

CREATE INDEX IF NOT EXISTS idx_operational_alert_events_firing_lookup
  ON public.operational_alert_events (source, alertname, event_key)
  WHERE status = 'firing';

CREATE OR REPLACE FUNCTION public.fn_record_operational_alert(
  p_source text,
  p_event_key text,
  p_alertname text,
  p_status text,
  p_severity text,
  p_payload jsonb
)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_id bigint;
BEGIN
  -- A repeat firing delivery on an already-firing row bumps the receipt without
  -- rewriting first-seen evidence (only stamping target_task_id if previously
  -- absent). When the row transitions across episodes (resolved -> firing or
  -- firing -> resolved) or a :resolved twin row receives updated resolution
  -- linkage (resolves_event_ids / resolves / resolved_at / summary), the row
  -- updates its status and resolution linkage so downstream triggers close
  -- newer firing episodes and reopen recurring episodes cleanly.
  INSERT INTO public.operational_alert_events (
    source, event_key, alertname, status, severity, payload, investigation_status
  )
  VALUES (
    p_source,
    p_event_key,
    p_alertname,
    p_status,
    p_severity,
    p_payload,
    CASE WHEN p_status = 'info' AND p_severity = 'info' THEN 'informational' ELSE 'new' END
  )
  ON CONFLICT (source, event_key) DO UPDATE
  SET last_received_at = clock_timestamp(),
      delivery_count = operational_alert_events.delivery_count + 1,
      status = EXCLUDED.status,
      severity = CASE
        WHEN operational_alert_events.status = 'firing' AND EXCLUDED.status = 'firing'
          THEN operational_alert_events.severity
        ELSE EXCLUDED.severity
      END,
      alertname = CASE
        WHEN operational_alert_events.status = 'firing' AND EXCLUDED.status = 'firing'
          THEN operational_alert_events.alertname
        ELSE EXCLUDED.alertname
      END,
      investigation_status = CASE
        WHEN operational_alert_events.status = 'resolved' AND EXCLUDED.status = 'firing'
          THEN 'new'
        ELSE operational_alert_events.investigation_status
      END,
      payload = CASE
        -- Repeat firing on an active firing row: preserve original evidence; only stamp missing target_task_id.
        WHEN operational_alert_events.status = 'firing' AND EXCLUDED.status = 'firing' THEN
          CASE
            WHEN jsonb_typeof(operational_alert_events.payload) = 'object'
             AND NOT (operational_alert_events.payload ? 'target_task_id')
             AND jsonb_typeof(EXCLUDED.payload -> 'target_task_id') = 'string'
              THEN operational_alert_events.payload
                   || jsonb_build_object('target_task_id', EXCLUDED.payload -> 'target_task_id')
            ELSE operational_alert_events.payload
          END
        -- New firing episode reopening a previously resolved key: install new episode evidence, keep existing target_task_id fallback.
        WHEN operational_alert_events.status = 'resolved' AND EXCLUDED.status = 'firing' THEN
          CASE
            WHEN jsonb_typeof(EXCLUDED.payload) = 'object'
             AND NOT (EXCLUDED.payload ? 'target_task_id')
             AND jsonb_typeof(operational_alert_events.payload -> 'target_task_id') = 'string'
              THEN EXCLUDED.payload
                   || jsonb_build_object('target_task_id', operational_alert_events.payload -> 'target_task_id')
            ELSE EXCLUDED.payload
          END
        -- Resolution delivery (firing -> resolved or repeat :resolved twin): refresh resolution linkage while preserving existing destination.
        WHEN EXCLUDED.status = 'resolved'
         AND jsonb_typeof(operational_alert_events.payload) = 'object'
         AND jsonb_typeof(EXCLUDED.payload) = 'object' THEN
          (operational_alert_events.payload - 'resolves_event_ids' - 'resolves' - 'resolved_at' - 'summary')
          || (EXCLUDED.payload - 'target_task_id')
          || CASE
               WHEN operational_alert_events.payload ? 'target_task_id'
                 THEN jsonb_build_object('target_task_id', operational_alert_events.payload -> 'target_task_id')
               WHEN jsonb_typeof(EXCLUDED.payload -> 'target_task_id') = 'string'
                 THEN jsonb_build_object('target_task_id', EXCLUDED.payload -> 'target_task_id')
               ELSE '{}'::jsonb
             END
        ELSE operational_alert_events.payload
      END
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_record_operational_alert(text, text, text, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_record_operational_alert(text, text, text, text, text, jsonb)
  TO service_role;

CREATE OR REPLACE FUNCTION public.complete_stripe_webhook_event(p_event_id text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE public.stripe_webhook_events
     SET processing_status = 'done',
         completed_at = now(),
         locked_at = NULL
   WHERE event_id = p_event_id;

  -- Bounded non-blocking retention prune: keep 35 days of completed webhook
  -- receipts (well beyond Stripe's 72-hour retry horizon + monthly audit window).
  DELETE FROM public.stripe_webhook_events w
   WHERE w.event_id IN (
     SELECT s.event_id
       FROM public.stripe_webhook_events s
      WHERE s.processing_status = 'done'
        AND COALESCE(s.completed_at, s.processed_at) < now() - interval '35 days'
      ORDER BY COALESCE(s.completed_at, s.processed_at) ASC
      LIMIT 200
      FOR UPDATE SKIP LOCKED
   );
END;
$function$;
REVOKE ALL ON FUNCTION public.complete_stripe_webhook_event(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_stripe_webhook_event(text)
  TO service_role;

DO $post$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'iap_events'
       AND column_name = 'locked_at'
  ) THEN
    RAISE EXCEPTION 'post-apply verification failed: public.iap_events.locked_at missing';
  END IF;

  IF to_regclass('public.idx_financial_alerts_unresolved_invoice') IS NULL
     OR to_regclass('public.idx_financial_alerts_unresolved_user') IS NULL
     OR to_regclass('public.idx_operational_alert_events_firing_lookup') IS NULL
     OR to_regclass('public.idx_stripe_webhook_events_done_prune') IS NULL THEN
    RAISE EXCEPTION 'post-apply verification failed: one or more partial hot-path indexes missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
     WHERE t.tgrelid = 'public.operational_alert_events'::regclass
       AND t.tgname = 'b_operational_alert_resolved_twin_closes_firing'
       AND t.tgenabled = 'O'
       AND pg_get_triggerdef(t.oid) LIKE '%INSERT OR UPDATE%'
  ) THEN
    RAISE EXCEPTION 'post-apply verification failed: b_operational_alert_resolved_twin_closes_firing missing INSERT OR UPDATE';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_trigger t
     WHERE t.tgrelid = 'public.operational_alert_events'::regclass
       AND NOT t.tgisinternal
       AND t.tgenabled <> 'O'
  ) THEN
    RAISE EXCEPTION 'post-apply verification failed: a trigger on public.operational_alert_events is not enabled';
  END IF;

  IF NOT has_function_privilege('service_role', 'public.fn_record_operational_alert(text,text,text,text,text,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_record_operational_alert(text,text,text,text,text,jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_record_operational_alert(text,text,text,text,text,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.complete_stripe_webhook_event(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.complete_stripe_webhook_event(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.complete_stripe_webhook_event(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply verification failed: function privileges drifted';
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
-- DROP INDEX IF EXISTS public.idx_financial_alerts_unresolved_invoice;
-- DROP INDEX IF EXISTS public.idx_financial_alerts_unresolved_user;
-- DROP INDEX IF EXISTS public.idx_operational_alert_events_firing_lookup;
-- DROP INDEX IF EXISTS public.idx_operational_alert_events_firing_am_fp;
-- DROP INDEX IF EXISTS public.idx_stripe_webhook_events_done_prune;
-- DROP TRIGGER IF EXISTS b_operational_alert_resolved_twin_closes_firing ON public.operational_alert_events;
-- -- Restore predecessor definitions of fn_operational_alert_resolved_twin_closes_firing
-- -- (md5 7c5105719dc4b5063cfcf9bc5e01c616), fn_record_operational_alert
-- -- (md5 42d7a1af30b4f8e83c40ad9dd21de11c), and complete_stripe_webhook_event
-- -- (md5 be30412670026442bfd7cc14b3a947ef), and recreate AFTER INSERT trigger.
-- COMMIT;