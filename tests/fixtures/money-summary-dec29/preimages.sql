-- Authentic byte-exact pre-fix production function definitions captured 2026-12-29 from PokerIQ-Production.

CREATE OR REPLACE FUNCTION smarter_private.reliability_one_line(p_text text, p_max integer)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT left(btrim(regexp_replace(replace(coalesce(p_text, ''), U&'\2014', '-'), '[[:cntrl:]]+', ' ', 'g')), p_max)
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_safe_timestamp(p_text text)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE v timestamptz;
BEGIN
  IF p_text IS NULL OR length(p_text) NOT BETWEEN 10 AND 40 THEN RETURN NULL; END IF;
  v := p_text::timestamptz;
  -- Alertmanager writes 0001-01-01 for "no end yet".
  IF v < '2020-01-01'::timestamptz THEN RETURN NULL; END IF;
  RETURN v;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_severity_rank(p_severity text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE lower(p_severity) WHEN 'critical' THEN 3 WHEN 'warning' THEN 2 WHEN 'info' THEN 1 ELSE 0 END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_owner_hears(p_incident_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
  SELECT coalesce((
    SELECT i.incident_class = 'money_integrity'
       AND i.severity = 'critical'
       AND i.source IS DISTINCT FROM 'reliability-drill'
       AND concat_ws(' ', i.source, i.alertname, i.group_key, i.title, i.latest_evidence::text) !~* 'drill'
      FROM smarter_private.reliability_incidents i
     WHERE i.id = p_incident_id), false)
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_classify(p_source text, p_alertname text, p_severity text, p_resolved boolean)
 RETURNS smarter_private.reliability_alert_classes
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
  SELECT c
    FROM smarter_private.reliability_alert_classes c
   WHERE p_source ILIKE c.source_pattern
     AND p_alertname ILIKE c.alertname_pattern
     AND CASE WHEN p_resolved THEN c.is_incident ELSE lower(p_severity) ILIKE c.severity_pattern END
     AND c.job_pattern = '%'
   ORDER BY c.priority, c.id
   LIMIT 1
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_classify(p_source text, p_alertname text, p_severity text, p_resolved boolean, p_job text)
 RETURNS smarter_private.reliability_alert_classes
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
  SELECT c
    FROM smarter_private.reliability_alert_classes c
   WHERE p_source ILIKE c.source_pattern
     AND p_alertname ILIKE c.alertname_pattern
     AND CASE WHEN p_resolved THEN c.is_incident ELSE lower(p_severity) ILIKE c.severity_pattern END
     AND (c.job_pattern = '%' OR coalesce(p_job, '') ILIKE c.job_pattern)
   ORDER BY c.priority, c.id
   LIMIT 1
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_transition(p_incident_id uuid, p_to_status text, p_reason text, p_detail jsonb DEFAULT '{}'::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  v_from text;
  v_detail jsonb := coalesce(p_detail, '{}'::jsonb);
BEGIN
  -- No caller check here on purpose: the intake trigger reaches this function
  -- under whatever role wrote the inbox row. EXECUTE is revoked from every
  -- browser role below, which is the gate.
  SELECT status INTO v_from FROM smarter_private.reliability_incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reliability incident % does not exist', p_incident_id USING ERRCODE = 'P0002';
  END IF;
  IF v_from='stale_unverified' AND p_to_status='verifying'
     AND NOT smarter_private.reliability_proved_source_resolution(p_incident_id) THEN
    RAISE EXCEPTION 'stale incident has no proved same-episode owner source resolution' USING ERRCODE='22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM smarter_private.reliability_legal_transitions t WHERE t.from_status = v_from AND t.to_status = p_to_status) THEN
    RAISE EXCEPTION 'illegal reliability transition % -> % for incident %', v_from, p_to_status, p_incident_id
      USING ERRCODE = '22023';
  END IF;
  UPDATE smarter_private.reliability_incidents
     SET status = p_to_status,
         status_changed_at = clock_timestamp(),
         updated_at = clock_timestamp(),
         -- CLEARED ON A TERMINAL STATUS (20261110224707). Escalation used to
         -- be a latch: set on the way in and never unset, so a recovered
         -- incident kept paging as AI AGENT NEEDED for ever. Only the two
         -- terminal statuses clear it. 'verifying' must not, because
         -- verifying -> escalated is legal and verification can fail;
         -- 'stale_unverified' must not, because that closure is explicitly
         -- unverified. escalation_reason is left as written and every
         -- transition stays in reliability_incident_events, so no history is
         -- lost.
         escalation_state = CASE WHEN p_to_status = 'escalated' THEN 'escalated'
                                 WHEN p_to_status IN ('recovered', 'closed') THEN 'none'
                                 ELSE escalation_state END,
         escalation_reason = CASE WHEN p_to_status = 'escalated' THEN p_reason ELSE escalation_reason END,
         closure_basis = CASE
           WHEN p_to_status = 'stale_unverified' THEN coalesce(v_detail->>'closure_basis', 'unverified')
           WHEN p_to_status = 'verifying' THEN 'resolved_signal'
           -- CLOSURE EVIDENCE (20261111222330): a close may name its basis.
           WHEN p_to_status = 'closed' THEN coalesce(nullif(v_detail->>'closure_basis', ''), closure_basis)
           WHEN p_to_status = 'recovered' THEN closure_basis
           ELSE NULL END,
         resolution_state = CASE WHEN p_to_status IN ('verifying', 'recovered', 'closed') THEN 'none' ELSE resolution_state END,
         -- HOLD-DOWN (20261111222330): leaving the firing statuses ends the
         -- continuous firing a hold-down measures.
         firing_since = CASE WHEN p_to_status IN ('verifying', 'recovered', 'closed', 'stale_unverified') THEN NULL ELSE firing_since END
   WHERE id = p_incident_id;
  INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, from_status, to_status, detail)
  VALUES (p_incident_id, coalesce(v_detail->>'kind', 'transition'), v_from, p_to_status,
          v_detail || jsonb_build_object('reason', p_reason));
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_enqueue_notification(p_incident_id uuid, p_kind text, p_body text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  v_id bigint := nextval('smarter_private.reliability_notifications_id_seq');
  v_seq integer;
  v_severity text;
  v_group text;
  v_state text := 'suppressed_observe';
  v_note text := 'owner_hears_only_money: recorded for agents, not messaged (20261210073140)';
  v_request uuid;
BEGIN
  IF p_incident_id IS NULL THEN
    v_seq := 0;
    v_request := md5('reliability-controller:validation:' || v_id::text)::uuid;
  ELSE
    SELECT severity, group_key INTO STRICT v_severity, v_group FROM smarter_private.reliability_incidents WHERE id = p_incident_id FOR UPDATE;
    SELECT coalesce(max(n.seq), 0) + 1 INTO v_seq FROM smarter_private.reliability_notifications n WHERE n.incident_id = p_incident_id;
    v_request := md5('reliability-controller:' || p_incident_id::text || ':' || v_seq::text)::uuid;
    -- THE OWNER HEARS ONLY MONEY: only a critical money-integrity escalation
    -- waits for the daily summary.
    IF p_kind = 'escalation' AND smarter_private.reliability_owner_hears(p_incident_id) THEN
      v_state := 'queued';
      v_note := NULL;
    END IF;
  END IF;
  -- The row first (with a placeholder), so the digest can count its incidents.
  INSERT INTO smarter_private.reliability_notifications (id, incident_id, seq, kind, request_id, body, state, group_key, last_error)
  VALUES (v_id, p_incident_id, v_seq, p_kind, v_request, coalesce(p_body, 'pending'), v_state, v_group, v_note);
  IF p_incident_id IS NOT NULL THEN
    INSERT INTO smarter_private.reliability_notification_incidents (notification_id, incident_id) VALUES (v_id, p_incident_id);
    IF p_kind = 'reminder' THEN
      INSERT INTO smarter_private.reliability_notification_incidents (notification_id, incident_id)
      SELECT v_id, j.id FROM smarter_private.reliability_incidents j
       WHERE j.group_key = v_group AND j.status = 'escalated' AND j.id <> p_incident_id
       ORDER BY j.opened_at LIMIT 50
      ON CONFLICT DO NOTHING;
    END IF;
    IF p_body IS NULL THEN
      -- The rendered handoff stays on the row for agents to read.
      UPDATE smarter_private.reliability_notifications SET body = smarter_private.reliability_render_escalation(p_incident_id, p_kind, v_id) WHERE id = v_id;
    END IF;
  END IF;
  RETURN v_id;
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_escalate(p_incident_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  i smarter_private.reliability_incidents;
  n smarter_private.reliability_notifications;
  v_hours integer;
  v_hears boolean;
BEGIN
  IF coalesce(current_setting('reliability.replay', true), '') = 'on' THEN
    RAISE EXCEPTION 'RELIABILITY_REPLAY_MAY_NOT_NOTIFY: history is reconciled without escalation' USING ERRCODE = 'RC001';
  END IF;
  PERFORM smarter_private.reliability_transition(p_incident_id, 'escalated', p_reason, jsonb_build_object('kind', 'escalation'));
  SELECT * INTO STRICT i FROM smarter_private.reliability_incidents WHERE id = p_incident_id;
  IF i.source = 'reliability-controller' AND i.alertname = 'ReliabilityDeliveryFailing' THEN
    -- A message about not being able to send messages is a loop.
    INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)
    VALUES (i.id, 'notification_withheld', jsonb_build_object('reason', 'delivery failures are never announced through delivery'));
    RETURN;
  END IF;
  SELECT reminder_hours INTO STRICT v_hours FROM smarter_private.reliability_settings WHERE id;
  v_hears := smarter_private.reliability_owner_hears(p_incident_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('reliability-group:' || i.group_key, 0));
  IF v_hears THEN
    SELECT * INTO n FROM smarter_private.reliability_notifications x
     WHERE x.group_key = i.group_key AND x.kind = 'escalation' AND x.state = 'queued'
     ORDER BY x.id DESC LIMIT 1
     FOR UPDATE;
  ELSE
    SELECT * INTO n FROM smarter_private.reliability_notifications x
     WHERE x.group_key = i.group_key AND x.kind IN ('escalation', 'reminder')
       AND x.created_at > clock_timestamp() - make_interval(hours => v_hours)
     ORDER BY x.id DESC LIMIT 1
     FOR UPDATE;
  END IF;
  IF NOT FOUND THEN
    PERFORM smarter_private.reliability_enqueue_notification(p_incident_id, 'escalation');
    RETURN;
  END IF;
  INSERT INTO smarter_private.reliability_notification_incidents (notification_id, incident_id)
  VALUES (n.id, i.id) ON CONFLICT DO NOTHING;
  INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)
  VALUES (i.id, 'escalation_attached', jsonb_build_object('notification_id', n.id, 'lead_incident_id', n.incident_id));
  -- A record nobody has tried to send yet can still say how many it covers.
  IF n.state IN ('queued', 'rate_limited', 'suppressed_observe') AND n.attempts = 0 THEN
    UPDATE smarter_private.reliability_notifications SET body = smarter_private.reliability_render_escalation(n.incident_id, n.kind, n.id) WHERE id = n.id;
  END IF;
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_payload_id(p_labels jsonb, p_payload jsonb, p_key text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT left(v.value #>> '{}', 120)
    FROM (VALUES (1, p_labels -> p_key),
                 (2, p_payload -> p_key),
                 (3, p_payload #> ARRAY['original_event', 'context', p_key]),
                 (4, p_payload #> ARRAY['original_incident', p_key]),
                 (5, p_payload #> ARRAY['original_incident', 'metadata', p_key]),
                 (6, p_payload #> ARRAY['original_notification', 'data', p_key])) AS v(ord, value)
   WHERE jsonb_typeof(v.value) = 'string' AND v.value #>> '{}' <> ''
   ORDER BY v.ord
   LIMIT 1
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_normalize_alertname(p_alertname text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT left(regexp_replace(
           regexp_replace(p_alertname, '^((drift_incident|financial_alerts|financial_incident):)+', ''),
           ' is (critical|warning|info)$', ''), 240)
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_source_family(p_source text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT regexp_replace(p_source, '-(backfill|updates)$', '')
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_apply_signal(p_class text, p_escalate_immediately boolean, p_default_severity text, p_source_family text, p_alertname text, p_normalized_name text, p_status text, p_severity text, p_scope jsonb, p_evidence jsonb, p_engine_release text, p_member_key text, p_resolvable boolean, p_event_at timestamp with time zone, p_observation_id bigint, p_episode text, p_episode_at timestamp with time zone, p_received_at timestamp with time zone)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  v_fp text := md5(p_class || '|' || p_source_family || '|' || p_alertname || '|' || coalesce(p_scope, '{}'::jsonb)::text);
  v_severity text := CASE WHEN smarter_private.reliability_severity_rank(p_severity) > 0 THEN lower(p_severity)
                          ELSE coalesce(nullif(p_default_severity, ''), 'warning') END;
  v_resolved boolean := p_status = 'resolved';
  m smarter_private.reliability_alert_members;
  v_known boolean;
  v_fresh boolean;
  v_created boolean := false;
  v_policy boolean := false;
  v_upgraded boolean := false;
  v_prior smarter_private.reliability_incidents;
  i smarter_private.reliability_incidents;
  v_disposition text := 'applied';
  v_why text := 'stale';
  v_uncertain boolean := false;
  v_try integer := 0;
  -- Set only by this migration's one-time admission of skipped inbox rows.
  v_replay boolean := coalesce(current_setting('reliability.replay', true), '') = 'on';
  v_rows integer;
  -- HOLD-DOWN (20261111222330): the class row this delivery matched, read
  -- with the same arguments reliability_ingest_alert classified it with.
  v_hold smarter_private.reliability_alert_classes;
  v_hold_on boolean := false;
  v_flaps integer := 0;
  v_refired boolean := false;
  -- ONE HOST OUTAGE, ONE INCIDENT (20261208225116).
  v_host_fp text;
  v_host text;
BEGIN
  -- ONE HOST OUTAGE, ONE INCIDENT (20261208225116): a producer that runs on
  -- a host (smarter_private.reliability_producer_hosts, declared data) cannot
  -- report while that host is down, and what it reports right then is the
  -- outage seen from another side. While the host's heartbeat is missing
  -- (host_heartbeats.silence_event_key set) and its HostHeartbeatMissing
  -- member is firing on an open incident, a NEW firing record from such a
  -- producer joins that incident: one incident, one escalation. A record
  -- already known keeps its own incident (identity, not name), a resolve
  -- never moves, and with the host up nothing changes.
  IF p_status <> 'resolved'
     AND NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_members x WHERE x.member_key = p_member_key) THEN
    SELECT hi.fingerprint, ph.host INTO v_host_fp, v_host
      FROM smarter_private.reliability_producer_hosts ph
      JOIN smarter_private.host_heartbeats hb
        ON hb.host = ph.host AND hb.expected AND hb.silence_event_key IS NOT NULL
      JOIN smarter_private.reliability_alert_members hm
        ON hm.member_key = 'host-heartbeat:' || hb.silence_event_key AND hm.status = 'firing'
      JOIN smarter_private.reliability_incidents hi
        ON hi.fingerprint = hm.fingerprint AND hi.status <> 'closed'
     WHERE ph.source = coalesce(p_evidence->>'raw_source', p_source_family)
       AND p_member_key <> 'host-heartbeat:' || hb.silence_event_key
     ORDER BY hi.created_at DESC
     LIMIT 1;
    IF v_host_fp IS NOT NULL THEN
      v_fp := v_host_fp;
    END IF;
  END IF;
  -- ONE INCIDENT, ONE LOCK ORDER (20261118153245): every delivery of one
  -- incident takes this transaction lock on the incident's fingerprint BEFORE
  -- it locks its member row or the incident row. Section 1 below locks the
  -- member and section 2 the incident; without this lock two transactions
  -- resolving alerts of one incident deadlocked (40P01) member -> incident ->
  -- member. A member's fingerprint is written once and never updated.
  PERFORM pg_advisory_xact_lock(hashtextextended('reliability-incident-fingerprint:' || coalesce(
    (SELECT x.fingerprint FROM smarter_private.reliability_alert_members x WHERE x.member_key = p_member_key),
    v_fp), 0));
  -- JOB-SCOPED ROUTE MATCHING (20261202180430): pass scope.jobname / labels.job
  v_hold := smarter_private.reliability_classify(
    coalesce(p_evidence->>'raw_source', p_source_family), p_normalized_name, p_severity, p_status = 'resolved',
    coalesce(p_scope->>'jobname', p_evidence->'labels'->>'job')
  );
  v_hold_on := v_hold.id IS NOT NULL AND v_hold.hold_down_seconds IS NOT NULL;
  -- 1. The record. One row per concrete alert; a record already known keeps
  --    the incident it belongs to (identity, not name). Its state moves only
  --    forward, and "forward" is decided on one clock: the episode when both
  --    sides name one, the database receipt time otherwise.
  INSERT INTO smarter_private.reliability_alert_members
    (member_key, fingerprint, status, resolvable, episode, episode_at, last_event_at, last_received_at, last_firing_at, last_firing_received_at)
  VALUES (p_member_key, v_fp, p_status, p_resolvable, p_episode, p_episode_at, p_event_at, p_received_at,
          CASE WHEN v_resolved THEN NULL ELSE p_event_at END, CASE WHEN v_resolved THEN NULL ELSE p_received_at END)
  ON CONFLICT (member_key) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  v_known := v_rows = 0;
  SELECT * INTO STRICT m FROM smarter_private.reliability_alert_members WHERE member_key = p_member_key FOR UPDATE;
  IF NOT v_known THEN
    v_fresh := true;
  ELSE
    v_fp := m.fingerprint;
    IF v_resolved THEN
      IF m.status <> 'firing' THEN
        v_fresh := false; v_why := 'resolved_already';
      ELSIF p_episode IS NOT NULL AND m.episode IS NOT NULL THEN
        v_fresh := p_episode = m.episode; v_why := 'resolved_older_episode';
      ELSIF m.last_firing_received_at IS NULL OR p_received_at = m.last_firing_received_at THEN
        -- No episode and no usable receipt order: do not guess.
        v_fresh := false; v_why := 'resolution_order_unknown'; v_uncertain := true;
      ELSE
        v_fresh := p_received_at > m.last_firing_received_at;
        v_why := 'resolved_before_last_firing_receipt';
      END IF;
    ELSIF p_episode_at IS NOT NULL AND m.episode_at IS NOT NULL THEN
      v_fresh := p_episode_at > m.episode_at OR (p_episode = m.episode AND m.status = 'firing');
    ELSE
      v_fresh := p_received_at >= m.last_received_at;
    END IF;
    IF v_fresh THEN
      UPDATE smarter_private.reliability_alert_members
         SET status = p_status, resolvable = p_resolvable, last_event_at = p_event_at, last_received_at = p_received_at,
             episode = CASE WHEN v_resolved THEN episode ELSE p_episode END,
             episode_at = CASE WHEN v_resolved THEN episode_at ELSE p_episode_at END,
             last_firing_at = CASE WHEN v_resolved THEN last_firing_at ELSE p_event_at END,
             last_firing_received_at = CASE WHEN v_resolved THEN last_firing_received_at ELSE p_received_at END
       WHERE member_key = p_member_key;
    END IF;
  END IF;

  -- 2. The open incident for this fingerprint, created for a fresh firing.
  LOOP
    v_try := v_try + 1;
    SELECT * INTO i FROM smarter_private.reliability_incidents WHERE fingerprint = v_fp AND status <> 'closed' FOR UPDATE;
    EXIT WHEN FOUND OR v_resolved OR NOT v_fresh OR v_try > 3;
    SELECT * INTO v_prior FROM smarter_private.reliability_incidents
     WHERE fingerprint = v_fp AND status = 'closed' ORDER BY created_at DESC LIMIT 1;
    INSERT INTO smarter_private.reliability_incidents
      (fingerprint, incident_class, title, severity, source, alertname, group_key, related_incident_id, scope,
       first_observed_at, last_observed_at, last_firing_at, last_firing_received_at, opened_at, occurrence_count,
       latest_evidence, engine_release, recurrence_count, class_rule_id, firing_since)
    VALUES
      (v_fp, p_class, smarter_private.reliability_one_line(p_normalized_name, 120) || ' (' || replace(p_class, '_', ' ') || ')',
       v_severity, p_source_family, p_alertname, p_class || '|' || p_normalized_name,
       -- A wrapper that names no record is linked, never merged.
       CASE WHEN p_alertname <> p_normalized_name THEN (
         SELECT r.id FROM smarter_private.reliability_incidents r
          WHERE r.alertname = p_normalized_name AND r.scope = coalesce(p_scope, '{}'::jsonb) AND r.status <> 'closed'
          ORDER BY r.created_at DESC LIMIT 1) END,
       coalesce(p_scope, '{}'::jsonb),
       p_event_at, p_event_at, p_event_at, p_received_at, p_event_at, 1,
       coalesce(p_evidence, '{}'::jsonb), p_engine_release,
       CASE WHEN v_prior.id IS NOT NULL AND v_prior.status_changed_at > clock_timestamp() - interval '24 hours'
            THEN v_prior.recurrence_count + 1 ELSE 0 END,
       v_hold.id, p_event_at)
    ON CONFLICT (fingerprint) WHERE status <> 'closed' DO NOTHING
    RETURNING * INTO i;
    IF FOUND THEN
      v_created := true;
      INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, to_status, detail)
      VALUES (i.id, 'opened', 'investigating',
              jsonb_build_object('previous_incident_id', v_prior.id, 'recurrence_count', i.recurrence_count));
      IF i.recurrence_count > 0 THEN
        INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, to_status, detail)
        VALUES (i.id, 'recurrence', 'investigating', jsonb_build_object('previous_incident_id', v_prior.id));
      END IF;
      IF v_replay THEN
        -- Opened from history: no policy runs until a live delivery arrives.
        UPDATE smarter_private.reliability_incidents SET awaiting_live_delivery = true WHERE id = i.id
        RETURNING * INTO i;
        v_disposition := 'reconciled';
      END IF;
      EXIT;
    END IF;
  END LOOP;

  IF i.id IS NULL THEN
    -- Nothing open. A resolved row for a closed incident is kept against it
    -- and reopens nothing; a stale or orphan delivery is only an observation.
    IF v_resolved THEN
      SELECT * INTO v_prior FROM smarter_private.reliability_incidents
       WHERE fingerprint = v_fp AND status = 'closed' ORDER BY created_at DESC LIMIT 1;
      IF FOUND THEN
        INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)
        VALUES (v_prior.id, 'late_resolved', jsonb_build_object('observation_id', p_observation_id, 'event_at', p_event_at));
        UPDATE smarter_private.reliability_observations SET incident_id = v_prior.id, disposition = 'late_resolved' WHERE id = p_observation_id;
        RETURN v_prior.id;
      END IF;
      UPDATE smarter_private.reliability_observations SET disposition = 'resolved_without_incident' WHERE id = p_observation_id;
    ELSE
      UPDATE smarter_private.reliability_observations SET disposition = 'stale' WHERE id = p_observation_id;
    END IF;
    RETURN NULL;
  END IF;

  -- The evidence reference of an escalation reads this.
  UPDATE smarter_private.reliability_observations SET incident_id = i.id WHERE id = p_observation_id;
  IF v_host_fp IS NOT NULL AND NOT v_known THEN
    INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)
    VALUES (i.id, 'host_outage_member', jsonb_build_object(
      'host', v_host, 'member_key', p_member_key, 'source', coalesce(p_evidence->>'raw_source', p_source_family),
      'alertname', p_alertname, 'severity', lower(p_severity), 'event_at', p_event_at,
      'reason', 'its producer runs on ' || v_host || ', whose heartbeat is missing'));
  END IF;

  IF NOT v_fresh THEN
    -- Kept as an observation; no state changes.
    v_disposition := v_why;
    UPDATE smarter_private.reliability_incidents
       SET last_observed_at = greatest(last_observed_at, p_event_at),
           engine_release = coalesce(engine_release, p_engine_release),
           updated_at = clock_timestamp()
     WHERE id = i.id;
  ELSIF v_resolved THEN
    UPDATE smarter_private.reliability_incidents
       SET last_observed_at = greatest(last_observed_at, p_event_at),
           engine_release = coalesce(p_engine_release, engine_release),
           updated_at = clock_timestamp()
     WHERE id = i.id;
    IF NOT v_known OR m.last_firing_at IS NULL OR m.last_firing_at < i.opened_at THEN
      -- Not a record this episode saw firing: it resolves nothing here, and
      -- whether it speaks for this incident cannot be established.
      v_disposition := 'resolved_not_of_this_episode';
      v_uncertain := i.status IN ('investigating', 'recovering', 'contained', 'escalated');
    ELSE
      UPDATE smarter_private.reliability_incidents
         SET last_resolved_at = greatest(coalesce(last_resolved_at, p_received_at), p_received_at)
       WHERE id = i.id;
      IF EXISTS (SELECT 1 FROM smarter_private.reliability_alert_members x
                  WHERE x.fingerprint = v_fp AND x.status = 'firing' AND x.resolvable AND x.last_firing_at >= i.opened_at) THEN
        v_disposition := 'resolved_others_still_firing';
      ELSIF i.status IN ('investigating', 'recovering', 'contained', 'escalated')
         OR (i.status='stale_unverified' AND smarter_private.reliability_proved_source_resolution(i.id)) THEN
        -- original_owner_resolve_after_stale_v1: fresh same-episode branch only.
        PERFORM smarter_private.reliability_transition(i.id, 'verifying', 'the alert resolved',
          jsonb_strip_nulls(jsonb_build_object('kind', 'resolved_signal', 'event_at', p_event_at, 'episode', p_episode, 'engine_release', p_engine_release)));
      END IF;
    END IF;
  ELSIF NOT v_created AND v_replay THEN
    -- Reconciled history: counted and timed against the incident, nothing else.
    -- No transition, no recurrence, no escalation, no notification.
    UPDATE smarter_private.reliability_incidents
       SET occurrence_count = occurrence_count + 1,
           last_observed_at = greatest(last_observed_at, p_event_at),
           last_firing_at = greatest(coalesce(last_firing_at, p_event_at), p_event_at),
           latest_evidence = CASE WHEN p_received_at >= coalesce(last_firing_received_at, p_received_at)
                                  THEN coalesce(p_evidence, latest_evidence) ELSE latest_evidence END,
           last_firing_received_at = greatest(coalesce(last_firing_received_at, p_received_at), p_received_at),
           updated_at = clock_timestamp()
     WHERE id = i.id;
    v_disposition := 'reconciled';
  ELSIF NOT v_created THEN
    IF i.awaiting_live_delivery THEN
      -- The first live delivery after reconciliation: normal policy starts here.
      UPDATE smarter_private.reliability_incidents SET awaiting_live_delivery = false WHERE id = i.id;
      INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)
      VALUES (i.id, 'live_delivery_after_reconciliation', jsonb_build_object('observation_id', p_observation_id, 'event_at', p_event_at));
      v_policy := true;
    END IF;
    v_upgraded := smarter_private.reliability_severity_rank(v_severity) > smarter_private.reliability_severity_rank(i.severity);
    UPDATE smarter_private.reliability_incidents
       SET occurrence_count = occurrence_count + 1,
           last_observed_at = greatest(last_observed_at, p_event_at),
           last_firing_at = greatest(coalesce(last_firing_at, p_event_at), p_event_at),
           last_firing_received_at = greatest(coalesce(last_firing_received_at, p_received_at), p_received_at),
           latest_evidence = coalesce(p_evidence, latest_evidence),
           engine_release = coalesce(p_engine_release, engine_release),
           severity = CASE WHEN v_upgraded THEN v_severity ELSE severity END,
           recurrence_count = recurrence_count + CASE WHEN i.status IN ('recovered', 'stale_unverified') THEN 1 ELSE 0 END,
           opened_at = CASE WHEN i.status IN ('recovered', 'stale_unverified') THEN p_event_at ELSE opened_at END,
           -- HOLD-DOWN (20261111222330): the class row of the latest delivery,
           -- and the start of the current continuous firing (a resolve clears
           -- it in reliability_transition; the next firing starts it again).
           class_rule_id = coalesce(v_hold.id, class_rule_id),
           firing_since = CASE WHEN i.status IN ('verifying', 'recovered', 'stale_unverified') OR i.firing_since IS NULL
                               THEN p_event_at ELSE firing_since END,
           updated_at = clock_timestamp()
     WHERE id = i.id;
    v_refired := i.status IN ('verifying', 'recovered', 'stale_unverified');
    IF i.status = 'recovered' OR (i.status = 'stale_unverified' AND i.escalation_state <> 'escalated') THEN
      PERFORM smarter_private.reliability_transition(i.id, 'investigating', 'the alert fired again',
        jsonb_build_object('kind', 'recurrence', 'event_at', p_event_at, 'from', i.status));
      v_policy := true;
    ELSIF i.status = 'stale_unverified' THEN
      PERFORM smarter_private.reliability_transition(i.id, 'escalated', coalesce(i.escalation_reason, 'no eligible recovery'),
        jsonb_build_object('kind', 'recurrence', 'event_at', p_event_at, 'from', i.status));
    ELSIF i.status = 'verifying' THEN
      -- Fired again before recovery was confirmed: back where it was, and no
      -- second escalation for the same episode.
      PERFORM smarter_private.reliability_transition(i.id,
        CASE WHEN i.escalation_state = 'escalated' THEN 'escalated' ELSE 'investigating' END,
        coalesce(i.escalation_reason, 'the alert fired again while verifying'),
        jsonb_build_object('kind', 'refire', 'event_at', p_event_at));
    END IF;
  END IF;

  -- 3. Stage B escalation policy at creation, recurrence or a rise to critical.
  --    HOLD-DOWN (20261111222330). A class row with hold_down_seconds does
  --    not escalate on arrival. It escalates once the incident has stayed
  --    firing hold_down_seconds (firing_since; every resolve resets it), or
  --    has started hold_down_flaps firing episodes inside
  --    hold_down_flap_window_seconds. Until then it is held: status
  --    investigating, one 'hold_down' event per episode, nothing sent. A held
  --    incident that keeps firing with no further delivery is escalated by
  --    the existing tick step 1, which reads the same row. Every other class
  --    keeps the Stage B rule exactly.
  IF v_fresh AND NOT v_resolved AND NOT v_replay AND (v_created OR v_policy OR v_upgraded OR v_hold_on) THEN
    SELECT * INTO i FROM smarter_private.reliability_incidents WHERE id = i.id;
    IF i.status = 'investigating'
       AND NOT EXISTS (SELECT 1 FROM smarter_private.reliability_runbooks r
                        WHERE r.enabled AND r.eligibility->>'incident_class' = i.incident_class) THEN
      IF NOT v_hold_on THEN
        IF (v_created OR v_policy OR v_upgraded) AND (i.severity = 'critical' OR p_escalate_immediately) THEN
          PERFORM smarter_private.reliability_escalate(i.id, 'no eligible recovery');
        END IF;
      ELSE
        IF v_hold.hold_down_flaps IS NOT NULL THEN
          v_flaps := smarter_private.reliability_episode_count(i.fingerprint,
            clock_timestamp() - make_interval(secs => v_hold.hold_down_flap_window_seconds));
        END IF;
        IF v_hold.hold_down_flaps IS NOT NULL AND v_flaps >= v_hold.hold_down_flaps THEN
          PERFORM smarter_private.reliability_escalate(i.id,
            format('no eligible recovery: fired %s times in %s seconds (hold-down)', v_flaps, v_hold.hold_down_flap_window_seconds));
        ELSIF (i.severity = 'critical' OR p_escalate_immediately)
              AND i.firing_since IS NOT NULL
              AND i.firing_since <= p_received_at - make_interval(secs => v_hold.hold_down_seconds) THEN
          PERFORM smarter_private.reliability_escalate(i.id,
            format('no eligible recovery: still firing after %s seconds (hold-down)', v_hold.hold_down_seconds));
        ELSIF v_created OR v_policy OR v_upgraded OR v_refired THEN
          INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)
          VALUES (i.id, 'hold_down', jsonb_build_object(
            'class_rule_id', v_hold.id, 'hold_down_seconds', v_hold.hold_down_seconds,
            'firing_since', i.firing_since,
            'escalates_at', i.firing_since + make_interval(secs => v_hold.hold_down_seconds),
            'episodes_in_window', v_flaps, 'hold_down_flaps', v_hold.hold_down_flaps,
            'hold_down_flap_window_seconds', v_hold.hold_down_flap_window_seconds));
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_uncertain AND v_resolved AND i.resolution_state <> 'uncertain' THEN
    UPDATE smarter_private.reliability_incidents SET resolution_state = 'uncertain', updated_at = clock_timestamp() WHERE id = i.id;
    INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)
    VALUES (i.id, 'resolution_uncertain',
            jsonb_build_object('observation_id', p_observation_id, 'why', v_disposition, 'status_kept', i.status));
  END IF;

  UPDATE smarter_private.reliability_observations SET disposition = v_disposition WHERE id = p_observation_id;
  RETURN i.id;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_escalate_reconcile_criticals(p_lookback interval DEFAULT '36:00:00'::interval)
 RETURNS TABLE(considered integer, filed integer, superseded integer, unmeasurable integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r        record;
  m        record;
  v_seen   integer := 0;
  v_filed  integer := 0;
  v_super  integer := 0;
  v_unmeas integer := 0;
  v_id     uuid;
  v_class  text;
  v_drift  numeric;
  v_exp    numeric;
  v_act    numeric;
  v_state  text;
BEGIN
  FOR r IN
    -- Newest row per entity. An entity critical for a week must not raise
    -- seven incidents; fn_ca_raise_drift_incident counts the recurrence.
    /* THE NEWEST ROW DECIDES, NOT THE NEWEST CRITICAL ROW (2026-09-08).
       The severity filter used to sit in this WHERE, so DISTINCT ON picked
       the newest CRITICAL row per entity rather than the newest row - and
       an entity whose latest reading is ok kept re-escalating its last
       critical for the whole lookback. Deep Stack Society read ok at
       13:01:35 and was escalated again at 13:52 from a 2026-09-07 row.
       Every fix in this repo was being undone on the board for 36 hours. */
    SELECT * FROM (
      SELECT DISTINCT ON (l.entity_type, l.entity_id)
             l.entity_type, l.entity_id, l.drift, l.ledger_balance,
             l.stored_balance, l.run_date, l.metadata, l.severity, l.created_at
        FROM public.ledger_reconcile_log l
       WHERE l.created_at >= now() - p_lookback
       ORDER BY l.entity_type, l.entity_id, l.created_at DESC
    ) newest WHERE newest.severity = 'critical'
  LOOP
    v_seen := v_seen + 1;

    /* AND THE NEWEST ROW IS STILL ONLY A MEMORY (2026-09-21).
       reconcile_ledger_nightly runs every six hours; this runs every hour.
       So for up to six hours after a fix lands, the newest row is a PRE-FIX
       critical and there is no later row to overrule it - the 2026-09-08
       guard above cannot help, because it needs a newer reading to exist.
       On 2026-09-21 that re-raised Deep Stack Society's +2624.78 treasury
       drift as ee2a3395 at 01:52, 47 minutes after migration
       20260921005621 had fixed it and c4261d89 had been resolved.
       So: MEASURE IT AGAIN before filing anything. */
    SELECT * INTO m FROM public.fn_ca_remeasure_entity(r.entity_type, r.entity_id);

    IF m.measurable AND m.severity IS DISTINCT FROM 'critical' THEN
      -- The stored row is stale and the condition is gone. Do not file.
      -- For reporting-only open incidents, surface remeasured_clean=true without auto-closing.
      UPDATE public.ca_drift_incidents
         SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
               'remeasured', 'ok',
               'remeasured_clean', true,
               'remeasured_at', now()
             )
       WHERE layer = 'reporting'
         AND status = 'open'
         AND entity_type = r.entity_type
         AND entity_id = r.entity_id;
      v_super := v_super + 1;
      RAISE NOTICE
        'escalator: % % superseded - stored row of % said critical, re-measure says % (ledger %, stored %)',
        r.entity_type, r.entity_id, r.created_at, m.severity, m.ledger_balance, m.stored_balance;
      CONTINUE;
    END IF;

    IF m.measurable THEN
      -- Still critical. File on the FRESH numbers, not the remembered ones.
      v_state := 'critical';
      v_exp   := m.ledger_balance;
      v_act   := m.stored_balance;
      v_drift := ABS(m.stored_balance - m.ledger_balance);
    ELSE
      -- COULD NOT TELL. File, because a stored critical that nobody can
      -- re-measure is not evidence of health - but say on the incident that
      -- it rests on history, so a reader is not misled into thinking it was
      -- confirmed.
      v_unmeas := v_unmeas + 1;
      v_state  := 'unavailable';
      v_exp    := r.ledger_balance;
      v_act    := r.stored_balance;
      v_drift  := COALESCE(r.drift, 0);
    END IF;

    -- Map onto the classifications the estate already routes on rather than
    -- inventing one; an unknown value silently becomes 'unknown' upstream.
    v_class := CASE r.entity_type
      WHEN 'club_treasury'       THEN 'treasury_error'
      WHEN 'frozen_wallets_pool' THEN 'unauthorized_adjustment'
      ELSE 'ledger_imbalance'
    END;

    v_id := public.fn_ca_raise_drift_incident(
      -- the same source the trigger files under, so one detector owns it.
      -- fn_ca_reconcile_log_to_incident reads COALESCE(source, kind); this
      -- read COALESCE(source, entity_type) until 2026-10-08, so a rake_law
      -- over_spec finding was over_spec from the trigger and rake_law from
      -- here: two classes for one finding, and the second name went round
      -- the first one's storm cap.
      'ledger_reconcile_log:' || COALESCE(r.metadata->>'source', r.metadata->>'kind', r.entity_type),
      v_class,
      'critical',
      -- the same key fn_ca_reconcile_log_to_incident builds, so this folds
      -- onto the incident that already exists rather than twinning it
      'lrl:' || r.entity_type || ':' || COALESCE(r.entity_id::text, '-') || ':' ||
        COALESCE(r.metadata->>'exit_id', r.metadata->>'hand_history_id',
                 r.metadata->>'hand_id', r.metadata->>'escrow_id', ''),
      v_drift,
      v_exp,
      v_act,
      -- MUST be one of ledger/projection/cache/reporting/settlement/unknown.
      -- 'database' is not, and passing it is what made 901 calls vanish.
      'ledger',
      r.entity_type,
      r.entity_id,
      CASE WHEN r.entity_type = 'club_treasury' THEN r.entity_id END,
      NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      CASE WHEN r.entity_type = 'rake_law'
        THEN 'The rake-law monitor reported a critical finding about recorded rake and the rake specification. This finding alone does not establish a stored-balance/journal disagreement.'
        ELSE 'reconcile_ledger_nightly reported a critical drift for this '
          || r.entity_type || ': the stored balance and the journal disagree.'
      END,
      false,
      COALESCE(r.metadata, '{}'::jsonb)
        || jsonb_build_object('run_date', r.run_date,
                              'escalated_by', 'fn_ca_escalate_reconcile_criticals',
                              'stored_row_at', r.created_at,
                              'remeasured', v_state,
                              'remeasured_at', now())
    );

    -- NULL means the incident was not filed. Today that is almost always
    -- fn_ca_is_midway_scope declining an entity outside the piloted union,
    -- which is deliberate; anything else now leaves a row in
    -- ca_incident_file_failures instead of disappearing.
    IF v_id IS NOT NULL THEN
      v_filed := v_filed + 1;
    END IF;
  END LOOP;

  considered   := v_seen;
  filed        := v_filed;
  superseded   := v_super;
  unmeasurable := v_unmeas;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_is_midway_scope(p_union_id uuid DEFAULT NULL::uuid, p_club_id uuid DEFAULT NULL::uuid, p_table_id uuid DEFAULT NULL::uuid, p_tournament_id uuid DEFAULT NULL::uuid, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE((
    -- THE FOUR ESTATES (Dan, 2026-09-03): Midway Union with Club JAQK and
    -- SHARK CLUB inside it, and Deep Stack Society standing alone. Until
    -- chip standard Phase 4.3 (2026-09-04) this scope was Midway only, so an
    -- incident about Deep Stack Society's money - its jackpot reserve running
    -- dry, a payout that could not reconcile - was dropped before it was
    -- filed. Deep Stack is an estate; its incidents file.
    -- platform-substrate incidents: no entity dimension anywhere = global
    -- checks (supply, suspense, guards, crons, diamonds) that protect every
    -- union including Midway. These always file.
    (p_union_id IS NULL AND p_club_id IS NULL AND p_table_id IS NULL
     AND p_tournament_id IS NULL
     AND COALESCE(p_metadata->>'union_id','') = ''
     AND COALESCE(p_metadata->>'club_id','') = '')
    OR p_union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
    OR p_club_id IN ('fade0000-0000-0000-0000-000000000001'::uuid, '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid)
    OR EXISTS (
      SELECT 1 FROM public.clubs c
       WHERE c.id = p_club_id
         AND c.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
    )
    OR EXISTS (
      SELECT 1 FROM public.union_clubs uc
       WHERE uc.club_id = p_club_id
         AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
    )
    OR EXISTS (
      SELECT 1 FROM public.tables t
      JOIN public.clubs c ON c.id = t.club_id
       WHERE t.id = p_table_id
         AND (
           c.id IN ('fade0000-0000-0000-0000-000000000001'::uuid, '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid)
           OR c.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           OR EXISTS (
             SELECT 1 FROM public.union_clubs uc
              WHERE uc.club_id = c.id
                AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           )
         )
    )
    OR EXISTS (
      SELECT 1 FROM public.tournaments t
      JOIN public.clubs c ON c.id = t.club_id
       WHERE t.id = p_tournament_id
         AND (
           c.id IN ('fade0000-0000-0000-0000-000000000001'::uuid, '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid)
           OR c.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           OR EXISTS (
             SELECT 1 FROM public.union_clubs uc
              WHERE uc.club_id = c.id
                AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           )
         )
    )
    OR COALESCE(p_metadata->>'union_id', '') = 'fade0000-0000-0000-0000-000000000001'
    OR EXISTS (
      SELECT 1 FROM public.clubs c
       WHERE c.id::text = COALESCE(p_metadata->>'club_id', '')
         AND (
           c.id IN ('fade0000-0000-0000-0000-000000000001'::uuid, '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid)
           OR c.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           OR EXISTS (
             SELECT 1 FROM public.union_clubs uc
              WHERE uc.club_id = c.id
                AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           )
         )
    )), false);
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_reconcile_log_to_incident()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_class text; v_layer text; v_club uuid; v_kind text; v_illegal boolean;
BEGIN
  IF NEW.severity NOT IN ('warn','critical') THEN RETURN NEW; END IF;

  v_kind := NEW.metadata->>'kind';
  -- An over-rake takes chips off a player that the rules never owed the
  -- house. board_not_recorded and impossible_showdown really are evidence
  -- gaps; these three are money.
  v_illegal := NEW.entity_type = 'rake_law'
               AND v_kind IN ('no_flop_no_drop','over_cap','over_percent');

  v_class := CASE
    WHEN v_illegal THEN 'incorrect_rake'
    ELSE CASE NEW.entity_type
      WHEN 'club_treasury' THEN 'treasury_error'
      WHEN 'frozen_wallets_pool' THEN 'unauthorized_adjustment'
      WHEN 'seat_stack_exit' THEN 'missing_payment'
      WHEN 'negative_balance' THEN 'ledger_imbalance'
      WHEN 'promo_principal_custody' THEN 'ledger_imbalance'
      WHEN 'insurance_bank' THEN 'settlement_error'
      WHEN 'insurance_offer_unresolved' THEN 'settlement_error'
      WHEN 'cashout_escrow_stuck' THEN 'settlement_error'
      WHEN 'over_claimed_send' THEN 'duplicate_payment'
      WHEN 'bomb_award_ledger_gap' THEN 'reporting_mismatch'
      WHEN 'rake_law' THEN 'reporting_mismatch'
      ELSE 'unknown' END
  END;

  v_layer := CASE
    WHEN v_illegal THEN 'settlement'
    WHEN NEW.entity_type IN ('bomb_award_ledger_gap','rake_law') THEN 'reporting'
    ELSE 'ledger' END;

  BEGIN v_club := NULLIF(NEW.metadata->>'club_id','')::uuid;
  EXCEPTION WHEN OTHERS THEN v_club := NULL; END;
  IF v_club IS NULL AND NEW.entity_type = 'club_treasury' THEN v_club := NEW.entity_id; END IF;

  PERFORM public.fn_ca_raise_drift_incident(
    p_source => 'ledger_reconcile_log:' || COALESCE(NEW.metadata->>'source', v_kind, '?'),
    p_classification => v_class,
    p_severity => CASE WHEN v_illegal THEN 'critical'
                       WHEN NEW.severity = 'critical' THEN 'critical'
                       ELSE 'warning' END,
    p_dedupe_key => 'lrl:' || NEW.entity_type || ':' || COALESCE(NEW.entity_id::text,'-') || ':' ||
      COALESCE(NEW.metadata->>'exit_id', NEW.metadata->>'hand_history_id',
               NEW.metadata->>'hand_id', NEW.metadata->>'escrow_id', ''),
    p_discrepancy => COALESCE(NEW.stored_balance,0) - COALESCE(NEW.ledger_balance,0),
    p_expected => NEW.ledger_balance,
    p_actual => NEW.stored_balance,
    p_layer => v_layer,
    p_entity_type => NEW.entity_type,
    p_entity_id => NEW.entity_id,
    p_club_id => v_club,
    p_suspected_cause => COALESCE(NEW.metadata->>'rule', v_kind),
    p_metadata => COALESCE(NEW.metadata,'{}'::jsonb));
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'fn_ca_reconcile_log_to_incident failed: %', SQLERRM;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_rake_bbj_invariants(p_hours integer DEFAULT 2)
 RETURNS TABLE(check_name text, violations bigint, detail jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_since timestamptz := now() - make_interval(hours => GREATEST(COALESCE(p_hours, 2), 1));
  -- Rule checks: settlement is not instant, but nothing heals a broken rule.
  v_grace timestamptz := now() - interval '5 minutes';
  /* THE GRACE BELONGS TO THE WRITER, NOT TO A REPAIR SCHEDULE (2026-09-22).
     I5 and I7 used to ask the job scheduler when a repair job last ran. A
     retired job answered NULL, the fallback was now() - 2 hours, and with
     p_hours = 2 that window is empty, so I5 read zero by construction. The
     rake and the BBJ drop of an accepted hand are owed by its post-commit
     envelope, committed with the hand, and banked in one transaction by
     fn_ca_process_hand_post_commit_obligations. Five minutes is that
     writer's own bound: a hand still owed after it is I9, a hand owed by
     nothing is I7. */
  v_min_dealt integer;
  v_inelig text[];
BEGIN
  SELECT r.bbj_min_players_dealt, r.bbj_ineligible_variants INTO v_min_dealt, v_inelig
    FROM public.ca_rake_rules r WHERE r.id = 1;

  RETURN QUERY
  WITH scope AS (
    SELECT r.hand_id, r.rake_amount, COALESCE(r.bbj_contribution, 0) AS bbj,
           r.pot_size, COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(hh.players) = 'array' THEN hh.players END), r.num_players) AS num_players, r.rake_method, r.player_contributions,
           r.created_at, hh.created_at AS hand_at,
           t.id AS tid, t.small_blind, t.big_blind, t.club_id,
           lower(COALESCE(hh.game_variant, t.game_variant::text)) AS variant,
           COALESCE(array_length(hh.community_cards, 1), 0) AS board
      FROM rake_records r
      JOIN tables t ON t.id = r.table_id
      LEFT JOIN hand_history hh ON hh.id = r.hand_id
     WHERE r.source = 'atomic_distribute_rake'
       AND r.created_at >= v_since AND r.created_at < v_grace
       AND t.tournament_id IS NULL AND r.is_tournament IS NOT TRUE
  )
  SELECT 'I1_drop_under_3_dealt'::text, count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'n', num_players)) FILTER (WHERE true), '[]'::jsonb)
    FROM (SELECT hand_id, num_players FROM scope
           WHERE bbj > 0 AND num_players IS NOT NULL AND num_players < v_min_dealt LIMIT 20) x
  UNION ALL
  SELECT 'I2_drop_on_ineligible_variant', count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'variant', variant)), '[]'::jsonb)
    FROM (SELECT hand_id, variant FROM scope
           WHERE bbj > 0 AND variant = ANY (v_inelig) LIMIT 20) x
  UNION ALL
  SELECT 'I3_deductions_exceed_pot', count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'pot', pot_size, 'take', take)), '[]'::jsonb)
    FROM (SELECT hand_id, pot_size, rake_amount + bbj AS take FROM scope
           WHERE pot_size IS NOT NULL AND pot_size > 0
             AND rake_amount + bbj > pot_size + 0.001 LIMIT 20) x
  UNION ALL
  SELECT 'I4_eligible_flop_no_drop', count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'n', num_players, 'board', board, 'expected', expected)), '[]'::jsonb)
    FROM (SELECT s.hand_id, s.num_players, s.board,
                 public.fn_effective_bbj_drop(s.big_blind, s.num_players, s.board >= 3, s.club_id,
                                              s.tid, s.variant, s.small_blind, s.pot_size, s.rake_amount) AS expected
            FROM scope s
           WHERE s.bbj = 0 AND s.board >= 3
             AND public.fn_effective_bbj_drop(s.big_blind, s.num_players, s.board >= 3, s.club_id,
                                              s.tid, s.variant, s.small_blind, s.pot_size, s.rake_amount) > 0
           LIMIT 20) x
  UNION ALL
  SELECT 'I5_drop_not_banked_to_pool', count(*)::bigint,
         jsonb_build_object('grace_until', v_grace, 'grace_source', 'writer',
                            'owner', 'fn_ca_process_hand_post_commit_obligations',
                            'hands', COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'bbj', bbj)), '[]'::jsonb))
    FROM (SELECT s.hand_id, s.bbj FROM scope s
           WHERE s.bbj > 0 AND s.hand_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM bbj_contributions b
                              WHERE b.hand_id = s.hand_id
                                AND abs(b.amount - s.bbj) <= 0.01)
             -- A DROP WAITING IN hand_bank_obligation_pending IS OWED, NOT
             -- LOST (20261118071728); a row older than the grace is I9.
             AND NOT EXISTS (SELECT 1 FROM hand_bank_obligation_pending bp
                              WHERE bp.hand_id = s.hand_id
                                AND bp.kind = 'bbj_contribution') LIMIT 20) x
  UNION ALL
  SELECT 'I6_ledger_not_reconciled', count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'rake', rake_amount, 'alloc', alloc)), '[]'::jsonb)
    FROM (SELECT s.hand_id, s.rake_amount,
                 (SELECT COALESCE(SUM(ra.weighted_rake_credit), 0)
                    FROM rake_attributions ra WHERE ra.hand_id = s.hand_id) AS alloc
            FROM scope s
           WHERE s.rake_method = 'WEIGHTED_CONTRIBUTED' AND s.rake_amount > 0
             AND s.hand_id IS NOT NULL AND s.player_contributions IS NOT NULL
             AND round((SELECT COALESCE(SUM(ra.weighted_rake_credit), 0)
                          FROM rake_attributions ra WHERE ra.hand_id = s.hand_id), 2)
                 <> round(s.rake_amount, 2) LIMIT 20) x
  UNION ALL
  SELECT 'I7_raked_hand_never_banked', count(*)::bigint,
         jsonb_build_object('grace_until', v_grace, 'grace_source', 'writer',
                            'owner', 'fn_ca_process_hand_post_commit_obligations',
                            'means', 'a raked cash hand older than five minutes with no rake record and no pending post-commit envelope owing it. Nothing durable will bank it, so this is a genuine loss. The accepted-hand door commits the rake obligation with the hand and fn_ca_process_hand_post_commit_obligations banks it in one transaction, so this reads zero unless a writer broke.',
                            'hands', COALESCE(jsonb_agg(jsonb_build_object('hand', id, 'rake', rake_amount)), '[]'::jsonb))
    FROM (SELECT hh.id, hh.rake_amount
            FROM hand_history hh
            JOIN tables t ON t.id = hh.table_id
           WHERE hh.tournament_id IS NULL AND t.tournament_id IS NULL
             AND t.club_id IS NOT NULL AND hh.rake_amount > 0
             AND hh.created_at >= v_since
             AND hh.created_at < v_grace
             AND NOT EXISTS (SELECT 1 FROM rake_records rr WHERE rr.hand_id = hh.id)
             AND NOT EXISTS (SELECT 1 FROM rake_records rr2
                              WHERE rr2.table_id = hh.table_id
                                AND rr2.created_at BETWEEN hh.created_at - interval '2 hours'
                                                       AND hh.created_at + interval '12 hours'
                                AND rr2.metadata->>'hand_number' = hh.hand_number::text)
             -- A DIAMOND CLUB BANKS ITS RAKE IN ca_diamond_rake_accrual, NOT
             -- rake_records (2026-10-08). The post-commit consumer refuses chip
             -- obligations on a diamond hand (diamond_hand_has_chip_obligations),
             -- so such a hand never has a rake_records row. It is banked when its
             -- accrual rows sum to exactly the hand's rake; anything less stays I7.
             AND NOT EXISTS (SELECT 1 FROM clubs dc
                              WHERE dc.id = t.club_id
                                AND dc.asset = 'diamonds'
                                AND (SELECT COALESCE(sum(a.amount), 0)
                                       FROM ca_diamond_rake_accrual a
                                      WHERE a.table_id = hh.table_id
                                        AND a.hand_number = hh.hand_number
                                        AND a.kind = 'rake') = hh.rake_amount)
             AND NOT EXISTS (SELECT 1 FROM hand_atomic_commits c
                              WHERE c.hand_id = hh.id
                                AND c.post_commit_payload IS NOT NULL
                                AND c.post_commit_completed_at IS NULL)
             -- A RAKE WAITING IN cash_rake_pending IS OWED, NOT LOST (20261118):
             -- the completed envelope stored it there and the hand's projection
             -- continuation banks it. A row older than the grace is I9.
             AND NOT EXISTS (SELECT 1 FROM cash_rake_pending rp WHERE rp.hand_id = hh.id)
           LIMIT 20) x
  UNION ALL
  SELECT 'I9_rake_owed_by_a_pending_envelope', count(*)::bigint,
         jsonb_build_object('grace_until', v_grace,
                            'owner', 'fn_ca_process_hand_post_commit_obligations',
                            'means', 'an accepted hand whose post-commit envelope still owes its rake or BBJ drop more than five minutes after the hand committed. Late, not lost: the envelope is the record, and only fn_ca_process_hand_post_commit_obligations may bank it, with the contributions that attribute it. Nothing else banks it, so a hand stays here until the engine or its successor drains the envelope.',
                            'hands', COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'table', table_id,
                                               'hand_number', hand_number, 'committed_at', committed_at)), '[]'::jsonb))
    FROM (SELECT c.hand_id, c.table_id, c.hand_number, c.committed_at
            FROM hand_atomic_commits c
           WHERE c.post_commit_payload IS NOT NULL
             AND c.post_commit_completed_at IS NULL
             AND c.committed_at < v_grace
             AND (jsonb_typeof(c.post_commit_payload->'rake') = 'object'
                  OR jsonb_typeof(c.post_commit_payload->'bbj_contribution') = 'object')
          UNION ALL
          -- 20261118: a completed envelope's rake still waiting to be banked.
          SELECT rp.hand_id, rp.table_id, rp.hand_number, rp.created_at
            FROM cash_rake_pending rp
           WHERE rp.created_at < v_grace
          UNION ALL
          -- 20261118071728: a completed envelope's BBJ drop or insurance leg
          -- still waiting to be banked.
          -- One line per hand: a hand already listed above for its rake is not
          -- counted again.
          SELECT bp.hand_id, bp.table_id, bp.hand_number, min(bp.created_at)
            FROM hand_bank_obligation_pending bp
           WHERE bp.created_at < v_grace
             AND NOT EXISTS (SELECT 1 FROM cash_rake_pending rp
                              WHERE rp.hand_id = bp.hand_id AND rp.created_at < v_grace)
           GROUP BY 1, 2, 3
           ORDER BY 4
           LIMIT 20) x
  UNION ALL
  /* I8: HOW LATE THE LIVE PATH BANKED. A measurement beside the two alarms:
     I7 says a raked hand is owed by nothing, I9 says an envelope still owes
     it, and I8 counts the hands whose rake landed more than five minutes after
     the hand. It carries violations 0 on purpose: lateness that has already
     resolved is read, not paged on. */
  SELECT 'I8_rake_banked_late', 0::bigint,
         jsonb_build_object(
           'hands', (SELECT count(*) FROM scope s
                      WHERE s.hand_at IS NOT NULL
                        AND s.created_at - s.hand_at > interval '5 minutes'),
           'chips', (SELECT COALESCE(round(sum(s.rake_amount), 2), 0) FROM scope s
                      WHERE s.hand_at IS NOT NULL
                        AND s.created_at - s.hand_at > interval '5 minutes'),
           'window_hours', p_hours,
           'means', 'rake banked more than five minutes after its hand was recorded: an envelope that completed late. Counted here, never raised.',
           'raises', 'never - this is a measurement, not an alarm. I7 and I9 are the alarms.');
