-- Production bodies read 2026-12-18 (read-only pg_get_functiondef) for scripts/ci/test-a-hetzner-suspension-is-paged.py.
CREATE OR REPLACE FUNCTION public.fn_ca_owner_page_kind(p_source text, p_alertname text, p_severity text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE
    WHEN p_source = 'ca-stall-watch' AND p_alertname = 'TableStoppedDealing' AND p_severity = 'critical' THEN 'dealing'
    WHEN p_source = 'ca-stall-watch' AND p_alertname = 'TournamentStopNotSettled' AND p_severity = 'critical' THEN 'money'
    WHEN p_source = 'alertmanager' AND p_alertname IN ('SLOTableHasStalled', 'SLOHandsAreNotBeingDealt', 'EngineHandsStopped',
           'EngineLivenessDead', 'EngineDown', 'EngineScrapeDown', 'EngineDiscoveryStalled', 'EngineFleetThroughputCollapsed', 'MttPlayStopped',
           'MttFleetNotDealing', 'TournamentNeverStarted', 'TournamentFleetUnserved', 'PokerTournamentTableNeverStarted') THEN 'dealing'
    WHEN (p_source = 'engine-alerts-backfill' AND p_alertname = 'ClubArenaEngineKillStorm' AND p_severity = 'critical')
      OR (p_source = 'alertmanager' AND p_alertname IN ('EngineRestartedOutsideTheBreak', 'TablesAreReloadingThemselves')) THEN 'restarts'
    WHEN (p_source = 'owner-operational-notifications' AND p_severity = 'critical'
          AND (p_alertname LIKE 'financial\_incident:%' OR p_alertname LIKE 'guarantee\_bank\_short:%'))
      OR (p_source = 'alertmanager' AND p_alertname IN ('UndeclaredTriggerOnAMoneyTable', 'TournamentCompletedUnpaid', 'SpinPrizeUnpaid')) THEN 'money'
    WHEN p_source = 'engine-cutover-watch' AND p_alertname = 'EngineCutoverMissed' AND p_severity = 'critical' THEN 'releases'
    WHEN p_source = 'daily-window' AND p_alertname = 'DailyWindowLobbyCloseKeepsFailing' AND p_severity = 'critical' THEN 'daily_window'
    WHEN p_source = 'migration-install-watch' AND p_alertname = 'MergedMigrationNotInstalled' AND p_severity = 'critical' THEN 'migrations'
    WHEN p_source = 'cutover-readiness-watch' AND p_alertname = 'CutoverReadinessAtRisk' AND p_severity = 'critical' THEN 'cutover_readiness'
    WHEN p_source = 'financial-alerts-backfill' AND p_alertname = 'fn_ca_hand_gap_watch' AND p_severity = 'critical' THEN 'hand_delay'
    WHEN p_source = 'alertmanager' AND p_alertname IN ('DomainRegistrationExpiresWithin21Days', 'DomainRegistrationExpiresWithin7Days') AND p_severity = 'critical' THEN 'domain_renewal'
    WHEN p_source = 'alertmanager' AND p_alertname = 'TlsCertificateExpiresWithin7Days' AND p_severity = 'critical' THEN 'certificate_expiry'
  END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_new_episode CONSTANT interval := interval '3 hours';
  c_reminder CONSTANT interval := interval '12 hours';
  c_flap_window CONSTANT interval := interval '24 hours';
  c_flap_threshold CONSTANT integer := 3;
  c_flap_cooldown CONSTANT interval := interval '6 hours';
  v_table_id text;
  v_tournament_id text;
  v_entity_tag text;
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
               ELSE 'Money Check Failed'
             END;
  -- OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000).
  v_summary := btrim(COALESCE(
      NULLIF(CASE WHEN v_kind = 'hand_delay' THEN format(
        '%s %s hands have been delayed for %s minutes (p95 +%s ms over the %s ms budget).%s',
        NEW.payload->'original_event'->'context'->>'kind', NEW.payload->'original_event'->'context'->>'shape',
        NEW.payload->'original_event'->'context'->>'sustained_minutes',
        NEW.payload->'original_event'->'context'->>'unintended_p95_ms',
        NEW.payload->'original_event'->'context'->>'budget_ms',
        COALESCE(' ' || NULLIF(NEW.payload->'original_event'->'context'->>'attribution', ''), '')) END, ''),
      NULLIF(CASE WHEN v_kind IN ('releases', 'daily_window', 'migrations', 'cutover_readiness') THEN NEW.payload->>'summary' END, ''),
      NULLIF(NEW.payload->'alert'->'annotations'->>'summary', ''),
      NULLIF(NEW.payload->'original_event'->>'summary', ''),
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
    NULLIF(NEW.payload->'original_event'->'context'->>'table_id', ''),
    NULLIF(NEW.payload->'original_event'->>'table_id', ''),
    NULLIF(NEW.payload->'alert'->'labels'->>'table_id', ''));
  v_tournament_id := COALESCE(
    NULLIF(NEW.payload->'original_event'->'context'->>'tournament_id', ''),
    NULLIF(NEW.payload->'original_event'->>'tournament_id', ''),
    NULLIF(NEW.payload->'alert'->'labels'->>'tournament_id', ''));
  v_entity_tag := concat_ws(' ',
    CASE WHEN v_table_id IS NOT NULL AND position(left(v_table_id, 8) in v_summary) = 0
         THEN format('[table %s]', left(v_table_id, 8)) END,
    CASE WHEN v_tournament_id IS NOT NULL AND position(left(v_tournament_id, 8) in v_summary) = 0
         THEN format('[tournament %s]', left(v_tournament_id, 8)) END);
  IF v_entity_tag <> '' THEN
    v_summary := left(v_summary || ' ' || v_entity_tag, 540);
  END IF;

  FOR v_rec IN
    SELECT DISTINCT r.user_id FROM public.ca_incident_recipients r
     WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
  LOOP
    PERFORM public.fn_raise_notification(
      v_rec, 'system', v_title,
      v_summary || CASE WHEN v_state.held_since_page > 0
                        THEN format(' %s more of this kind since the last alert.', v_state.held_since_page)
                        ELSE '' END,
      CASE WHEN v_kind = 'money' THEN '/hub/club-arena/financial-incidents' ELSE '/hub/club-arena' END,
      jsonb_build_object('source', 'owner-real-alert', 'kind', v_kind, 'alert', NEW.alertname,
                         'inbox_id', NEW.id, 'held_since_last_page', v_state.held_since_page,
                         'pages_in_24h', v_next_pages_in_window,
                         'table_id', v_table_id, 'tournament_id', v_tournament_id));
  END LOOP;

  UPDATE public.ca_owner_page_state
     SET last_firing_at = v_now, last_paged_at = v_now, held_since_page = 0,
         pages_sent = pages_sent + 1,
         window_started_at = v_next_window_start,
         pages_in_window = v_next_pages_in_window
   WHERE kind = v_kind;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'fn_ca_a_real_alert_reaches_the_owner failed for %: %', NEW.id, SQLERRM;
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_record_operational_alert(p_source text, p_event_key text, p_alertname text, p_status text, p_severity text, p_payload jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_id bigint;
BEGIN
  -- A repeat delivery bumps the receipt. It never rewrites evidence, and it
  -- never changes a destination the row already names. The one thing it adds
  -- is the destination a row recorded before its writer addressed alerts:
  -- without it, a long-running alert first recorded unaddressed stays out of
  -- the owning lane for as long as it keeps firing.
  --
  -- AN INFORMATIONAL EVENT IS RECORDED INFORMATIONAL (2026-10-15). A row
  -- whose writer says status 'info' AND severity 'info' is a record, not an
  -- incident: the hourly "Accounting Documents Issued (Owner Copy)" summary
  -- (20260927143752) and the per-release receipts of a Post-Deploy episode
  -- (the episode's own firing row is the alert). It lands as 'informational',
  -- which the fleet does not triage, instead of 'new', which it must close by
  -- hand every hour. Everything else still lands 'new'.
  INSERT INTO public.operational_alert_events(source,event_key,alertname,status,severity,payload,investigation_status)
  VALUES(p_source,p_event_key,p_alertname,p_status,p_severity,p_payload,
         CASE WHEN p_status = 'info' AND p_severity = 'info' THEN 'informational' ELSE 'new' END)
  ON CONFLICT (source,event_key) DO UPDATE
  SET last_received_at=clock_timestamp(), delivery_count=operational_alert_events.delivery_count+1,
      payload=CASE
        WHEN jsonb_typeof(operational_alert_events.payload)='object'
         AND NOT (operational_alert_events.payload ? 'target_task_id')
         AND jsonb_typeof(EXCLUDED.payload->'target_task_id')='string'
        THEN operational_alert_events.payload
             || jsonb_build_object('target_task_id',EXCLUDED.payload->'target_task_id')
        ELSE operational_alert_events.payload END
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$
;

