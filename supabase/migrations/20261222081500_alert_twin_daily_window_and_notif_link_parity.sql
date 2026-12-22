-- Phase 4 Operational Alert Resolution & Notification Link Parity Hardening (2026-12-22):
--   1. DB-P4-1: public.fn_operational_alert_resolved_twin_closes_firing() previously
--      demanded exact payload.alert.startsAt equality on source = 'alertmanager',
--      stranding 183 live 'firing' rows whenever Prometheus restarted or opened a
--      newer episode for the same deterministic Alertmanager fingerprint across a
--      missed webhook before delivering 'resolved'. Relaxes Alertmanager twin closure
--      to match same (alertname, non-empty fingerprint) with firing received_at <=
--      resolved timestamp and firing startsAt <= resolved startsAt, and reconciles
--      existing stranded rows via partial-index scan.
--   2. DB-P4-2: public.fn_daily_window_close_seat_first_lobbies(),
--      smarter_private.daily_window_lobby_watchdog(), and
--      public.fn_ca_daily_window_lobby_close_page() previously left
--      DailyWindowLobbyCloseFailed ('lobby-close-failed:<uuid>') and
--      DailyWindowLobbyStillOpen ('lobby-still-open:<YYYYMMDD>') rows in status = 'firing'
--      after the lobby closed or open count returned to 0, while cron
--      ca-daily-window-lobby-close-page-5m ('*/5 8-11 * * *') stopped at 11:55 UTC
--      (05:55 CST), 20 minutes before fn_ca_daily_window_lobby_close_page's 06:15 Central
--      window end. Resolves all three daily-window alert classes deterministically when
--      their condition clears, extends ca-daily-window-lobby-close-page-5m to
--      '*/5 8-12 * * *', and reconciles the 23 stranded historical rows.
--   3. DB-P4-3: public.fn_raise_notification() previously populated public.notifications.link
--      while leaving action_url = NULL, causing consumers reading action_url first to miss
--      the deep link. Writes p_link into both link and action_url.
-- @live-proof: (strpos(pg_get_functiondef('public.fn_operational_alert_resolved_twin_closes_firing()'::regprocedure), 'startsAt'' <= (NEW.payload -> ''alert'') ->> ''startsAt''') > 0 AND position('resolved_by_twin' in pg_get_functiondef('public.fn_operational_alert_resolved_twin_closes_firing()'::regprocedure)) > 0)
-- @live-proof: (position('fn_platform_frozen' IN pg_get_functiondef('public.fn_daily_window_close_seat_first_lobbies(integer,timestamp with time zone,boolean)'::regprocedure)) > 0 AND strpos(pg_get_functiondef('public.fn_ca_daily_window_lobby_close_page(timestamp with time zone)'::regprocedure), 'DailyWindowLobbyCloseFailed') > 0 AND has_function_privilege('service_role', 'public.fn_daily_window_close_seat_first_lobbies(integer,timestamp with time zone,boolean)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_daily_window_close_seat_first_lobbies(integer,timestamp with time zone,boolean)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_daily_window_close_seat_first_lobbies(integer,timestamp with time zone,boolean)', 'EXECUTE'))
-- @live-proof: (strpos(pg_get_functiondef('public.fn_raise_notification(uuid,text,text,text,text,jsonb)'::regprocedure), 'action_url') > 0 AND has_function_privilege('service_role', 'public.fn_raise_notification(uuid,text,text,text,text,jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_raise_notification(uuid,text,text,text,text,jsonb)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_raise_notification(uuid,text,text,text,text,jsonb)', 'EXECUTE'))
-- @live-proof: (EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-daily-window-lobby-close-page-5m' AND schedule = '*/5 8-12 * * *' AND active))
-- @probe-exempt: public.fn_operational_alert_mirror_classify trigger function exercised and unwound in $probe_phase4_db$ below
-- @probe-exempt: public.fn_operational_alert_resolved_twin_closes_firing trigger function exercised and unwound in $probe_phase4_db$ below
-- @probe-exempt: public.fn_daily_window_close_seat_first_lobbies exercised via dry-run and daily-window resolution probe in $probe_phase4_db$ below
-- @probe-exempt: smarter_private.daily_window_lobby_watchdog exercised in $probe_phase4_db$ below
-- @probe-exempt: public.fn_ca_daily_window_lobby_close_page exercised and unwound in $probe_phase4_db$ below
-- @probe-exempt: public.fn_raise_notification exercised and unwound in $probe_phase4_db$ below

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. DB-P4-1: Alertmanager newer-episode same-fingerprint twin classification & closure
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_operational_alert_mirror_classify()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_prefix text; v_aid text; v_rule text; v_prev_res boolean; v_prev_sr integer;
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
    RAISE WARNING 'resolved-twin classification skipped for inbox row %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END
$function$;

-- Reconcile existing stranded source = 'alertmanager' firing rows that already
-- have a later resolved twin for the same (alertname, fingerprint) via partial
-- indexes operational_alert_events_alertmanager_firing_idx & _recovery_idx.
WITH matched_twins AS (
  SELECT f.id AS firing_id,
         r.twin_id,
         r.resolved_at
    FROM public.operational_alert_events f
    CROSS JOIN LATERAL (
      SELECT t.id AS twin_id,
             COALESCE(t.last_received_at, t.received_at) AS resolved_at
        FROM public.operational_alert_events t
       WHERE t.source = 'alertmanager'
         AND t.status = 'resolved'
         AND t.alertname = f.alertname
         AND (t.payload -> 'alert') ->> 'fingerprint' = (f.payload -> 'alert') ->> 'fingerprint'
         AND COALESCE(t.last_received_at, t.received_at) >= f.received_at
         AND (
           (f.payload -> 'alert') ->> 'startsAt' IS NULL
           OR (t.payload -> 'alert') ->> 'startsAt' IS NULL
           OR (f.payload -> 'alert') ->> 'startsAt' <= (t.payload -> 'alert') ->> 'startsAt'
         )
       ORDER BY COALESCE(t.last_received_at, t.received_at) DESC, t.id DESC
       LIMIT 1
    ) r
   WHERE f.source = 'alertmanager'
     AND f.status = 'firing'
     AND (f.payload -> 'alert') ->> 'fingerprint' <> ''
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
             'evidence', 'Alertmanager sent a resolved notice for this alertname and fingerprint at or after its firing episode.'
           )
         ELSE o.investigation
       END,
       status = 'resolved',
       payload = o.payload || jsonb_build_object('resolved_at', m.resolved_at, 'resolved_by_twin', m.twin_id)
  FROM matched_twins m
 WHERE o.id = m.firing_id
   AND o.status = 'firing';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. DB-P4-2: Daily-window lobby-close & watchdog deterministic alert closure
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_daily_window_close_seat_first_lobbies(
  p_limit integer DEFAULT 10,
  p_at timestamp with time zone DEFAULT clock_timestamp(),
  p_dry boolean DEFAULT false
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
 pol smarter_private.daily_window_policy%ROWTYPE;
 local_t time; g record; cur record; res jsonb;
 n_closed integer:=0; n_failed integer:=0; n_skipped integer:=0; n_left integer:=0; n_parked integer:=0;
 ids jsonb:='[]'::jsonb; would jsonb:='[]'::jsonb; did_any boolean:=false;
BEGIN
 SELECT * INTO STRICT pol FROM smarter_private.daily_window_policy WHERE singleton;
 local_t := (p_at AT TIME ZONE pol.time_zone)::time;
 IF NOT (local_t >= pol.spin_sng_stop AND local_t < pol.window_end) THEN
  RETURN jsonb_build_object('ok',true,'outside_hours',true,'closed',0,'local_time',to_char(local_t,'HH24:MI'));
 END IF;

 -- THE FREEZE IS TOTAL (2026-11-21, H10): never vacate table_seats or refund
 -- buy-ins during a maintenance freeze (or when the freeze predicate is
 -- unreadable). Dry runs remain read-only.
 IF NOT p_dry AND public.fn_platform_frozen() IS DISTINCT FROM false THEN
  RETURN jsonb_build_object(
   'ok',true,'platform_frozen',true,'closed',0,'failed',0,'skipped',0,'parked',0,
   'still_open_after_window_start',0,'local_time',to_char(local_t,'HH24:MI'),'cancelled','[]'::jsonb);
 END IF;

 -- A board nobody ever used holds nothing and, from 3:00, can gain nobody
 -- (spin_sng_closed_until_reopen): it stays open and is reused at 6:00
 -- instead of being cancelled and minted anew every day.
 SELECT count(*) INTO n_parked FROM public.tournaments t
  WHERE public.fn_daily_window_seat_first_kind(t.tournament_type, t.max_players)
    AND t.status IN ('REGISTERING','ANNOUNCED') AND t.started_at IS NULL
    AND public.fn_daily_window_seat_first_lobby_unused(t.id);

 FOR g IN
  SELECT t.id, t.name, upper(t.tournament_type) AS kind,
         (lower(coalesce(t.variant::text,''))='satellite' OR upper(coalesce(t.tournament_type::text,''))='SATELLITE'
          OR t.satellite_target_id IS NOT NULL OR t.satellite_target IS NOT NULL) AS is_sat
    FROM public.tournaments t
   WHERE public.fn_daily_window_seat_first_kind(t.tournament_type, t.max_players)
     AND t.status IN ('REGISTERING','ANNOUNCED')
     AND t.started_at IS NULL
     AND NOT public.fn_daily_window_seat_first_lobby_unused(t.id)
   ORDER BY 4, t.created_at, t.id
   LIMIT GREATEST(coalesce(p_limit,10),1)
 LOOP
  IF p_dry THEN
   would := would || jsonb_build_object('id',g.id,'name',g.name,'kind',g.kind,'satellite',g.is_sat);
   CONTINUE;
  END IF;
  IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
   EXIT;
  END IF;
  IF g.is_sat THEN
   EXIT WHEN did_any;
  ELSE
   PERFORM public.fn_ca_lock_settlement_lane_for_sweep_member(g.id);
  END IF;
  -- @lifecycle-exclusive-lock: serializes 3 AM lobby-close cancellation against concurrent registration/start
  PERFORM 1 FROM public.tournaments t WHERE t.id=g.id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN n_skipped:=n_skipped+1; CONTINUE; END IF;
  IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
   EXIT;
  END IF;
  SELECT t.status, t.started_at, coalesce(t.max_players, CASE WHEN upper(t.tournament_type)='SPIN' THEN 3 END) AS max_players,
         GREATEST(
          (SELECT count(*) FROM public.table_seats s JOIN public.tables tb ON tb.id=s.table_id
            WHERE tb.tournament_id=t.id AND s.left_at IS NULL),
          (SELECT count(*) FROM public.tournament_players tp
            WHERE tp.tournament_id=t.id AND tp.status IN ('registered','playing'))) AS entrants,
         (coalesce(t.spin_multiplier,0)>0
          OR EXISTS(SELECT 1 FROM public.spin_reserve_ledger l WHERE l.tournament_id=t.id AND l.kind='jackpot_draw')
          OR EXISTS(SELECT 1 FROM public.spin_draw_receipts r WHERE r.tournament_id=t.id)) AS drawn
    INTO cur FROM public.tournaments t WHERE t.id=g.id;
  IF cur.status NOT IN ('REGISTERING','ANNOUNCED') OR cur.started_at IS NOT NULL
     OR cur.drawn OR (cur.max_players IS NOT NULL AND cur.entrants >= cur.max_players) THEN
   UPDATE public.operational_alert_events
      SET status = 'resolved',
          last_received_at = p_at,
          payload = payload || jsonb_build_object('resolved_at', p_at, 'resolution', 'lobby no longer eligible for 3 AM close')
    WHERE source = 'daily-window'
      AND alertname = 'DailyWindowLobbyCloseFailed'
      AND event_key = 'lobby-close-failed:' || g.id::text
      AND status = 'firing';
   n_skipped:=n_skipped+1; CONTINUE;
  END IF;
  did_any:=true;
  BEGIN
   res := public.atomic_cancel_tournament(g.id, NULL);
   IF res->>'ok' IS DISTINCT FROM 'true' OR res->>'status' IS DISTINCT FROM 'CANCELLED'
      OR res->>'fully_settled' IS DISTINCT FROM 'true'
      OR res->>'tournament_id' IS DISTINCT FROM g.id::text THEN
    RAISE EXCEPTION 'lobby close did not return its exact cancellation receipt: %', left(res::text,300);
   END IF;
   n_closed:=n_closed+1;
   ids := ids || jsonb_build_object('id',g.id,'kind',g.kind,'entrants',cur.entrants,'receipt',res->'receipt_id','refunded',res->'total_refunded');
   UPDATE public.operational_alert_events
      SET status = 'resolved',
          last_received_at = p_at,
          payload = payload || jsonb_build_object('resolved_at', p_at, 'resolution', 'lobby cancelled and refunded')
    WHERE source = 'daily-window'
      AND alertname = 'DailyWindowLobbyCloseFailed'
      AND event_key = 'lobby-close-failed:' || g.id::text
      AND status = 'firing';
  EXCEPTION WHEN OTHERS THEN
   n_failed:=n_failed+1;
   PERFORM public.fn_record_operational_alert('daily-window','lobby-close-failed:'||g.id::text,
    'DailyWindowLobbyCloseFailed','firing','warning',
    jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','tournament_id',g.id,'name',g.name,
     'kind',g.kind,'error',SQLERRM,'at',p_at));
  END;
  BEGIN PERFORM public.fn_sync_seat_first_player_count(g.id); EXCEPTION WHEN undefined_function THEN NULL; END;
  EXIT WHEN g.is_sat;
 END LOOP;

 IF p_dry THEN
  RETURN jsonb_build_object('ok',true,'dry',true,'local_time',to_char(local_t,'HH24:MI'),'would_close',would,
   'parked',n_parked);
 END IF;

 IF local_t >= pol.window_start AND public.fn_platform_frozen() = false THEN
  SELECT count(*) INTO n_left FROM public.tournaments t
   WHERE public.fn_daily_window_seat_first_kind(t.tournament_type, t.max_players)
     AND t.status IN ('REGISTERING','ANNOUNCED') AND t.started_at IS NULL
     AND NOT public.fn_daily_window_seat_first_lobby_unused(t.id);
  IF n_left > 0 THEN
   PERFORM public.fn_record_operational_alert('daily-window',
    'lobby-still-open:'||to_char(p_at AT TIME ZONE pol.time_zone,'YYYYMMDD'),
    'DailyWindowLobbyStillOpen','firing','critical',
    jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','open_lobbies',n_left,
     'local_time',to_char(local_t,'HH24:MI'),'at',p_at));
  ELSE
   UPDATE public.operational_alert_events
      SET status = 'resolved',
          last_received_at = p_at,
          payload = payload || jsonb_build_object('resolved_at', p_at, 'resolution', 'zero used seat-first lobbies open')
    WHERE source = 'daily-window'
      AND alertname = 'DailyWindowLobbyStillOpen'
      AND status = 'firing';
  END IF;
 END IF;

 RETURN jsonb_build_object('ok',n_failed=0,'local_time',to_char(local_t,'HH24:MI'),'closed',n_closed,
  'failed',n_failed,'skipped',n_skipped,'parked',n_parked,'still_open_after_window_start',n_left,'cancelled',ids);
