-- Phase 3 Owner Alert Root-Payload Entity Attribution Hardening (2026-12-21):
--   Fixes public.fn_ca_a_real_alert_reaches_the_owner() so operational alert
--   producers that write table_id, tournament_id, or summary directly at the
--   root of NEW.payload (such as ca-stall-watch TableStoppedDealing) or inside
--   NEW.payload->'original_notification'->'data' populate v_table_id,
--   v_tournament_id, [table <8chars>] / [tournament <8chars>] entity tags,
--   data.table_id / data.tournament_id, and deep-linked /hub/club-arena/tournaments/<id>
--   or /hub/club-arena/table/<id> destinations instead of dropping entity context
--   to NULL and falling back to generic /hub/club-arena.
-- @live-proof: (strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'NEW.payload->>''table_id''') > 0)
-- @live-proof: (strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'NEW.payload->>''tournament_id''') > 0)
-- @live-proof: (NOT has_function_privilege('anon', 'public.fn_ca_a_real_alert_reaches_the_owner()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_a_real_alert_reaches_the_owner()', 'EXECUTE'))
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function on operational_alert_events, exercised end-to-end and unwound in $probe_owner_root_entity$ below

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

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
$owner_page$;

REVOKE ALL ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() TO service_role;

DO $probe_owner_root_entity$
DECLARE
  v_rec uuid;
  v_oae_id bigint;
  v_notif record;
  c_tbl constant text := 'aabbccdd-1111-4222-8333-444444444444';
  c_trn constant text := 'eeffbeef-5555-4666-8777-888888888888';
BEGIN
  SELECT r.user_id INTO v_rec
    FROM public.ca_incident_recipients r
   WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
   ORDER BY r.user_id
   LIMIT 1;

  IF v_rec IS NOT NULL AND EXISTS (SELECT 1 FROM public.ca_owner_page_state WHERE kind = 'dealing') THEN
    UPDATE public.ca_owner_page_state
       SET last_firing_at = NULL,
           last_paged_at = NULL,
           held_since_page = 0,
           window_started_at = NULL,
           pages_in_window = 0
     WHERE kind = 'dealing';

    INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload)
    VALUES (
      'ca-stall-watch',
      'probe:root-entity-attribution',
      'TableStoppedDealing',
      'firing',
      'critical',
      jsonb_build_object(
        'table_id', c_tbl,
        'tournament_id', c_trn,
        'alert', jsonb_build_object('annotations', jsonb_build_object('summary', 'Table stopped dealing for 4 minutes.'))
      )
    )
    RETURNING id INTO v_oae_id;

    SELECT n.link, n.message, n.data
      INTO v_notif
      FROM public.notifications n
     WHERE n.user_id = v_rec
       AND n.type = 'system'
       AND (n.data->>'inbox_id') = v_oae_id::text
     LIMIT 1;

    IF v_notif.link IS DISTINCT FROM ('/hub/club-arena/tournaments/' || c_trn) THEN
      RAISE EXCEPTION 'expected tournament deep link, got %', v_notif.link;
    END IF;
    IF v_notif.data->>'table_id' IS DISTINCT FROM c_tbl
       OR v_notif.data->>'tournament_id' IS DISTINCT FROM c_trn THEN
      RAISE EXCEPTION 'expected root table_id/tournament_id in notification data, got %', v_notif.data;
    END IF;
    IF position('[table aabbccdd]' in v_notif.message) = 0
       OR position('[tournament eeffbeef]' in v_notif.message) = 0 THEN
      RAISE EXCEPTION 'expected entity short-id tags in message, got %', v_notif.message;
    END IF;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
END;
$probe_owner_root_entity$;

COMMIT;
