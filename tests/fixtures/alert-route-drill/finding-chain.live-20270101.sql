-- What a finding runs between the write that raised it and the owner's page, as
-- production held it on 2027-01-01 (pg_get_functiondef; the test checks the md5s).
-- No stand-in: a lock that one of these takes is the lock production takes.
CREATE OR REPLACE FUNCTION public.fn_ca_normalize_alert_text(p_text text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  /* Order matters. UUIDs first (digits and hyphens), then timestamps, then
     decimals, then bare integers, then whitespace. What is left is the WORDS,
     which is what distinguishes one cause from another. */
  SELECT regexp_replace(
           regexp_replace(
             regexp_replace(
               regexp_replace(
                 regexp_replace(
                   lower(coalesce(p_text, '')),
                   '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',
                   '<id>', 'g'),
                 '\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}:?\d{2}|z)?',
                 '<ts>', 'g'),
               '\d+\.\d+', '<amt>', 'g'),
             '\d+', '<n>', 'g'),
           '\s+', ' ', 'g')
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_stable_dedupe_key(p_key text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  /* Strips a trailing period label: :2026-09-06, :2026-09-06-18, :2026-36.
     Used ONLY together with an equal discrepancy, so an hourly bucket that
     reports a different number is never folded into another one. */
  SELECT regexp_replace($1, ':([0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]{2})?|[0-9]{4}-[0-9]{1,2})$', '')
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_finding_key(p_dedupe_key text, p_classification text, p_layer text, p_club_id uuid, p_union_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  k text := COALESCE(p_dedupe_key, '');
  before text;
BEGIN
  FOR i IN 1..4 LOOP
    before := k;
    k := regexp_replace(k, ':[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$', '');
    k := regexp_replace(k, ':[0-9a-fA-F]{32}$', '');
    k := regexp_replace(k, ':[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]{2})?$', '');
    EXIT WHEN k = before;
  END LOOP;

  IF k = '' THEN
    k := COALESCE(p_classification, 'unknown');
  END IF;

  RETURN k
      || '|' || COALESCE(p_layer, 'unknown')
      || '|' || COALESCE(p_club_id::text, '-')
      || '|' || COALESCE(p_union_id::text, '-');
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_incident_recipient_ids(p_incident ca_drift_incidents, p_senior_only boolean DEFAULT false)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- REGISTRY-ONLY (2026-08-31, Dan's directive): financial incident pushes
  -- go to the active rows of ca_incident_recipients and to nobody else.
  -- The old dynamic fan-out to affected club/union owners is deliberately
  -- gone - an incident about a club must never page that club's owner.
  SELECT COALESCE(array_agg(DISTINCT r.user_id), '{}')
  FROM public.ca_incident_recipients r
  WHERE r.active
    AND (NOT p_senior_only OR r.senior)
    AND (r.scope IN ('platform','financial_ops','technical')
         OR (r.scope = 'union' AND r.scope_id = p_incident.union_id)
         OR (r.scope = 'club'  AND r.scope_id = p_incident.club_id))
$function$;

CREATE OR REPLACE FUNCTION public.fn_raise_server_financial_alert(p_severity text, p_source text, p_message text, p_context jsonb DEFAULT '{}'::jsonb, p_dedupe_key text DEFAULT NULL::text, p_entity_id text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_id     uuid;
  v_sev    text;
  v_source text;
  v_key    text;
  v_entity text;
  v_recent integer;
BEGIN
  v_sev := lower(coalesce(p_severity, 'info'));
  IF v_sev NOT IN ('critical', 'warning', 'info') THEN
    v_sev := 'info';
  END IF;

  v_source := left(coalesce(nullif(p_source, ''), 'unknown'), 200);
  v_entity := left(nullif(btrim(coalesce(p_entity_id, '')), ''), 200);
  v_key    := left(nullif(btrim(coalesce(p_dedupe_key, '')), ''), 200);
  IF v_key IS NULL THEN
    v_key := v_entity;
  END IF;

  /* ONE OPEN ALERT PER THING THAT IS WRONG. Not per pass over it. */
  IF v_key IS NOT NULL THEN
    SELECT fa.id INTO v_id
      FROM public.financial_alerts fa
     WHERE fa.source = v_source
       AND fa.resolved IS NOT TRUE
       AND fa.context ->> 'dedupe_key' = v_key
     ORDER BY fa.created_at DESC
     LIMIT 1;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
  END IF;

  SELECT count(*) INTO v_recent
    FROM public.financial_alerts
   WHERE created_at > now() - interval '1 minute'
     AND source = v_source
     AND context ->> 'channel' = 'server_rpc';

  IF v_recent >= 60 THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.financial_alerts (severity, source, message, context, resolved)
  VALUES (
    v_sev,
    v_source,
    left(coalesce(nullif(p_message, ''), '(no message)'), 4000),
    coalesce(p_context, '{}'::jsonb)
      || jsonb_build_object('channel', 'server_rpc')
      || CASE WHEN v_key IS NULL THEN '{}'::jsonb
              ELSE jsonb_build_object('dedupe_key', v_key) END
      || CASE WHEN v_entity IS NULL THEN '{}'::jsonb
              ELSE jsonb_build_object('entity_id', v_entity) END,
    false
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_raise_notification(p_user_id uuid, p_type text, p_title text, p_message text, p_link text DEFAULT NULL::text, p_data jsonb DEFAULT '{}'::jsonb)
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

CREATE OR REPLACE FUNCTION public.fn_is_owner_operational_notification(p_user uuid, p_type text, p_title text, p_data jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT COALESCE(p_user='47965354-0e56-43ef-931c-ddaab82af765'::uuid AND (
    p_type IN ('financial_incident','financial_incident_resolved','financial_attestation',
      'engine_break_failed','engine_break_recovered','guarantee_bank_short',
      'guarantee_bank_recovered','estate_digest')
    OR (p_type='system' AND (
      p_title IN ('Push Health Alert','Notifications May Not Be Reaching This Device')
      OR p_title ~ '^Horse Fleet (Alert|Recovered): '
      OR (jsonb_typeof(p_data)='object' AND p_data->>'component'='club-arena-engine'
        AND jsonb_typeof(p_data->'alertname')='string' AND NULLIF(p_data->>'alertname','') IS NOT NULL)
    ))
  ),false);
$function$;

CREATE OR REPLACE FUNCTION public.fn_operational_alert_severity_rank(p_severity text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE p_severity WHEN 'critical' THEN 3 WHEN 'warning' THEN 2 WHEN 'info' THEN 1 ELSE 0 END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.fn_record_operational_condition(p_source text, p_problem_key text, p_alertname text, p_status text, p_severity text, p_payload jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  -- What the store adds to a payload; never part of the producer's evidence.
  c_added constant text[] := ARRAY['target_task_id', 'problem_key', 'evidence_history', 'evidence_dropped',
                                   'merged_events'];
  v_key text := CASE WHEN length(p_problem_key) > 400
                     THEN left(p_problem_key, 360) || ':' || md5(p_problem_key) ELSE p_problem_key END;
  v_now timestamptz := clock_timestamp();
  v_new jsonb := p_payload - c_added;
  v_last jsonb;
  v_history jsonb;
  v_dropped integer;
  v_payload jsonb;
  v_worse boolean;
  k smarter_private.operational_alert_conditions;
  r public.operational_alert_events;
  v_id bigint;
BEGIN
  INSERT INTO smarter_private.operational_alert_conditions (source, problem_key)
  VALUES (p_source, v_key) ON CONFLICT DO NOTHING;
  -- Held to the end of the transaction: two deliveries of one problem queue here.
  SELECT * INTO STRICT k FROM smarter_private.operational_alert_conditions
   WHERE source = p_source AND problem_key = v_key FOR UPDATE;
  SELECT * INTO r FROM public.operational_alert_events
   WHERE id = k.event_id AND status = 'firing' FOR UPDATE;

  IF p_status = 'resolved' THEN
    IF r.id IS NOT NULL THEN
      UPDATE public.operational_alert_events
         SET status = 'resolved',
             payload = r.payload || jsonb_build_object(
               'resolved_at', coalesce(p_payload->'resolved_at', to_jsonb(v_now)), 'recovery', v_new)
       WHERE id = r.id;
      RETURN r.id;
    ELSIF k.event_id IS NOT NULL THEN
      RETURN k.event_id;
    END IF;
  ELSIF r.id IS NOT NULL THEN
    -- Still true. The first payload stays as it was; a different one is added.
    v_payload := r.payload - 'evidence_history';
    v_history := coalesce(r.payload->'evidence_history', '[]'::jsonb);
    v_dropped := coalesce((r.payload->>'evidence_dropped')::integer, 0);
    v_last := coalesce(v_history #> '{-1,payload}', r.payload - c_added);
    -- An unranked severity ('error') is passed only by critical.
    v_worse := public.fn_operational_alert_severity_rank(p_severity)
               > public.fn_operational_alert_severity_rank(r.severity)
               AND (public.fn_operational_alert_severity_rank(r.severity) > 0 OR p_severity = 'critical');
    IF v_new IS DISTINCT FROM v_last OR v_worse THEN
      v_history := v_history || jsonb_build_array(
        jsonb_build_object('at', v_now, 'severity', p_severity, 'payload', v_new));
      -- The column holds 256 KB. The oldest additions go first, and are counted.
      WHILE jsonb_array_length(v_history) > 1
        AND (jsonb_array_length(v_history) > 200
             OR octet_length(v_payload::text) + octet_length(v_history::text) > 240000) LOOP
        v_history := v_history - 0;
        v_dropped := v_dropped + 1;
      END LOOP;
    END IF;
    IF v_history <> '[]'::jsonb THEN
      v_payload := v_payload || jsonb_build_object('evidence_history', v_history);
    END IF;
    IF v_dropped > 0 THEN
      v_payload := v_payload || jsonb_build_object('evidence_dropped', v_dropped);
    END IF;
    IF octet_length(v_payload::text) > 260000 THEN
      -- One payload too large to sit beside the first: say so, never fail the alert.
      v_payload := r.payload || jsonb_build_object('evidence_dropped', v_dropped + 1);
    END IF;
    UPDATE public.operational_alert_events
       SET last_received_at = v_now,
           delivery_count = r.delivery_count + 1,
           severity = CASE WHEN v_worse THEN p_severity ELSE r.severity END,
           -- Worse than anyone has read, or true after somebody closed it: unread again.
           investigation_status = CASE WHEN v_worse OR r.investigation_status IN ('verified_fixed', 'historical')
                                       THEN 'new' ELSE r.investigation_status END,
           payload = v_payload
     WHERE id = r.id;
    RETURN r.id;
  END IF;

  INSERT INTO public.operational_alert_events
         (source, event_key, alertname, status, severity, payload, investigation_status)
  VALUES (p_source,
          v_key || ':episode:' || to_char(v_now AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISSUS'),
          p_alertname, p_status, p_severity,
          p_payload || jsonb_build_object('problem_key', v_key),
          CASE WHEN p_status = 'firing' THEN 'new' ELSE 'informational' END)
  RETURNING id INTO v_id;
  UPDATE smarter_private.operational_alert_conditions
     SET event_id = v_id, episodes = episodes + (p_status = 'firing')::integer, opened_at = v_now
   WHERE source = p_source AND problem_key = v_key;
  RETURN v_id;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_record_operational_alert(p_source text, p_event_key text, p_alertname text, p_status text, p_severity text, p_payload jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_id bigint;
BEGIN
  -- ONE OPEN ROW PER PROBLEM (20261225). A producer that names its problem
  -- updates that problem's one open row; the event key is not used.
  IF p_status IN ('firing', 'resolved') AND jsonb_typeof(p_payload) = 'object'
     AND nullif(btrim(p_payload->>'problem_key'), '') IS NOT NULL THEN
    RETURN smarter_private.fn_record_operational_condition(
      p_source, btrim(p_payload->>'problem_key'), p_alertname, p_status, p_severity, p_payload);
  END IF;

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
          -- A repeat may raise the severity, never lower it (20261225).
          THEN CASE WHEN public.fn_operational_alert_severity_rank(EXCLUDED.severity)
                         > public.fn_operational_alert_severity_rank(operational_alert_events.severity)
                         AND (public.fn_operational_alert_severity_rank(operational_alert_events.severity) > 0
                              OR EXCLUDED.severity = 'critical')
                    THEN EXCLUDED.severity ELSE operational_alert_events.severity END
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

CREATE OR REPLACE FUNCTION public.fn_try_record_owner_notification(p_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE d public.operational_notification_destinations%ROWTYPE; n jsonb; v_id bigint;
  v_name text; v_status text; v_severity text;
BEGIN
  SELECT * INTO STRICT d FROM public.operational_notification_destinations
    WHERE notification_id=p_id FOR UPDATE;
  n := d.original_notification;
  BEGIN
    IF n->>'id' IS DISTINCT FROM p_id::text OR n->>'user_id' IS DISTINCT FROM d.recipient_user_id::text
      OR NOT public.fn_is_owner_operational_notification(d.recipient_user_id,n->>'type',n->>'title',n->'data') THEN
      RAISE EXCEPTION 'operational destination original identity mismatch';
    END IF;
    v_name := left(COALESCE(NULLIF(n->'data'->>'alertname',''),(n->>'type')||':'||(n->>'title')),240);
    v_status := CASE WHEN n->'data'->>'green'='true' OR n->'data'->>'gate'='green' OR (n->>'type') ~ '(_resolved|_recovered)$'
        OR (n->>'type'='system' AND (n->>'title') ~ '^Horse Fleet Recovered: ')
        THEN 'resolved' ELSE 'firing' END;
    v_severity := CASE WHEN n->'data'->>'severity' IN ('critical','warning','info')
        THEN n->'data'->>'severity' ELSE 'warning' END;
    -- A GREEN ATTESTATION NEVER OPENS (20261226): resolved above, and info here.
    IF n->>'type'='financial_attestation' AND v_status='resolved' THEN v_severity := 'info'; END IF;
    v_id := d.inbox_event_id;
    IF v_id IS NULL THEN
      v_id := public.fn_record_operational_alert('owner-operational-notifications',p_id::text,
        v_name,v_status,v_severity,
        jsonb_build_object('original_notification',n,'captured_at',d.captured_at,
          'target_task_id',d.target_task_id));
    END IF;
    IF v_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.operational_alert_events e
      WHERE e.id=v_id AND e.source='owner-operational-notifications'
        AND e.event_key=p_id::text AND e.payload->>'target_task_id'=d.target_task_id::text
        AND e.alertname=v_name AND e.status=v_status AND e.severity=v_severity
        -- Existing intake preserves an earlier snapshot. Only acknowledgement
        -- state/timestamps may differ; content, identity and all other fields
        -- must match. The complete current original remains in the destination.
        AND ((e.payload->'original_notification')-ARRAY['read','is_read','read_at','updated_at'])
          =(n-ARRAY['read','is_read','read_at','updated_at'])
    ) THEN RAISE EXCEPTION 'operational destination receipt mismatch'; END IF;
    /* A NEWER CHIP-INTEGRITY ATTESTATION SUPERSEDES THE OLDER ONES (2026-11-24).
       Each financial_attestation is a complete re-measurement; the earlier
       copies are resolved so only the latest one stands. */
    IF n->>'type' = 'financial_attestation' THEN
      UPDATE public.operational_alert_events e
         SET status = 'resolved', last_received_at = clock_timestamp(),
             payload = e.payload || jsonb_build_object('resolution', 'superseded by a newer chip-integrity attestation', 'superseded_by', v_id, 'resolved_at', clock_timestamp())
       WHERE e.source IN ('owner-operational-notifications', 'owner-operational-push') AND e.status = 'firing'
         AND e.id < v_id AND e.alertname LIKE 'financial_attestation:%'
         -- Its own kind only: the burn-in gate and chip integrity are two measurements.
         AND coalesce((e.payload#>'{original_notification,data}') ? 'gate', false) = coalesce((n->'data') ? 'gate', false);
    END IF;
    UPDATE public.operational_notification_destinations SET inbox_event_id=v_id,
      last_attempt_at=clock_timestamp(),last_error=NULL WHERE notification_id=p_id;
    RETURN v_id;
  EXCEPTION WHEN OTHERS THEN
    UPDATE public.operational_notification_destinations SET inbox_event_id=NULL,last_attempt_at=clock_timestamp(),
      last_error=SQLSTATE||':'||left(SQLERRM,1000) WHERE notification_id=p_id;
    RETURN NULL;
  END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_capture_owner_notification_destination()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE event_key text;
BEGIN
  IF public.fn_is_owner_operational_notification(NEW.user_id,NEW.type,NEW.title,NEW.data) THEN
    INSERT INTO public.operational_notification_destinations(notification_id,recipient_user_id,original_notification)
      VALUES(NEW.id,NEW.user_id,to_jsonb(NEW));
    PERFORM public.fn_try_record_owner_notification(NEW.id);
    -- Preserve the original row byte-for-byte, including _push. The DB mirror
    -- predicate below and gateway destination branch suppress personal sends.
    -- This also lets the existing administrative reader recover the same exact
    -- original if the first recorder attempt failed.
  ELSIF NEW.user_id IS NOT NULL AND NEW.id IS NOT NULL THEN
    -- This is the last BEFORE INSERT guard. Do not consume a key on a
    -- rejected actor, an unconfirmed membership or a cancelled home alert.
    -- A conversation, player, display name or table is NOT an event.
    event_key := CASE NEW.type
      WHEN 'new_message' THEN NEW.data->>'message_id'
      WHEN 'friend_accept' THEN NEW.data->>'friendship_id'
      WHEN 'comment' THEN NEW.data->>'comment_id'
      WHEN 'like' THEN NEW.data->>'like_id'
      WHEN 'home_game_new' THEN NEW.data->>'game_id'
      WHEN 'home_game_cancelled' THEN NEW.data->>'game_id'
      WHEN 'home_group_announcement' THEN NEW.data->>'announcement_id'
    END;
    IF event_key ~* '^[a-f0-9]{8}-([a-f0-9]{4}-){3}[a-f0-9]{12}$' THEN
      INSERT INTO public.notification_event_receipts(user_id,kind,event_id,notification_id)
      VALUES(NEW.user_id,NEW.type,event_key::uuid,NEW.id)
      ON CONFLICT (user_id,kind,event_id) DO NOTHING;
      IF NOT FOUND THEN RETURN NULL; END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_capture_operational_source_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
 SET "TimeZone" TO 'UTC'
AS $function$
DECLARE
  k text;
BEGIN
  IF TG_TABLE_SCHEMA <> 'public'
     OR TG_TABLE_NAME NOT IN ('engine_alerts', 'financial_alerts', 'ca_drift_incidents')
     OR TG_OP NOT IN ('INSERT', 'UPDATE')
     OR TG_WHEN <> 'AFTER'
     OR TG_LEVEL <> 'ROW' THEN
    RAISE EXCEPTION 'invalid operational source trigger binding';
  END IF;

  k := CASE TG_TABLE_NAME
    WHEN 'engine_alerts' THEN 'engine'
    WHEN 'financial_alerts' THEN 'financial'
    ELSE 'drift'
  END;

  IF TG_OP = 'UPDATE' THEN
    IF to_jsonb(NEW) = to_jsonb(OLD) THEN
      RETURN NEW;
    END IF;
    -- Coalesce pure 5-minute heartbeat/counter ticks on ca_drift_incidents and financial_alerts
    -- when no substantive field (status, severity, amount, message, cause, resolution) changed.
    IF k = 'drift'
       AND (to_jsonb(NEW) - 'occurrences' - 'last_seen_at' - 'escalation_level' - 'past_target')
         = (to_jsonb(OLD) - 'occurrences' - 'last_seen_at' - 'escalation_level' - 'past_target') THEN
      RETURN NEW;
    END IF;
    IF k = 'financial'
       AND (to_jsonb(NEW) - 'context') = (to_jsonb(OLD) - 'context')
       AND (COALESCE(to_jsonb(NEW)->'context', '{}'::jsonb) - 'last_seen_at' - 'updated_at' - 'occurrences')
         = (COALESCE(to_jsonb(OLD)->'context', '{}'::jsonb) - 'last_seen_at' - 'updated_at' - 'occurrences') THEN
      RETURN NEW;
    END IF;
  END IF;

  IF k = 'engine' THEN
    IF TG_OP = 'UPDATE' THEN
      PERFORM operational_source_intake.record_strict(k, to_jsonb(OLD), 'update_old');
    END IF;
    PERFORM operational_source_intake.record_strict(
      k,
      to_jsonb(NEW),
      CASE WHEN TG_OP = 'INSERT' THEN 'insert' ELSE 'update_new' END
    );
  ELSE
    IF TG_OP = 'UPDATE' THEN
      PERFORM operational_source_intake.preserve(k, to_jsonb(OLD), 'update_old');
    END IF;
    PERFORM operational_source_intake.preserve(
      k,
      to_jsonb(NEW),
      CASE WHEN TG_OP = 'INSERT' THEN 'insert' ELSE 'update_new' END
    );
  END IF;

  RETURN NEW;
END;
$function$;
