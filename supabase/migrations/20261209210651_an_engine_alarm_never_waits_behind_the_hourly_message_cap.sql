-- 20261209210651_an_engine_alarm_never_waits_behind_the_hourly_message_cap.sql
--
-- AN ENGINE ALARM NEVER WAITS BEHIND THE HOURLY MESSAGE CAP
-- (owner order 2026-12-03: "if the engine goes down, you get a message within
-- a minute with the cause").
--
-- WHAT WENT WRONG. The outside engine watch (20261203042144) hands its
-- messages to the Reliability Controller, whose delivery sends at most
-- max_dm_per_hour (6) Messenger messages an hour across every alarm. On
-- 2026-12-09 from 10:34 AM to 12:13 PM Chicago the engine's public domain was
-- unreachable in sixteen short episodes; each one queued an outage message and
-- a recovery message. The cap held them, and the controller kept delivering
-- them oldest first at six an hour: at 2:50 PM Chicago it was still sending
-- "recovered" messages about 12:10 PM, and seven more were waiting. A staged
-- drill at 3:03 PM Chicago was detected, rendered with its cause and recorded
-- in seconds, and then waited behind that queue as well
-- (reliability_notifications 912 and 913, last_error "max_dm_per_hour
-- reached"). A real crash at that moment would have reached the owner an hour
-- or more late: the promise of "within a minute" depended on how noisy the
-- previous hours had been.
--
-- WHAT THIS CHANGES, only for messages of incidents whose source is
-- engine-crash-alarm, in smarter_private.reliability_deliver_notifications:
--   1. Latest state wins. An unsent message of the engine watch is marked
--      'superseded' as soon as a newer message of the same stream exists (the
--      stream is the group key's prefix: engine_crash for the live engine,
--      engine_crash_drill for the drill). The newer message carries the
--      current state and its own outage's timeline; the older stays on its
--      incident. A flapping hour therefore leaves one message waiting, not
--      thirty.
--   2. The hourly cap does not hold the engine watch while fewer than four of
--      its stream's messages went out in the last 30 minutes (an outage and
--      its recovery, twice). Past that the engine is flapping and the shared
--      cap applies again, with (1) keeping only the newest waiting.
--   3. Engine watch messages are taken first when a tick drains the queue.
-- Every other alarm is delivered exactly as before. The function body is the
-- production body (md5 1249f403aae66ff763e5ce276dc04cad, 20261110000020) with
-- these three edits; the install refuses if production holds anything else.
-- notify_mode 'observe' still silences the engine watch like everything else.
--
-- The existing queue clears on the first delivery after install: the six
-- waiting live-engine messages from 12:07 to 12:14 PM are superseded by the
-- newest one, which then goes out; the drill's outage message is superseded
-- by its recovery message, which goes out.
--
-- @probe-for is below the function. Law test:
-- tests/an-engine-alarm-never-waits-behind-the-hourly-message-cap.law.test.ts
-- @live-proof: (SELECT strpos(pg_get_functiondef('smarter_private.reliability_deliver_notifications(integer,bigint)'::regprocedure), 'superseded by newer engine alarm notification') > 0 AND strpos(pg_get_functiondef('smarter_private.reliability_deliver_notifications(integer,bigint)'::regprocedure), 'v_engine_recent >= 4') > 0 AND strpos(pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'reliability_notifications_state_check' AND conrelid = 'smarter_private.reliability_notifications'::regclass)), 'superseded') > 0 AND NOT has_function_privilege('anon', 'smarter_private.reliability_deliver_notifications(integer,bigint)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.reliability_deliver_notifications(integer,bigint)', 'EXECUTE') AND has_function_privilege('service_role', 'smarter_private.reliability_deliver_notifications(integer,bigint)', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $guard$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'smarter_private' AND p.proname = 'reliability_deliver_notifications')
     IS DISTINCT FROM '1249f403aae66ff763e5ce276dc04cad' THEN
    RAISE EXCEPTION 'reliability_deliver_notifications changed since 20261110000020; re-derive this edit from the live body';
  END IF;
END
$guard$;

ALTER TABLE smarter_private.reliability_notifications
  DROP CONSTRAINT reliability_notifications_state_check,
  ADD CONSTRAINT reliability_notifications_state_check
    CHECK (state IN ('queued', 'suppressed_observe', 'rate_limited', 'persisted_in_messenger', 'failed', 'superseded')) NOT VALID;
ALTER TABLE smarter_private.reliability_notifications
  VALIDATE CONSTRAINT reliability_notifications_state_check;