END $function$;

CREATE OR REPLACE FUNCTION public.fn_rake_law_check(p_window interval DEFAULT '02:00:00'::interval)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_new integer;
BEGIN
  WITH v AS (
    SELECT * FROM public.fn_rake_law_violations(p_window)
  ), ins AS (
    INSERT INTO public.ledger_reconcile_log
      (run_date, run_ts, entity_type, entity_id, ledger_balance, stored_balance,
       severity, metadata, notes)
    SELECT CURRENT_DATE, now(), 'rake_law', v.table_id,
           v.allowed, v.rake,
           CASE WHEN v.kind IN ('board_not_recorded', 'players_not_recorded', 'bbj_club_switch_ignored')
                THEN 'warn' ELSE 'critical' END,
           jsonb_build_object(
             'kind', v.kind,
             'hand_id', v.hand_id,
             'occurred_at', v.occurred_at,
             'stake', v.small_blind::text || '/' || v.big_blind::text,
             'pot', v.pot,
             'spec_checksum', public.fn_rake_spec_checksum())
           -- An amount this hand record cannot produce is recorded as absent
           -- and explained, never as a number. board_not_recorded,
           -- players_not_recorded and impossible_showdown all return NULL for
           -- the allowed rake on purpose, and until 2026-09-19 that NULL hit a
           -- NOT NULL column and took the WHOLE statement down with it: one
           -- warn-level row with no board cost every over_spec and under_spec
           -- violation found in the same window. rake-law-adherence-hourly had
           -- succeeded once in twenty-four runs and rake-law-wide-daily never.
           || CASE WHEN v.allowed IS NULL OR v.rake IS NULL THEN
                jsonb_build_object('unknowable',
                  (CASE WHEN v.allowed IS NULL
                        THEN jsonb_build_object('ledger_balance',
                               v.kind || ': the hand record is incomplete, so the amount the spec allows cannot be computed')
                        ELSE '{}'::jsonb END)
                  ||
                  (CASE WHEN v.rake IS NULL
                        THEN jsonb_build_object('stored_balance',
                               v.kind || ': the hand record does not carry the amount actually taken')
                        ELSE '{}'::jsonb END))
              ELSE '{}'::jsonb END,
           CASE WHEN v.allowed IS NULL
                THEN v.kind || ': took ' || COALESCE(v.rake::text, 'an amount this record does not carry')
                     || ' and the spec amount cannot be computed from this hand record'
                ELSE v.kind || ': took ' || COALESCE(v.rake::text, 'an amount this record does not carry')
                     || ' where the spec says ' || v.allowed::text END
      FROM v
     WHERE NOT EXISTS (
       SELECT 1 FROM public.ledger_reconcile_log l
        WHERE l.entity_type = 'rake_law'
          AND l.metadata->>'hand_id' = v.hand_id::text
          AND l.metadata->>'kind' = v.kind)
    RETURNING 1
  )
  SELECT count(*) INTO v_new FROM ins;
  RETURN v_new;