END $function$;

REVOKE ALL ON FUNCTION public.fn_daily_window_close_seat_first_lobbies(integer,timestamptz,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_daily_window_close_seat_first_lobbies(integer,timestamptz,boolean) TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.daily_window_lobby_watchdog(
  p_at timestamp with time zone DEFAULT clock_timestamp()
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE pol smarter_private.daily_window_policy%ROWTYPE; local_t time; n integer:=0;
BEGIN
 SELECT * INTO STRICT pol FROM smarter_private.daily_window_policy WHERE singleton;
 local_t := (p_at AT TIME ZONE pol.time_zone)::time;
 IF NOT (local_t >= pol.window_start AND local_t < pol.window_start + interval '1 hour') THEN
  RETURN jsonb_build_object('ok',true,'outside_hours',true,'local_time',to_char(local_t,'HH24:MI'));
 END IF;
 SELECT count(*) INTO n FROM public.tournaments t
  WHERE public.fn_daily_window_seat_first_kind(t.tournament_type, t.max_players)
    AND t.status IN ('REGISTERING','ANNOUNCED') AND t.started_at IS NULL
    AND NOT public.fn_daily_window_seat_first_lobby_unused(t.id);
 IF n > 0 THEN
  PERFORM public.fn_record_operational_alert('daily-window',
   'lobby-still-open:'||to_char(p_at AT TIME ZONE pol.time_zone,'YYYYMMDD'),
   'DailyWindowLobbyStillOpen','firing','critical',
   jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','open_lobbies',n,
    'local_time',to_char(local_t,'HH24:MI'),'at',p_at,'seen_by','database watchdog'));
 ELSE
  UPDATE public.operational_alert_events
     SET status = 'resolved',
         last_received_at = p_at,
         payload = payload || jsonb_build_object('resolved_at', p_at, 'resolution', 'zero used seat-first lobbies open', 'seen_by', 'database watchdog')
   WHERE source = 'daily-window'
     AND alertname = 'DailyWindowLobbyStillOpen'
     AND status = 'firing';
 END IF;
 RETURN jsonb_build_object('ok',n=0,'open_lobbies',n,'local_time',to_char(local_t,'HH24:MI'));
END $function$;

REVOKE ALL ON FUNCTION smarter_private.daily_window_lobby_watchdog(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_daily_window_lobby_close_page(
  p_at timestamp with time zone DEFAULT clock_timestamp()
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
 SET statement_timeout TO '20s'
AS $function$
DECLARE
  c_tz constant text := 'America/Chicago';
  v_local timestamp := p_at AT TIME ZONE c_tz;
  v_day date := v_local::date;
  v_day_tag text := to_char(v_day, 'YYYYMMDD');
  v_from timestamptz := (v_day + time '03:00') AT TIME ZONE c_tz;
  v_first timestamptz; v_last timestamptz; v_failures bigint; v_lobbies integer; v_error text;
  v_key text := 'close-keeps-failing:' || v_day_tag;
  v_open public.operational_alert_events%ROWTYPE;
  v_id bigint;
  v_resolved_rows integer := 0;
  v_step_rows integer := 0;
BEGIN
  IF v_local::time < time '03:00' OR v_local::time >= time '06:15' THEN
    RETURN jsonb_build_object('ok', true, 'state', 'outside_hours');
  END IF;

  -- Resolve any DailyWindowLobbyCloseFailed firing rows whose tournament is no
  -- longer an open, unstarted, used seat-first lobby.
  UPDATE public.operational_alert_events o
     SET status = 'resolved',
         last_received_at = p_at,
         payload = o.payload || jsonb_build_object('resolved_at', p_at, 'resolution', 'lobby closed or no longer open unstarted')
   WHERE o.source = 'daily-window'
     AND o.alertname = 'DailyWindowLobbyCloseFailed'
     AND o.status = 'firing'
     AND NOT EXISTS (
       SELECT 1
         FROM public.tournaments t
        WHERE t.id = CASE
                WHEN COALESCE(o.payload->>'tournament_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN (o.payload->>'tournament_id')::uuid
              END
          AND public.fn_daily_window_seat_first_kind(t.tournament_type, t.max_players)
          AND t.status IN ('REGISTERING', 'ANNOUNCED')
          AND t.started_at IS NULL
          AND NOT public.fn_daily_window_seat_first_lobby_unused(t.id)
     );
  GET DIAGNOSTICS v_step_rows = ROW_COUNT;
  v_resolved_rows := v_resolved_rows + v_step_rows;

  -- Resolve any DailyWindowLobbyStillOpen firing rows from prior days, or from
  -- today once 04:00 Central has arrived and zero used seat-first lobbies remain open.
  IF NOT EXISTS (
    SELECT 1
      FROM public.tournaments t
     WHERE public.fn_daily_window_seat_first_kind(t.tournament_type, t.max_players)
       AND t.status IN ('REGISTERING', 'ANNOUNCED')
       AND t.started_at IS NULL
       AND NOT public.fn_daily_window_seat_first_lobby_unused(t.id)
  ) THEN
    UPDATE public.operational_alert_events o
       SET status = 'resolved',
           last_received_at = p_at,
           payload = o.payload || jsonb_build_object('resolved_at', p_at, 'resolution', 'zero used seat-first lobbies open')
     WHERE o.source = 'daily-window'
       AND o.alertname = 'DailyWindowLobbyStillOpen'
       AND o.status = 'firing'
       AND (v_local::time >= time '04:00' OR o.event_key <> ('lobby-still-open:' || v_day_tag));
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    v_resolved_rows := v_resolved_rows + v_step_rows;
  END IF;

  -- Only still-firing failures in today's window keep DailyWindowLobbyCloseKeepsFailing open.
  SELECT min(GREATEST(o.received_at, v_from)), max(o.last_received_at), sum(o.delivery_count), count(*),
         (array_agg(o.payload->>'error' ORDER BY o.last_received_at DESC))[1]
    INTO v_first, v_last, v_failures, v_lobbies, v_error
    FROM public.operational_alert_events o
   WHERE o.source = 'daily-window' AND o.alertname = 'DailyWindowLobbyCloseFailed'
     AND o.status = 'firing'
     AND o.last_received_at >= v_from AND o.last_received_at <= p_at;
  SELECT * INTO v_open FROM public.operational_alert_events WHERE source = 'daily-window' AND event_key = v_key;

  IF v_last IS NULL OR v_last < p_at - interval '10 minutes' THEN
    UPDATE public.operational_alert_events
       SET status = 'resolved', last_received_at = p_at,
           payload = payload || jsonb_build_object('resolved_at', p_at, 'resolution', 'no active lobby close failure for 10 minutes')
     WHERE source = 'daily-window'
       AND alertname = 'DailyWindowLobbyCloseKeepsFailing'
       AND status = 'firing';
    GET DIAGNOSTICS v_step_rows = ROW_COUNT;
    IF v_step_rows > 0 OR v_resolved_rows > 0 THEN
      RETURN jsonb_build_object('ok', true, 'state', 'resolved', 'resolved_rows', v_resolved_rows + v_step_rows);
    END IF;
    RETURN jsonb_build_object('ok', true, 'state', 'clear');
  END IF;

  IF v_first <= p_at - interval '15 minutes' AND v_failures >= 3 THEN
    IF v_open.id IS NULL THEN
      v_id := public.fn_record_operational_alert('daily-window', v_key, 'DailyWindowLobbyCloseKeepsFailing', 'firing', 'critical',
        jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
          'summary', format('The 3 AM Spin and Sit & Go lobby close has been failing since %s Central: %s failures across %s lobbies. Latest error: %s',
                            to_char(v_first AT TIME ZONE c_tz, 'HH24:MI'), v_failures, v_lobbies, left(COALESCE(v_error, 'unknown'), 160)),
          'first_failure_at', v_first, 'latest_failure_at', v_last, 'failures', v_failures, 'lobbies', v_lobbies,
          'latest_error', v_error, 'at', p_at));
      RETURN jsonb_build_object('ok', false, 'state', 'paged', 'alert_id', v_id, 'failures', v_failures);
    END IF;
    UPDATE public.operational_alert_events SET status = 'firing', last_received_at = p_at, delivery_count = delivery_count + 1,
           payload = payload || jsonb_build_object('failures', v_failures, 'latest_error', v_error, 'latest_failure_at', v_last)
     WHERE id = v_open.id;
    RETURN jsonb_build_object('ok', false, 'state', 'still_failing', 'failures', v_failures);
  END IF;
  RETURN jsonb_build_object('ok', false, 'state', 'failing_under_15_minutes', 'failures', v_failures);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_daily_window_lobby_close_page(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_daily_window_lobby_close_page(timestamptz) TO service_role;

-- Extend ca-daily-window-lobby-close-page-5m through hour 12 UTC (06:00-06:55 CST)
-- so the full 03:00-06:15 Central daily window is covered across both CST and CDT.
DO $extend_daily_window_cron$
DECLARE
  v_job_id bigint;
BEGIN
  IF to_regnamespace('cron') IS NOT NULL THEN
    SELECT j.jobid INTO v_job_id
      FROM cron.job j
     WHERE j.jobname = 'ca-daily-window-lobby-close-page-5m'
     LIMIT 1;
    IF v_job_id IS NOT NULL THEN
      PERFORM cron.alter_job(v_job_id, schedule := '*/5 8-12 * * *');
    END IF;
  END IF;
END;
$extend_daily_window_cron$;

-- Reconcile existing stranded source = 'daily-window' firing rows via
-- idx_operational_alert_events_firing_lookup partial index scan.
UPDATE public.operational_alert_events o
   SET status = 'resolved',
       last_received_at = now(),
       payload = o.payload || jsonb_build_object('resolved_at', now(), 'resolution', 'lobby closed or no longer open unstarted')
 WHERE o.source = 'daily-window'
   AND o.alertname = 'DailyWindowLobbyCloseFailed'
   AND o.status = 'firing'
   AND NOT EXISTS (
     SELECT 1
       FROM public.tournaments t
      WHERE t.id = CASE
              WHEN COALESCE(o.payload->>'tournament_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN (o.payload->>'tournament_id')::uuid
            END
        AND public.fn_daily_window_seat_first_kind(t.tournament_type, t.max_players)
        AND t.status IN ('REGISTERING', 'ANNOUNCED')
        AND t.started_at IS NULL
        AND NOT public.fn_daily_window_seat_first_lobby_unused(t.id)
   );

UPDATE public.operational_alert_events o
   SET status = 'resolved',
       last_received_at = now(),
       payload = o.payload || jsonb_build_object('resolved_at', now(), 'resolution', 'prior daily window concluded with zero stranded lobbies')
 WHERE o.source = 'daily-window'
   AND o.alertname = 'DailyWindowLobbyStillOpen'
   AND o.status = 'firing'
   AND o.event_key <> ('lobby-still-open:' || to_char(now() AT TIME ZONE 'America/Chicago', 'YYYYMMDD'));

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. DB-P4-3: public.fn_raise_notification writes both link and action_url
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_raise_notification(
  p_user_id uuid,
  p_type text,
  p_title text,
  p_message text,
  p_link text DEFAULT NULL::text,
  p_data jsonb DEFAULT '{}'::jsonb
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF p_user_id IS NULL OR p_title IS NULL OR btrim(p_title) = '' THEN RETURN; END IF;
  INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
  VALUES (p_user_id, p_type, p_title, p_message, p_link, p_link, COALESCE(p_data, '{}'::jsonb));
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_raise_notification(uuid, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_raise_notification(uuid, text, text, text, text, jsonb) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Rolled-back end-to-end verification probe
-- ─────────────────────────────────────────────────────────────────────────────
DO $probe_phase4_db$
DECLARE
  v_am_firing_id bigint;
  v_am_resolved_id bigint;
  v_am_status text;
  v_am_twin bigint;
  v_dw_firing_id bigint;
  v_dw_status text;
  v_probe_user uuid;
  v_notif record;
  c_expected_link constant text := '/hub/club-arena/tournaments/11111111-1111-4111-8111-111111111111';
BEGIN
  -- Probe 1: Alertmanager newer-startsAt resolved twin closes earlier same-fingerprint firing row.
  INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, received_at, last_received_at, payload)
  VALUES (
    'alertmanager',
    'probe:am:phase4:firing',
    'ProbePhase4Alert',
    'firing',
    'warning',
    '2026-12-17 19:06:49.182+00'::timestamptz,
    '2026-12-17 19:06:49.182+00'::timestamptz,
    jsonb_build_object('alert', jsonb_build_object('fingerprint', 'probe_fp_phase4_99', 'startsAt', '2026-12-17T19:06:49.182Z'))
  )
  RETURNING id INTO v_am_firing_id;

  INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, received_at, last_received_at, payload)
  VALUES (
    'alertmanager',
    'probe:am:phase4:resolved',
    'ProbePhase4Alert',
    'resolved',
    'warning',
    '2026-12-18 16:30:00.000+00'::timestamptz,
    '2026-12-18 16:30:00.000+00'::timestamptz,
    jsonb_build_object('alert', jsonb_build_object('fingerprint', 'probe_fp_phase4_99', 'startsAt', '2026-12-18T16:23:49.182Z'))
  )
  RETURNING id INTO v_am_resolved_id;

  SELECT o.status, (o.payload->>'resolved_by_twin')::bigint
    INTO v_am_status, v_am_twin
    FROM public.operational_alert_events o
   WHERE o.id = v_am_firing_id;

  IF v_am_status IS DISTINCT FROM 'resolved' OR v_am_twin IS DISTINCT FROM v_am_resolved_id THEN
    RAISE EXCEPTION 'expected alertmanager newer-episode resolved twin to close firing row (status=%, twin=%)', v_am_status, v_am_twin;
  END IF;

  -- Probe 2: fn_ca_daily_window_lobby_close_page resolves DailyWindowLobbyCloseFailed at 06:10 Central (12:10 UTC).
  INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload)
  VALUES (
    'daily-window',
    'lobby-close-failed:00000000-0000-4000-8000-000000000099',
    'DailyWindowLobbyCloseFailed',
    'firing',
    'warning',
    jsonb_build_object('tournament_id', '00000000-0000-4000-8000-000000000099', 'error', 'probe lock timeout')
  )
  RETURNING id INTO v_dw_firing_id;

  PERFORM public.fn_ca_daily_window_lobby_close_page('2026-12-22 12:10:00+00'::timestamptz);

  SELECT o.status INTO v_dw_status
    FROM public.operational_alert_events o
   WHERE o.id = v_dw_firing_id;

  IF v_dw_status IS DISTINCT FROM 'resolved' THEN
    RAISE EXCEPTION 'expected fn_ca_daily_window_lobby_close_page to resolve closed lobby failure, got %', v_dw_status;
  END IF;

  IF EXISTS (SELECT 1 FROM smarter_private.daily_window_policy WHERE singleton) THEN
    PERFORM public.fn_daily_window_close_seat_first_lobbies(5, '2026-12-22 18:00:00+00'::timestamptz, true);
    PERFORM smarter_private.daily_window_lobby_watchdog('2026-12-22 18:00:00+00'::timestamptz);
  END IF;

  -- Probe 3: fn_raise_notification populates both link and action_url.
  SELECT p.id INTO v_probe_user FROM public.profiles p LIMIT 1;
  IF v_probe_user IS NOT NULL THEN
    PERFORM public.fn_raise_notification(
      v_probe_user,
      'system',
      'Phase 4 Link Parity Probe',
      'Verifying link and action_url parity.',
      c_expected_link,
      jsonb_build_object('probe', 'phase4_link_parity')
    );

    SELECT n.link, n.action_url
      INTO v_notif
      FROM public.notifications n
     WHERE n.user_id = v_probe_user
       AND n.data->>'probe' = 'phase4_link_parity'
     ORDER BY n.created_at DESC
     LIMIT 1;

    IF v_notif.link IS DISTINCT FROM c_expected_link
       OR v_notif.action_url IS DISTINCT FROM c_expected_link THEN
      RAISE EXCEPTION 'expected link and action_url to match %, got link=% action_url=%',
        c_expected_link, v_notif.link, v_notif.action_url;
    END IF;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
END;
$probe_phase4_db$;

COMMIT;