CREATE OR REPLACE FUNCTION smarter_private.reliability_deliver_notifications(p_limit integer DEFAULT 10, p_only_id bigint DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private'
AS $fn$
DECLARE
  s smarter_private.reliability_settings;
  r smarter_private.reliability_notifications;
  i smarter_private.reliability_incidents;
  v_conversation uuid;
  v_answer jsonb;
  v_sent_hour integer;
  v_sent integer := 0;
  v_limited integer := 0;
  v_failed integer := 0;
  v_suppressed integer := 0;
  v_push uuid;
  v_push_status text;
  v_push_reason text;
  v_push_state text;
  v_engine_stream text;
  v_engine_recent integer;
BEGIN
  IF COALESCE(auth.role(), '') NOT IN ('', 'service_role') THEN
    RAISE EXCEPTION 'smarter_private.reliability_deliver_notifications is service-only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO s FROM smarter_private.reliability_settings WHERE id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('skipped', 'busy');
  END IF;
  -- An engine alarm reports the engine's state NOW. A message of the outside
  -- engine watch that is still unsent when a newer message of the same stream
  -- (the live engine, or the drill) exists is superseded by it: the newer one
  -- carries the current state and the timeline of its own outage, and the old
  -- one stays on its incident. Without this, one flapping hour queued sixteen
  -- outages behind the hourly cap and delivered them hours after the engine
  -- was fine (2026-12-09).
  UPDATE smarter_private.reliability_notifications o
     SET state = 'superseded',
         last_error = 'superseded by newer engine alarm notification ' || w.newer_id
    FROM (SELECT o2.id,
                 (SELECT n2.id
                    FROM smarter_private.reliability_notifications n2
                    JOIN smarter_private.reliability_incidents i2 ON i2.id = n2.incident_id
                   WHERE i2.source = 'engine-crash-alarm'
                     AND split_part(i2.group_key, '|', 1) = split_part(oi.group_key, '|', 1)
                     AND n2.kind <> 'validation'
                     AND n2.id > o2.id
                   ORDER BY n2.id DESC
                   LIMIT 1) AS newer_id
            FROM smarter_private.reliability_notifications o2
            JOIN smarter_private.reliability_incidents oi ON oi.id = o2.incident_id
           WHERE oi.source = 'engine-crash-alarm'
             AND o2.kind <> 'validation'
             AND o2.state IN ('queued', 'rate_limited')) w
   WHERE o.id = w.id
     AND w.newer_id IS NOT NULL
     AND o.state IN ('queued', 'rate_limited');
  FOR r IN
    SELECT n.* FROM smarter_private.reliability_notifications n
     WHERE n.state IN ('queued', 'rate_limited')
       AND (p_only_id IS NULL OR n.id = p_only_id)
     ORDER BY (SELECT ei.source = 'engine-crash-alarm' FROM smarter_private.reliability_incidents ei WHERE ei.id = n.incident_id) IS TRUE DESC,
              n.id
     LIMIT least(greatest(coalesce(p_limit, 10), 1), 50)
     FOR UPDATE OF n SKIP LOCKED
  LOOP
    IF r.kind <> 'validation' THEN
      IF s.notify_mode = 'observe' THEN
        UPDATE smarter_private.reliability_notifications SET state = 'suppressed_observe', last_error = 'notify_mode observe' WHERE id = r.id;
        v_suppressed := v_suppressed + 1;
        CONTINUE;
      END IF;
      -- The outside engine watch keeps its promise of a message within a
      -- minute: its stream (the live engine, or the drill) is not held by the
      -- shared hourly cap while fewer than four of its messages went out in
      -- the last 30 minutes, which covers an outage and its recovery twice.
      -- Past that it is flapping, and the shared cap applies again; the
      -- supersede above keeps only the newest of its messages waiting.
      v_engine_stream := NULL;
      v_engine_recent := NULL;
      SELECT split_part(ei.group_key, '|', 1) INTO v_engine_stream
        FROM smarter_private.reliability_incidents ei
       WHERE ei.id = r.incident_id AND ei.source = 'engine-crash-alarm';
      IF v_engine_stream IS NOT NULL THEN
        SELECT count(*) INTO v_engine_recent
          FROM smarter_private.reliability_notifications n
          JOIN smarter_private.reliability_incidents ei ON ei.id = n.incident_id
         WHERE n.state = 'persisted_in_messenger' AND n.kind <> 'validation'
           AND ei.source = 'engine-crash-alarm'
           AND split_part(ei.group_key, '|', 1) = v_engine_stream
           AND n.sent_at > clock_timestamp() - interval '30 minutes';
      END IF;
      IF v_engine_stream IS NULL OR v_engine_recent >= 4 THEN
        SELECT count(*) INTO v_sent_hour FROM smarter_private.reliability_notifications n
         WHERE n.state = 'persisted_in_messenger' AND n.kind <> 'validation'
           AND n.sent_at > clock_timestamp() - interval '1 hour';
        IF v_sent_hour >= s.max_dm_per_hour THEN
          UPDATE smarter_private.reliability_notifications SET state = 'rate_limited', last_error = 'max_dm_per_hour reached' WHERE id = r.id;
          v_limited := v_limited + 1;
          CONTINUE;
        END IF;
      END IF;
    END IF;
    BEGIN
      IF v_conversation IS NULL THEN
        v_conversation := smarter_private.reliability_owner_conversation();
      END IF;
      v_answer := public.fn_send_message_once(
        v_conversation, s.system_sender_id, r.request_id, r.body, 'text',
        jsonb_build_object('kind', 'reliability_incident', 'incident_id', r.incident_id,
                           'notification_kind', r.kind, 'handoff_version', 1));
      IF v_answer->>'message_id' IS NULL THEN
        RAISE EXCEPTION 'messenger returned no message id';
      END IF;
      UPDATE smarter_private.reliability_notifications
         SET state = 'persisted_in_messenger', message_id = (v_answer->>'message_id')::uuid,
             sent_at = clock_timestamp(), attempts = attempts + 1, last_error = NULL
       WHERE id = r.id;
      v_sent := v_sent + 1;
    EXCEPTION WHEN OTHERS THEN
      UPDATE smarter_private.reliability_notifications
         SET attempts = attempts + 1, last_error = left(SQLSTATE || ': ' || SQLERRM, 500),
             state = CASE WHEN attempts + 1 >= 5 THEN 'failed' ELSE 'queued' END
       WHERE id = r.id;
      v_failed := v_failed + 1;
      CONTINUE;
    END;
    -- One phone push per sent escalation, reminder or validation, in the
    -- existing durable outbox. Its guards decide; what they decide is
    -- mirrored and never undoes the message above.
    IF r.kind IN ('escalation', 'reminder', 'validation') AND r.push_outbox_id IS NULL AND r.push_state = 'not_requested' THEN
      v_push := NULL; v_push_status := NULL; v_push_reason := NULL;
      BEGIN
        IF r.incident_id IS NOT NULL THEN
          SELECT * INTO STRICT i FROM smarter_private.reliability_incidents WHERE id = r.incident_id;
        END IF;
        INSERT INTO public.push_outbox (recipient_user_id, title, body, url, event, tag, status, related_entity_id)
        VALUES (s.owner_user_id,
                left(CASE WHEN r.kind = 'validation' THEN 'Reliability Controller Validation'
                          ELSE 'AI Agent Needed: ' || smarter_private.reliability_one_line(i.title, 100) END, 120),
                left(CASE WHEN r.kind = 'validation' THEN smarter_private.reliability_one_line(r.body, 400)
                          ELSE upper(i.severity) || ': ' || smarter_private.reliability_one_line(i.alertname, 160)
                               || ' (' || smarter_private.reliability_scope_id(i.scope) || '). Open Messenger for the agent handoff.' END, 500),
                '/hub/messenger?conversation=' || v_conversation::text,
                'reliability_escalation',
                'reliability:' || coalesce(r.incident_id::text, 'validation:' || r.id::text),
                'pending',
                r.incident_id)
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
         SET push_outbox_id = v_push, push_state = v_push_state, push_detail = v_push_reason
       WHERE id = r.id;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('sent', v_sent, 'rate_limited', v_limited, 'failed', v_failed, 'suppressed', v_suppressed);
END
$fn$;

REVOKE ALL ON FUNCTION smarter_private.reliability_deliver_notifications(integer, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.reliability_deliver_notifications(integer, bigint) TO service_role;

-- @probe-for: smarter_private.reliability_deliver_notifications
-- Builds a drill-stream incident with an older waiting message and a newer
-- one, delivers only the older: it must come back superseded and unsent, and
-- nothing is sent. Unwinds, so nothing persists.
DO $probe$
DECLARE
  v_incident uuid;
  v_old bigint;
  v_new bigint;
  v_out jsonb;
BEGIN
  BEGIN
    INSERT INTO smarter_private.reliability_incidents
      (fingerprint, incident_class, title, severity, source, alertname, group_key,
       first_observed_at, last_observed_at, opened_at)
    VALUES ('engine-alarm-cap-install-probe', 'engine_crash', 'install probe', 'critical',
            'engine-crash-alarm', 'EngineCrashAlarmDrill', 'engine_crash_drill|cap-probe',
            clock_timestamp(), clock_timestamp(), clock_timestamp())
    RETURNING id INTO v_incident;
    INSERT INTO smarter_private.reliability_notifications (incident_id, seq, kind, request_id, body, state, group_key)
    VALUES (v_incident, 1, 'escalation', gen_random_uuid(), 'install probe: older', 'rate_limited', 'engine_crash_drill|cap-probe')
    RETURNING id INTO v_old;
    INSERT INTO smarter_private.reliability_notifications (incident_id, seq, kind, request_id, body, state, group_key)
    VALUES (v_incident, 2, 'status_change', gen_random_uuid(), 'install probe: newer', 'queued', 'engine_crash_drill|cap-probe')
    RETURNING id INTO v_new;
    v_out := smarter_private.reliability_deliver_notifications(1, v_old);
    IF v_out ? 'skipped' THEN
      NULL;  -- the controller's tick holds the settings row; supersession is then proved by the law test and the live check
    ELSIF coalesce((v_out->>'sent')::int, -1) <> 0
       OR (SELECT state FROM smarter_private.reliability_notifications WHERE id = v_old) <> 'superseded'
       OR (SELECT state FROM smarter_private.reliability_notifications WHERE id = v_new) <> 'queued' THEN
      RAISE EXCEPTION 'engine alarm cap probe: the older message was not superseded (%)', v_out;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END
$probe$;

COMMIT;