END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.ca_owner_money_incident_line(p_incident_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  -- EXACT_FINANCIAL_ALERT_ID_20261227
  c_uuid CONSTANT text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  c_line CONSTANT integer := 290;
  i smarter_private.reliability_incidents;
  v_name text;
  v_message text;
  v_facts jsonb := '{}'::jsonb;
  v_alert_id uuid;
  v_hint_table_id uuid;
  v_table_id uuid;
  v_event_id uuid;
  v_user_id uuid;
  v_club_id uuid;
  v_table text;
  v_event text;
  v_player text;
  v_club text;
  v_what text;
  v_where text;
  v_tail text;
BEGIN
  SELECT * INTO i FROM smarter_private.reliability_incidents x WHERE x.id = p_incident_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_name := regexp_replace(coalesce(i.alertname, ''), '^((drift_incident|financial_alerts|financial_incident):)+', '');
  v_tail := format(' First seen %s. %s', to_char(i.opened_at AT TIME ZONE 'America/Chicago', 'FMMon FMDD FMHH12:MI AM'),
    CASE
      WHEN i.status IN ('recovered', 'closed') THEN 'It has cleared.'
      WHEN EXISTS (SELECT 1 FROM smarter_private.reliability_incident_claims c
                    WHERE c.incident_id = i.id AND c.expires_at > statement_timestamp()) THEN 'An agent is working on it.'
      WHEN i.status = 'stale_unverified' THEN 'It stopped firing but nobody has confirmed the fix.'
      ELSE 'Still open, and no agent has claimed it.' END);
  BEGIN
    v_alert_id := CASE
      WHEN i.latest_evidence->>'financial_alert_id' ~ ('^' || c_uuid || '$')
      THEN (i.latest_evidence->>'financial_alert_id')::uuid
    END;
    v_hint_table_id := CASE
      WHEN i.latest_evidence->'labels'->>'table_id' ~ ('^' || c_uuid || '$')
      THEN (i.latest_evidence->'labels'->>'table_id')::uuid
    END;
    -- The exact record that raised it: look up by financial_alert_id first,
    -- falling back to source + table_id + severity + nearest timestamp.
    IF v_alert_id IS NOT NULL THEN
      SELECT f.message, coalesce(f.context, '{}'::jsonb) INTO v_message, v_facts
        FROM public.financial_alerts f
       WHERE f.id = v_alert_id;
    END IF;
    IF v_message IS NULL THEN
      SELECT f.message, coalesce(f.context, '{}'::jsonb) INTO v_message, v_facts
        FROM public.financial_alerts f
       WHERE f.source = v_name
         AND f.created_at BETWEEN i.opened_at - interval '6 hours' AND i.opened_at + interval '1 hour'
       ORDER BY
         (v_hint_table_id IS NOT NULL AND f.context->>'table_id' = v_hint_table_id::text) DESC,
         (f.severity IS NOT DISTINCT FROM i.severity) DESC,
         abs(extract(epoch FROM f.created_at - i.opened_at)) ASC
       LIMIT 1;
    END IF;
    v_facts := coalesce(i.latest_evidence->'labels', '{}'::jsonb) || coalesce(v_facts, '{}'::jsonb);
    v_table_id := CASE WHEN v_facts->>'table_id' ~ ('^' || c_uuid || '$') THEN (v_facts->>'table_id')::uuid END;
    v_event_id := CASE WHEN v_facts->>'tournament_id' ~ ('^' || c_uuid || '$') THEN (v_facts->>'tournament_id')::uuid END;
    v_user_id := CASE WHEN v_facts->>'user_id' ~ ('^' || c_uuid || '$') THEN (v_facts->>'user_id')::uuid END;
    SELECT t.name, t.club_id, coalesce(v_event_id, t.tournament_id) INTO v_table, v_club_id, v_event_id
      FROM (SELECT v_table_id AS id) k LEFT JOIN public.tables t ON t.id = k.id;
    SELECT e.name, coalesce(e.club_id, v_club_id) INTO v_event, v_club_id
      FROM (SELECT v_event_id AS id) k LEFT JOIN public.tournaments e ON e.id = k.id;
    SELECT c.name INTO v_club FROM public.clubs c WHERE c.id = v_club_id;
    SELECT coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(p.username), '')) INTO v_player
      FROM public.profiles p WHERE p.id = v_user_id;

    v_what := CASE v_name
      WHEN 'ServerTableEngine.authoritative_hand_semantic_refusal' THEN 'A hand could not be saved, so none of its chips moved'
      WHEN 'ServerTableEngine.authoritative_hand_unreachable' THEN 'A hand could not be confirmed as saved after repeated tries'
      WHEN 'postHandTasks.hand_history_failed' THEN 'A finished hand could not write its hand history'
      WHEN 'union_accounting_scheduler' THEN 'A weekly accounting run did not finish in time'
      WHEN 'StripeVipPaymentUnconfirmed' THEN 'A VIP card payment could not be confirmed'
      ELSE NULL END;
    IF v_what IS NULL THEN
      v_what := coalesce(nullif(btrim(v_message), ''), nullif(btrim(i.latest_evidence->>'summary'), ''),
                         regexp_replace(i.title, ' \(money integrity\)$', ''));
      v_what := replace(v_what, coalesce(v_table_id::text, '-'), coalesce(v_table, v_table_id::text, '-'));
      v_what := replace(v_what, coalesce(v_event_id::text, '-'), coalesce(v_event, v_event_id::text, '-'));
      v_what := replace(v_what, coalesce(v_user_id::text, '-'), coalesce(v_player, v_user_id::text, '-'));
      v_what := regexp_replace(regexp_replace(v_what, '\s*' || c_uuid, '', 'g'), '\s{2,}', ' ', 'g');
    END IF;
    v_where := concat_ws(', ',
      CASE WHEN v_table IS NOT NULL AND strpos(v_what, v_table) = 0 THEN 'table ' || v_table END,
      CASE WHEN v_event IS NOT NULL AND strpos(v_what, v_event) = 0 THEN 'tournament ' || v_event END,
      CASE WHEN v_club IS NOT NULL THEN v_club END,
      CASE WHEN v_facts->>'hand_number' ~ '^[0-9]+$' AND strpos(v_what, v_facts->>'hand_number') = 0 THEN 'hand ' || (v_facts->>'hand_number') END,
      CASE WHEN v_player IS NOT NULL AND strpos(v_what, v_player) = 0 THEN 'player ' || v_player END);
  EXCEPTION WHEN OTHERS THEN
    v_what := regexp_replace(i.title, ' \(money integrity\)$', '');
    v_where := '';
    RAISE WARNING 'money summary could not name incident %: %', p_incident_id, SQLERRM;
  END;
  -- What is shortened is the sentence, at a word; never the place or the state.
  v_where := CASE WHEN coalesce(v_where, '') = '' THEN '' ELSE ' (' || smarter_private.reliability_one_line(v_where, 130) || ')' END;
  v_what := rtrim(smarter_private.reliability_one_line(v_what, 1000), '. ');
  IF length(v_what) + length(v_where) + length(v_tail) + 1 > c_line THEN
    v_what := rtrim(regexp_replace(left(v_what, greatest(40, c_line - 4 - length(v_where) - length(v_tail))), '\s+\S*$', ''), '.,;: ') || '...';
  END IF;
  RETURN v_what || v_where || CASE WHEN v_where = '' AND right(v_what, 1) = '.' THEN '' ELSE '.' END || v_tail;
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_ingest_alert(p_id bigint, p_source text, p_event_key text, p_alertname text, p_status text, p_severity text, p_payload jsonb, p_received_at timestamp with time zone, p_last_received_at timestamp with time zone, p_delivery_count bigint, p_investigation_status text, p_operation text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  v_alert jsonb := p_payload->'alert';
  v_labels jsonb := '{}'::jsonb;
  v_resolved boolean := p_status = 'resolved';
  v_raw_name text := left(p_alertname, 240);
  v_name text := smarter_private.reliability_normalize_alertname(p_alertname);
  v_family text := smarter_private.reliability_source_family(p_source);
  v_class smarter_private.reliability_alert_classes;
  v_scope jsonb;
  v_evidence_labels jsonb;
  v_record text;
  v_member text;
  v_event_at timestamptz;
  v_received timestamptz;
  v_episode text;
  v_episode_at timestamptz;
  v_now timestamptz := clock_timestamp();
  v_observation bigint;
  v_release text;
  v_engine_identity jsonb;
BEGIN
  -- ENGINE_EPISODE_IDENTITY_V1: the engine appends firing and resolved rows.
  -- Its validated producer episode and component are the durable member.
  IF v_family = 'engine-alerts' THEN
    v_engine_identity := smarter_private.reliability_engine_episode_identity(v_raw_name,p_payload);
  END IF;
  -- The controller's own rows never re-enter intake.
  IF p_source LIKE 'reliability-controller%' THEN RETURN NULL; END IF;
  -- Never an incident: test rows, the canary and pure information (status
  -- info AND severity info), plus the non-incident classes below. A firing
  -- row is NOT skipped for arriving investigation_status 'informational':
  -- a0_operational_alert_mirror_classify stamps that on every later firing
  -- copy of a ledger mirror ('mirror_duplicate_of_captured_original'), which
  -- says the inbox holds an earlier copy, not that nothing is wrong.
  IF p_investigation_status = 'test' OR lower(p_severity) = 'canary' THEN RETURN NULL; END IF;
  IF p_status = 'info' AND lower(p_severity) = 'info' THEN RETURN NULL; END IF;

  IF p_source = 'alertmanager' THEN
    IF jsonb_typeof(v_alert) IS DISTINCT FROM 'object' OR jsonb_typeof(v_alert->'labels') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'malformed alertmanager payload: alert.labels is not an object' USING ERRCODE = '22023';
    END IF;
    v_labels := v_alert->'labels';
    IF v_labels->>'severity' = 'canary' THEN RETURN NULL; END IF;
  ELSIF jsonb_typeof(p_payload->'labels') = 'object' THEN
    v_labels := p_payload->'labels';
  END IF;

  -- JOB-SCOPED ROUTE MATCHING (20261202180430): pass payload.jobname / labels.job
  v_class := smarter_private.reliability_classify(
    p_source, v_name, p_severity, v_resolved,
    coalesce(smarter_private.reliability_payload_id(v_labels, p_payload, 'jobname'), left(v_labels->>'job', 120))
  );
  IF v_class.id IS NULL THEN
    v_class.incident_class := 'unclassified';
    v_class.default_severity := 'warning';
    v_class.escalate_immediately := true;
    v_class.is_incident := true;
  END IF;
  IF NOT v_class.is_incident THEN RETURN NULL; END IF;

  -- What separates one incident from another, for every source: the durable
  -- identity fields of docs/reliability-controller/CLASS-CATALOG.md. Ids are
  -- read wherever the producer writes them; the label-only fields are read
  -- from labels alone. A hand id, a settlement id or a request id is never read.
  v_scope := jsonb_strip_nulls(jsonb_build_object(
    'table_id', smarter_private.reliability_payload_id(v_labels, p_payload, 'table_id'),
    'tournament_id', smarter_private.reliability_payload_id(v_labels, p_payload, 'tournament_id'),
    'game_id', smarter_private.reliability_payload_id(v_labels, p_payload, 'game_id'),
    'cluster_id', smarter_private.reliability_payload_id(v_labels, p_payload, 'cluster_id'),
    'variant', smarter_private.reliability_payload_id(v_labels, p_payload, 'variant'),
    'operation_id', smarter_private.reliability_payload_id(v_labels, p_payload, 'operation_id'),
    'union_id', smarter_private.reliability_payload_id(v_labels, p_payload, 'union_id'),
    'scope_id', smarter_private.reliability_payload_id(v_labels, p_payload, 'scope_id'),
    'period_end', smarter_private.reliability_payload_id(v_labels, p_payload, 'period_end'),
    'jobname', smarter_private.reliability_payload_id(v_labels, p_payload, 'jobname'))
    || jsonb_build_object(
    'instance', left(v_labels->>'instance', 120),
    'host', left(v_labels->>'host', 120),
    'scope', left(v_labels->>'scope', 120),
    'reason', left(v_labels->>'reason', 120),
    'rpc', left(v_labels->>'rpc', 120),
    'slot', left(v_labels->>'slot', 120),
    'run', left(v_labels->>'run', 120)));

  v_evidence_labels := v_scope || jsonb_strip_nulls(jsonb_build_object(
    'alertname', v_raw_name, 'severity', lower(p_severity), 'source', p_source,
    'component', left(v_labels->>'component', 120),
    'format', left(v_labels->>'format', 120), 'job', left(v_labels->>'job', 120)));

  -- The record this delivery is about. For the ledger mirrors it is the inner
  -- financial alert id when the row carries it (see the header).
  v_record := CASE
    WHEN v_family = 'financial-alerts' AND v_raw_name <> v_name
      THEN smarter_private.reliability_payload_id('{}'::jsonb, jsonb_build_object('original_event', p_payload->'original_event'), 'alert_id')
    WHEN v_family = 'drift-incidents'
      THEN smarter_private.reliability_payload_id('{}'::jsonb, jsonb_build_object('original_incident',
             jsonb_build_object('metadata', p_payload #> '{original_incident,metadata}')), 'alert_id') END;
  v_member := CASE
    WHEN v_engine_identity IS NOT NULL THEN v_engine_identity->>'member_key'
    WHEN p_source = 'alertmanager' THEN 'alertmanager:' || v_raw_name || ':' || coalesce(v_alert->>'fingerprint', p_event_key)
    WHEN v_record IS NOT NULL THEN 'financial-alert:' || v_record
    WHEN v_family = 'financial-alerts' AND v_raw_name = v_name THEN 'financial-alert:' || split_part(p_event_key, ':', 1)
    WHEN jsonb_typeof(p_payload->'resolves') = 'string' THEN p_source || ':' || (p_payload->>'resolves')
    WHEN p_source ~ '-(backfill|updates)$' THEN v_family || ':' || v_raw_name || ':' || split_part(p_event_key, ':', 1)
    ELSE p_source || ':' || regexp_replace(p_event_key, ':resolved$', '') END;

  -- The EVENT time. A redelivery says "still so now"; anything else carries
  -- its own time in the payload when the producer wrote one.
  v_event_at := CASE
    WHEN p_operation = 'REDELIVERY' THEN p_last_received_at
    WHEN v_resolved THEN coalesce(smarter_private.reliability_safe_timestamp(v_alert->>'endsAt'),
                                  smarter_private.reliability_safe_timestamp(p_payload->>'resolved_at'),
                                  CASE WHEN p_operation = 'STATUS_CHANGE' THEN v_now ELSE p_received_at END)
    ELSE coalesce(smarter_private.reliability_safe_timestamp(v_alert->>'startsAt'),
                  smarter_private.reliability_safe_timestamp(p_payload->>'detected_at'),
                  smarter_private.reliability_safe_timestamp(p_payload->>'at'),
                  smarter_private.reliability_safe_timestamp(p_payload->>'observed_at'),
                  CASE WHEN p_operation = 'STATUS_CHANGE' THEN v_now ELSE p_received_at END) END;
  v_event_at := least(coalesce(v_event_at, v_now), v_now);
  -- The database's own clock for this delivery.
  v_received := CASE p_operation WHEN 'REDELIVERY' THEN p_last_received_at WHEN 'STATUS_CHANGE' THEN v_now ELSE p_received_at END;
  -- The episode. Alertmanager: startsAt, which its resolved row repeats. Any
  -- other producer: the inbox row, which a firing and an in-place resolve share.
  IF v_engine_identity IS NOT NULL THEN
    v_episode := v_engine_identity->>'episode';
    v_episode_at := smarter_private.reliability_safe_timestamp(v_engine_identity->>'episode_at');
  ELSIF p_source = 'alertmanager' THEN
    v_episode_at := smarter_private.reliability_safe_timestamp(v_alert->>'startsAt');
    v_episode := CASE WHEN v_episode_at IS NOT NULL THEN v_alert->>'startsAt' END;
  ELSIF NOT v_resolved OR p_operation = 'STATUS_CHANGE' THEN
    v_episode := 'row:' || p_id::text;
  END IF;

  -- One observation per delivery. A repeat of the same delivery stops here.
  INSERT INTO smarter_private.reliability_observations (inbox_event_id, delivery_count, status, severity, scope, observed_at)
  VALUES (p_id, p_delivery_count, CASE WHEN v_resolved THEN 'resolved' ELSE 'firing' END, lower(p_severity), v_scope, v_event_at)
  ON CONFLICT (inbox_event_id, delivery_count, status) DO NOTHING
  RETURNING id INTO v_observation;
  IF v_observation IS NULL AND v_resolved AND v_engine_identity IS NOT NULL THEN
    -- Resume this exact original rejected delivery after its member projection
    -- was upgraded. No new observation, delivery identity or firing is invented.
    SELECT id INTO v_observation FROM smarter_private.reliability_observations
     WHERE inbox_event_id=p_id AND delivery_count=p_delivery_count
       AND status='resolved' AND disposition='resolved_not_of_this_episode';
  END IF;
  IF v_observation IS NULL THEN RETURN NULL; END IF;

  v_release := nullif(left(coalesce(
    CASE WHEN jsonb_typeof(p_payload->'releaseSha') = 'string' THEN p_payload->>'releaseSha' END,
    CASE WHEN jsonb_typeof(p_payload->'engine_release') = 'string' THEN p_payload->>'engine_release' END,
    CASE WHEN jsonb_typeof(p_payload->'serving_sha') = 'string' THEN p_payload->>'serving_sha' END,
    v_labels->>'release', v_labels->>'engine_release',
    smarter_private.reliability_payload_id(v_labels, p_payload, 'releaseSha'),
    smarter_private.reliability_payload_id(v_labels, p_payload, 'engine_release'),
    smarter_private.reliability_payload_id(v_labels, p_payload, 'engine_build'),
    smarter_private.reliability_payload_id(v_labels, p_payload, 'serving_sha'),
    CASE WHEN jsonb_typeof(p_payload#>ARRAY['original_event','labels','engine_release']) = 'string' THEN p_payload#>>ARRAY['original_event','labels','engine_release'] END,
    CASE WHEN jsonb_typeof(p_payload#>ARRAY['original_event','labels','releaseSha']) = 'string' THEN p_payload#>>ARRAY['original_event','labels','releaseSha'] END,
    CASE WHEN jsonb_typeof(p_payload#>ARRAY['original_event','labels','release']) = 'string' THEN p_payload#>>ARRAY['original_event','labels','release'] END,
    CASE WHEN jsonb_typeof(p_payload#>ARRAY['original_event','release_sha']) = 'string' THEN p_payload#>>ARRAY['original_event','release_sha'] END,
    ''), 64), '');

  RETURN smarter_private.reliability_apply_signal(
    v_class.incident_class, v_class.escalate_immediately, v_class.default_severity,
    v_family, v_raw_name, v_name, CASE WHEN v_resolved THEN 'resolved' ELSE 'firing' END, p_severity,
    v_scope,
    jsonb_build_object(
      'inbox_event_id', p_id, 'delivery_count', p_delivery_count, 'raw_source', p_source,
      'labels', v_evidence_labels, 'event_at', v_event_at,
      -- The authoritative record of a drift mirror row. Read only: the
      -- controller never edits or closes public.ca_drift_incidents.
      'drift_incident_id', CASE WHEN v_family = 'drift-incidents' THEN left(split_part(p_event_key, ':', 1), 64) END,
      'financial_alert_id', v_record,
      'summary', CASE WHEN jsonb_typeof(v_alert->'annotations') = 'object'
                      THEN smarter_private.reliability_one_line(v_alert->'annotations'->>'summary', 300) END),
    v_release, v_member,
    NOT EXISTS (SELECT 1 FROM smarter_private.reliability_sources_without_resolve w WHERE w.source = p_source),
    v_event_at, v_observation, v_episode, v_episode_at, v_received);
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_owner_money_summary(p_now timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  c_send_from CONSTANT time := time '08:00';
  c_listed CONSTANT integer := 6;
  v_local timestamp := coalesce(p_now, clock_timestamp()) AT TIME ZONE 'America/Chicago';
  v_day date := (coalesce(p_now, clock_timestamp()) AT TIME ZONE 'America/Chicago')::date;
  s smarter_private.reliability_settings;
  v_ids bigint[];
  v_incidents uuid[];
  v_count integer;
  v_lines text;
  v_body text;
  v_conv uuid;
  v_answer jsonb;
  v_msg uuid;
  v_push uuid;
  v_push_status text;
  v_push_reason text;
  v_push_state text := 'not_requested';
BEGIN
  IF v_local::time < c_send_from THEN
    RETURN jsonb_build_object('sent', 0, 'reason', 'before 08:00 America/Chicago', 'summary_date', v_day);
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.reliability_owner_money_summaries m WHERE m.summary_date = v_day) THEN
    RETURN jsonb_build_object('sent', 0, 'reason', 'already summarised today', 'summary_date', v_day);
  END IF;
  WITH waiting AS (
    SELECT n.id FROM smarter_private.reliability_notifications n
     WHERE n.state = 'queued' AND n.kind = 'escalation'
     ORDER BY n.id
     FOR UPDATE OF n SKIP LOCKED
  )
  SELECT array_agg(w.id ORDER BY w.id) INTO v_ids FROM waiting w;
  IF v_ids IS NULL THEN
    RETURN jsonb_build_object('sent', 0, 'reason', 'nothing new', 'summary_date', v_day);
  END IF;
  SELECT array_agg(x.incident_id ORDER BY x.opened_at, x.incident_id) INTO v_incidents
    FROM (SELECT DISTINCT ni.incident_id, i.opened_at
            FROM smarter_private.reliability_notification_incidents ni
            JOIN smarter_private.reliability_incidents i ON i.id = ni.incident_id
           WHERE ni.notification_id = ANY (v_ids)
             AND smarter_private.reliability_owner_hears(ni.incident_id)) x;
  IF v_incidents IS NULL THEN
    UPDATE smarter_private.reliability_notifications
       SET state = 'suppressed_observe',
           last_error = 'owner_hears_only_money: no longer a critical money-integrity incident (20261210073140)'
     WHERE id = ANY (v_ids);
    RETURN jsonb_build_object('sent', 0, 'reason', 'nothing still critical', 'suppressed', cardinality(v_ids), 'summary_date', v_day);
  END IF;
  v_count := cardinality(v_incidents);
  SELECT string_agg('- ' || smarter_private.ca_owner_money_incident_line(k.id), E'\n' ORDER BY k.ord)
    INTO v_lines
    FROM unnest(v_incidents) WITH ORDINALITY AS k(id, ord)
   WHERE k.ord <= c_listed;
  v_body := left(
    'MONEY INTEGRITY DAILY SUMMARY, ' || to_char(v_day, 'FMMon FMDD, YYYY') || ' (Chicago)' || E'\n'
    || v_count::text || CASE WHEN v_count = 1 THEN ' new critical money-integrity incident' ELSE ' new critical money-integrity incidents' END
    || ' since the last summary:' || E'\n'
    || coalesce(v_lines, '')
    || CASE WHEN v_count > c_listed THEN E'\n' || 'And ' || (v_count - c_listed)::text || ' more.' ELSE '' END, 2000);

  BEGIN
    INSERT INTO smarter_private.reliability_owner_money_summaries (summary_date, notification_ids, incident_ids, body)
    VALUES (v_day, v_ids, v_incidents, v_body)
    ON CONFLICT (summary_date) DO NOTHING;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('sent', 0, 'reason', 'already summarised today', 'summary_date', v_day);
    END IF;
    SELECT * INTO STRICT s FROM smarter_private.reliability_settings WHERE id;
    v_conv := smarter_private.reliability_owner_conversation();
    v_answer := public.fn_send_message_once(
      v_conv, s.system_sender_id, md5('reliability-money-summary:' || v_day::text)::uuid, v_body, 'text',
      jsonb_build_object('kind', 'reliability_money_summary', 'summary_date', v_day,
                         'incident_ids', to_jsonb(v_incidents), 'handoff_version', 1));
    v_msg := (v_answer->>'message_id')::uuid;
    IF v_msg IS NULL THEN
      RAISE EXCEPTION 'messenger returned no message id';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- The summary row is undone with the message; the rows stay queued and
    -- the next tick tries again (ReliabilityDeliveryFailing watches attempts).
    UPDATE smarter_private.reliability_notifications
       SET attempts = attempts + 1, last_error = left(SQLSTATE || ': ' || SQLERRM, 500),
           state = CASE WHEN attempts + 1 >= 5 THEN 'failed' ELSE 'queued' END
     WHERE id = ANY (v_ids);
    RETURN jsonb_build_object('sent', 0, 'failed', 1, 'reason', left(SQLERRM, 300), 'summary_date', v_day);
  END;

  -- One phone push for the summary. Its guards decide; what they decide is
  -- mirrored and never undoes the message above.
  BEGIN
    INSERT INTO public.push_outbox (recipient_user_id, title, body, url, event, tag, status, related_entity_id)
    VALUES (s.owner_user_id,
            'Money Integrity Daily Summary',
            left(v_count::text || CASE WHEN v_count = 1 THEN ' critical money-integrity incident' ELSE ' critical money-integrity incidents' END
                 || ' since the last summary. Open Messenger for the list.', 500),
            '/hub/messenger?conversation=' || v_conv::text,
            'reliability_escalation',
            'reliability:money-summary:' || v_day::text,
            'pending',
            v_incidents[1])
    RETURNING id, status, failure_reason INTO v_push, v_push_status, v_push_reason;
    v_push_state := CASE
      WHEN v_push IS NULL THEN 'refused'
      WHEN v_push_status = 'pending' THEN 'pending'
      WHEN v_push_reason = 'routed_to_production_alerts' THEN 'diverted_by_guard'
      ELSE 'refused' END;
    v_push_reason := CASE WHEN v_push IS NULL THEN 'a push_outbox trigger returned no row'
                          ELSE v_push_status || coalesce(': ' || v_push_reason, '') END;
  EXCEPTION WHEN OTHERS THEN
    v_push := NULL;
    v_push_state := 'refused';
    v_push_reason := left(SQLSTATE || ': ' || SQLERRM, 300);
  END;

  UPDATE smarter_private.reliability_notifications
     SET state = 'persisted_in_messenger', message_id = v_msg, sent_at = clock_timestamp(),
         attempts = attempts + 1, last_error = NULL,
         push_outbox_id = v_push, push_state = v_push_state, push_detail = v_push_reason
   WHERE id = ANY (v_ids);
  UPDATE smarter_private.reliability_owner_money_summaries
     SET message_id = v_msg, push_outbox_id = v_push
   WHERE summary_date = v_day;
  INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)
  SELECT k.id, 'owner_money_summary', jsonb_build_object('summary_date', v_day, 'message_id', v_msg)
    FROM unnest(v_incidents) AS k(id);
  RETURN jsonb_build_object('sent', 1, 'summary_date', v_day, 'message_id', v_msg, 'incidents', v_count,
                            'notifications', cardinality(v_ids), 'push_state', v_push_state);
END
$function$;
