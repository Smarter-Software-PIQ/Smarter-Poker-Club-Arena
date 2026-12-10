-- 20261210073140_the_owner_hears_only_money.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE OWNER HEARS ONLY MONEY (owner decision, Dan, 2026-12-10 01:25 Chicago:
-- "NARROW").
--
-- WHAT WENT WRONG. On 2026-12-09 the SmarterPokerOfficial account sent Dan
-- 17+ Messenger messages and phone pushes in one day: ENGINE HEALTH ENDPOINT
-- UNREACHABLE / RECOVERED and other engine-crash-alarm status changes, engine
-- DRILL notices, AI AGENT NEEDED escalations for PagerDeliveryFailing and other
-- monitoring_self alarms, reminders. Every one of them reached him through the
-- Reliability Controller's outbox (smarter_private.reliability_enqueue_notification
-- -> smarter_private.reliability_deliver_notifications); the engine cutover
-- cycle note (public.fn_ca_note_cycle_did_not_seal) wrote straight into the
-- same conversation. Agents already work every incident from the tables
-- (incidents, observations, rendered handoffs, fn_claim_reliability_incident);
-- the messages added nothing but noise.
--
-- THE POLICY, hard-coded in the functions (no setting reopens it):
--   * The owner hears about exactly one kind of incident: incident_class
--     'money_integrity', severity 'critical', not a drill
--     (smarter_private.reliability_owner_hears). Only that incident's
--     escalation is queued; every other notification (other classes, warnings,
--     drills, engine-crash-alarm status changes, reminders, validation
--     messages) is born 'suppressed_observe' and never sent.
--   * Queued money escalations are not sent one by one. At most ONE short
--     summary message per America/Chicago day, from 08:00 Chicago, lists every
--     new critical money-integrity incident since the last summary, with one
--     phone push. smarter_private.reliability_owner_money_summaries is keyed
--     by the Chicago date, so a second summary on one day is impossible. A day
--     with nothing new sends nothing.
--   * reliability_settings.notify_mode and max_dm_per_hour are no longer read
--     by enqueue, escalate or delivery: flipping them changes nothing.
--   * Engine cutover cycle notes are recorded in ca_cutover_cycle_notes and
--     never messaged.
--   * The escalation drill's expected outcome is now "recorded and withheld":
--     public.fn_reliability_drill('verify') passes when the drill incident and
--     its escalation row exist, the row is suppressed, and no message and no
--     push were written. It is a read and raises nothing.
-- Incidents, observations, rendered handoffs (the body column), claims and
-- the incident state machine are untouched: everything is recorded exactly as
-- before, only the owner messages stop. Business messages from the same
-- sender (invoice reminders, weekly close posts, satellite award receipts) are
-- not reliability alerts and are not touched.
--
-- Supersedes the rejected all-off draft 20261210052847 (never merged). Pins the
-- production bodies it replaces by md5(prosrc). One transaction, no hot table
-- lock: one new private table, function replacements, comments.
--
-- Law test: tests/the-owner-hears-only-money.law.test.ts
-- @live-proof: (SELECT to_regclass('smarter_private.reliability_owner_money_summaries') IS NOT NULL AND strpos(pg_get_functiondef('smarter_private.reliability_enqueue_notification(uuid,text,text)'::regprocedure), 'reliability_owner_hears') > 0 AND strpos(pg_get_functiondef('smarter_private.reliability_enqueue_notification(uuid,text,text)'::regprocedure), 'notify_mode') = 0 AND strpos(pg_get_functiondef('smarter_private.reliability_deliver_notifications(integer,bigint)'::regprocedure), 'reliability_owner_money_summary') > 0 AND strpos(pg_get_functiondef('smarter_private.reliability_deliver_notifications(integer,bigint)'::regprocedure), 'fn_send_message_once') = 0 AND strpos(pg_get_functiondef('public.fn_ca_note_cycle_did_not_seal(text,text)'::regprocedure), 'social_messages') = 0 AND NOT has_function_privilege('anon', 'smarter_private.reliability_deliver_notifications(integer,bigint)', 'EXECUTE') AND has_function_privilege('service_role', 'smarter_private.reliability_deliver_notifications(integer,bigint)', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $guard$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('smarter_private.reliability_enqueue_notification(uuid,text,text)', '58a490e139d8a1d5a488ef1e53cdcddd'),
      ('smarter_private.reliability_deliver_notifications(integer,bigint)', '90d4d70d4baaccd5e4969e3e474745b5'),
      ('smarter_private.reliability_escalate(uuid,text)', '203ae4157ec31ed103da6859b9dd4442'),
      ('public.fn_reliability_drill(text,text)', 'f84f196858deab63b07560140d55769d'),
      ('public.fn_ca_note_cycle_did_not_seal(text,text)', '86f9e23dec877b2e384cfbcf971ce239')
    ) AS t(sig, want)
  LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM r.want THEN
      RAISE EXCEPTION '% changed since this migration was derived; re-derive the owner-hears-only-money edit from the live body', r.sig;
    END IF;
  END LOOP;
END
$guard$;

-- One row per America/Chicago day on which a money summary was sent. The key
-- is the whole "at most one per day" guarantee. No foreign keys (CLAUDE.md
-- section 2 rule 7).
CREATE TABLE smarter_private.reliability_owner_money_summaries (
  summary_date     date PRIMARY KEY,
  notification_ids bigint[] NOT NULL,
  incident_ids     uuid[] NOT NULL,
  body             text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  message_id       uuid,
  push_outbox_id   uuid,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE smarter_private.reliability_owner_money_summaries IS
  'The owner hears only money (20261210073140): one daily summary of new critical money-integrity incidents per America/Chicago day, keyed by that day.';
REVOKE ALL ON smarter_private.reliability_owner_money_summaries FROM PUBLIC, anon, authenticated;
ALTER TABLE smarter_private.reliability_owner_money_summaries ENABLE ROW LEVEL SECURITY;

COMMENT ON COLUMN smarter_private.reliability_settings.notify_mode IS
  'Not read by enqueue, escalate or delivery since 20261210073140: the owner hears only critical money-integrity incidents, in one daily summary, whatever this says.';
COMMENT ON COLUMN smarter_private.reliability_settings.max_dm_per_hour IS
  'Not read since 20261210073140: owner messages are at most one money summary per America/Chicago day.';

-- THE POLICY. True only for a critical money-integrity incident that is not a
-- drill. Every other incident is recorded and never messaged.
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
COMMENT ON FUNCTION smarter_private.reliability_owner_hears(uuid) IS
  'The owner hears only money (20261210073140): true only for incident_class money_integrity, severity critical, not a drill.';
REVOKE ALL ON FUNCTION smarter_private.reliability_owner_hears(uuid) FROM PUBLIC, anon, authenticated;

-- Door 1: a notification is queued only for a critical money-integrity
-- escalation. Everything else is born suppressed, with its rendered handoff on
-- the row for agents. notify_mode is not read.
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

-- Escalation grouping. A critical money-integrity incident joins only a money
-- escalation still waiting for the summary (so it is never hidden inside a
-- message that already went out, or one that was suppressed); otherwise it
-- gets its own queued row. Every other incident groups as before, against
-- whatever its group last recorded, and is never messaged. notify_mode is not
-- read.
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

-- The daily money summary. Sends nothing before 08:00 America/Chicago, on a
-- day that already has a summary, or when nothing new is waiting. Otherwise
-- one Messenger message listing every new critical money-integrity incident
-- since the last summary, and one phone push.
CREATE OR REPLACE FUNCTION smarter_private.reliability_owner_money_summary(p_now timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  c_zone CONSTANT text := 'America/Chicago';
  c_send_from CONSTANT time := time '08:00';
  c_listed CONSTANT integer := 12;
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
  SELECT string_agg(format('- %s (%s), first seen %s, %s',
                           smarter_private.reliability_one_line(i.title, 110),
                           smarter_private.reliability_one_line(i.alertname, 70),
                           to_char(i.opened_at AT TIME ZONE c_zone, 'FMMon FMDD FMHH12:MI AM'),
                           i.status),
                    E'\n' ORDER BY k.ord)
    INTO v_lines
    FROM unnest(v_incidents) WITH ORDINALITY AS k(id, ord)
    JOIN smarter_private.reliability_incidents i ON i.id = k.id
   WHERE k.ord <= c_listed;
  v_body := left(
    'MONEY INTEGRITY DAILY SUMMARY, ' || to_char(v_day, 'FMMon FMDD, YYYY') || ' (Chicago)' || E'\n'
    || v_count::text || CASE WHEN v_count = 1 THEN ' new critical money-integrity incident' ELSE ' new critical money-integrity incidents' END
    || ' since the last summary:' || E'\n'
    || coalesce(v_lines, '')
    || CASE WHEN v_count > c_listed THEN E'\n' || 'And ' || (v_count - c_listed)::text || ' more.' ELSE '' END
    || E'\n' || 'Agents hold every handoff and are working them.', 2000);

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
COMMENT ON FUNCTION smarter_private.reliability_owner_money_summary(timestamptz) IS
  'The owner hears only money (20261210073140): at most one Messenger summary (and one push) per America/Chicago day, from 08:00, of new critical money-integrity incidents.';
REVOKE ALL ON FUNCTION smarter_private.reliability_owner_money_summary(timestamptz) FROM PUBLIC, anon, authenticated;

-- Door 2: the outbox. It never sends a notification by itself: anything
-- waiting that is not a critical money-integrity escalation is suppressed, and
-- the money ones go out only in the daily summary (on the tick, never on a
-- single-row call). notify_mode and max_dm_per_hour are not read.
CREATE OR REPLACE FUNCTION smarter_private.reliability_deliver_notifications(p_limit integer DEFAULT 10, p_only_id bigint DEFAULT NULL::bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  s smarter_private.reliability_settings;
  v_suppressed integer := 0;
  v_summary jsonb := jsonb_build_object('sent', 0, 'reason', 'single-row call');
BEGIN
  IF COALESCE(auth.role(), '') NOT IN ('', 'service_role') THEN
    RAISE EXCEPTION 'smarter_private.reliability_deliver_notifications is service-only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO s FROM smarter_private.reliability_settings WHERE id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('skipped', 'busy');
  END IF;
  -- THE OWNER HEARS ONLY MONEY (20261210073140).
  UPDATE smarter_private.reliability_notifications n
     SET state = 'suppressed_observe',
         last_error = 'owner_hears_only_money: recorded for agents, not messaged (20261210073140)'
   WHERE n.state IN ('queued', 'rate_limited')
     AND (p_only_id IS NULL OR n.id = p_only_id)
     AND NOT (n.kind = 'escalation' AND n.incident_id IS NOT NULL
              AND smarter_private.reliability_owner_hears(n.incident_id));
  GET DIAGNOSTICS v_suppressed = ROW_COUNT;
  -- A money escalation is never held by an hourly cap any more.
  UPDATE smarter_private.reliability_notifications n
     SET state = 'queued', last_error = NULL
   WHERE n.state = 'rate_limited' AND (p_only_id IS NULL OR n.id = p_only_id);
  IF p_only_id IS NULL THEN
    v_summary := smarter_private.reliability_owner_money_summary(NULL);
  END IF;
  RETURN jsonb_build_object('sent', coalesce((v_summary->>'sent')::integer, 0),
                            'rate_limited', 0,
                            'failed', coalesce((v_summary->>'failed')::integer, 0),
                            'suppressed', v_suppressed,
                            'owner_hears_only_money', true,
                            'summary', v_summary);
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.reliability_deliver_notifications(integer, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.reliability_deliver_notifications(integer, bigint) TO service_role;

-- Door 3: engine cutover cycle notes are recorded, never messaged.
CREATE OR REPLACE FUNCTION public.fn_ca_note_cycle_did_not_seal(p_cycle text, p_note text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  v_note text;
BEGIN
  IF p_cycle IS NULL OR p_cycle !~ '^\d{4}-\d{2}-\d{2}(T\d{2})?$' THEN
    RAISE EXCEPTION 'cycle must be YYYY-MM-DD or YYYY-MM-DDTHH, got %', p_cycle;
  END IF;
  v_note := btrim(regexp_replace(coalesce(p_note, ''), '[\r\n]+', ' ', 'g'));
  IF length(v_note) = 0 OR length(v_note) > 500 THEN
    RAISE EXCEPTION 'note must be 1 to 500 characters';
  END IF;
  INSERT INTO smarter_private.ca_cutover_cycle_notes (cycle, note)
  VALUES (p_cycle, v_note)
  ON CONFLICT (cycle) DO NOTHING;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('sent', false, 'reason', 'already noted', 'cycle', p_cycle);
  END IF;
  -- THE OWNER HEARS ONLY MONEY (20261210073140): recorded, not messaged.
  RETURN jsonb_build_object('sent', false, 'recorded', true, 'reason', 'owner_hears_only_money', 'cycle', p_cycle);
END
$function$;
COMMENT ON FUNCTION public.fn_ca_note_cycle_did_not_seal(text, text) IS
  'Records one note per three-hourly engine cutover cycle that did not seal (O27); never messages the owner since 20261210073140 (the owner hears only money).';
REVOKE ALL ON FUNCTION public.fn_ca_note_cycle_did_not_seal(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_note_cycle_did_not_seal(text, text) TO service_role;

-- The drill's expected outcome is now "recorded and withheld". verify is a
-- read; it never raises for a drill that did what it should.
CREATE OR REPLACE FUNCTION public.fn_reliability_drill(p_action text, p_drill_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  c_source CONSTANT text := 'reliability-drill';
  c_gap CONSTANT interval := interval '10 minutes';
  d smarter_private.reliability_drills;
  v_last timestamptz;
  v_key text;
  v_name text;
  v_summary text;
  v_inbox bigint;
  v_incident uuid;
  s smarter_private.reliability_settings;
  i smarter_private.reliability_incidents;
  n smarter_private.reliability_notifications;
  v_escalations integer;
  v_messages integer;
  v_pushes integer;
  v_resolved_disposition text;
  v_withheld boolean;
  v_resolved boolean;
BEGIN
  IF COALESCE(auth.role(), '') NOT IN ('', 'service_role') THEN
    RAISE EXCEPTION 'public.fn_reliability_drill is service-only' USING ERRCODE = '42501';
  END IF;
  IF p_drill_id IS NULL OR p_drill_id !~ '^[a-z0-9][a-z0-9-]{5,47}$' THEN
    RAISE EXCEPTION 'RELIABILITY_DRILL_INVALID: drill id must be 6 to 48 lowercase letters, digits or hyphens' USING ERRCODE = '22023';
  END IF;
  v_key := 'drill:' || p_drill_id;
  v_name := 'Drill No Action Needed ' || p_drill_id;

  IF p_action = 'start' THEN
    PERFORM pg_advisory_xact_lock(hashtext('reliability-drill'));
    SELECT * INTO d FROM smarter_private.reliability_drills WHERE drill_id = p_drill_id;
    IF FOUND THEN
      RETURN jsonb_build_object('action', 'start', 'drill_id', d.drill_id, 'idempotent', true,
        'requested_at', d.requested_at, 'firing_inbox_event_id', d.firing_inbox_event_id, 'incident_id', d.incident_id);
    END IF;
    SELECT max(requested_at) INTO v_last FROM smarter_private.reliability_drills;
    IF v_last IS NOT NULL AND v_last > clock_timestamp() - c_gap THEN
      RAISE EXCEPTION 'RELIABILITY_DRILL_REFUSED: the last drill started at %, less than 10 minutes ago', v_last USING ERRCODE = 'P0001';
    END IF;
    v_summary := 'This is a Reliability Controller escalation drill (drill ' || p_drill_id
      || '). No action is needed: it is recorded for agents and never messaged, and resolves itself.';
    INSERT INTO smarter_private.reliability_drills (drill_id, alertname) VALUES (p_drill_id, v_name);
    -- The real intake, exactly as a producer calls it.
    v_inbox := public.fn_record_operational_alert(c_source, v_key, v_name, 'firing', 'critical',
      jsonb_build_object(
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
        'drill_id', p_drill_id,
        'drill', true,
        'summary', v_summary,
        'labels', jsonb_build_object('run', p_drill_id, 'component', 'reliability-drill'),
        'alert', jsonb_build_object('annotations', jsonb_build_object('summary', v_summary))));
    SELECT o.incident_id INTO v_incident FROM smarter_private.reliability_observations o
     WHERE o.inbox_event_id = v_inbox AND o.status = 'firing' ORDER BY o.id LIMIT 1;
    UPDATE smarter_private.reliability_drills SET firing_inbox_event_id = v_inbox, incident_id = v_incident
     WHERE drill_id = p_drill_id;
    RETURN jsonb_build_object('action', 'start', 'drill_id', p_drill_id, 'idempotent', false,
      'firing_inbox_event_id', v_inbox, 'incident_id', v_incident);
  END IF;

  SELECT * INTO d FROM smarter_private.reliability_drills WHERE drill_id = p_drill_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RELIABILITY_DRILL_UNKNOWN: no drill %', p_drill_id USING ERRCODE = 'P0002';
  END IF;

  IF p_action = 'resolve' THEN
    IF d.resolved_inbox_event_id IS NOT NULL THEN
      RETURN jsonb_build_object('action', 'resolve', 'drill_id', d.drill_id, 'idempotent', true,
        'resolved_inbox_event_id', d.resolved_inbox_event_id);
    END IF;
    v_inbox := public.fn_record_operational_alert(c_source, v_key || ':resolved', d.alertname, 'resolved', 'info',
      jsonb_build_object(
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
        'drill_id', p_drill_id,
        'drill', true,
        'resolves', v_key,
        'resolved_at', clock_timestamp(),
        'summary', 'Reliability Controller drill ' || p_drill_id || ' verified and resolved by the drill.',
        'labels', jsonb_build_object('run', p_drill_id, 'component', 'reliability-drill')));
    UPDATE smarter_private.reliability_drills
       SET resolve_requested_at = clock_timestamp(), resolved_inbox_event_id = v_inbox
     WHERE drill_id = p_drill_id;
    RETURN jsonb_build_object('action', 'resolve', 'drill_id', p_drill_id, 'idempotent', false, 'resolved_inbox_event_id', v_inbox);
  END IF;

  IF p_action IS DISTINCT FROM 'verify' THEN
    RAISE EXCEPTION 'RELIABILITY_DRILL_INVALID: action must be start, resolve or verify' USING ERRCODE = '22023';
  END IF;

  -- verify: a read of what the controller did with the drill. THE OWNER HEARS
  -- ONLY MONEY (20261210073140): the expected outcome is an escalation that is
  -- recorded (incident, notification row with its rendered handoff) and
  -- withheld (suppressed, no Messenger message, no push).
  SELECT * INTO STRICT s FROM smarter_private.reliability_settings WHERE id;
  SELECT * INTO i FROM smarter_private.reliability_incidents WHERE id = d.incident_id;
  SELECT * INTO n FROM smarter_private.reliability_notifications x
   WHERE x.incident_id = d.incident_id AND x.kind = 'escalation' ORDER BY x.id LIMIT 1;
  SELECT count(*) INTO v_escalations FROM smarter_private.reliability_notification_incidents ni
    JOIN smarter_private.reliability_notifications x ON x.id = ni.notification_id
   WHERE ni.incident_id = d.incident_id AND x.kind = 'escalation';
  SELECT count(*) INTO v_messages FROM public.social_messages m
   WHERE (n.request_id IS NOT NULL AND m.request_id = n.request_id) OR (n.message_id IS NOT NULL AND m.id = n.message_id);
  SELECT count(*) INTO v_pushes FROM public.push_outbox p
   WHERE d.incident_id IS NOT NULL AND p.related_entity_id = d.incident_id AND p.event = 'reliability_escalation';
  SELECT o.disposition INTO v_resolved_disposition FROM smarter_private.reliability_observations o
   WHERE d.resolved_inbox_event_id IS NOT NULL AND o.inbox_event_id = d.resolved_inbox_event_id AND o.status = 'resolved'
   ORDER BY o.id LIMIT 1;
  v_withheld := i.id IS NOT NULL AND i.incident_class = 'reliability_drill' AND i.severity = 'critical'
    AND v_escalations = 1 AND n.id IS NOT NULL AND n.state = 'suppressed_observe'
    AND n.message_id IS NULL AND n.push_outbox_id IS NULL AND v_messages = 0 AND v_pushes = 0;
  v_resolved := v_resolved_disposition = 'applied' AND i.status IN ('verifying', 'recovered', 'closed');
  RETURN jsonb_build_object(
    'action', 'verify', 'drill_id', d.drill_id, 'requested_at', d.requested_at,
    'firing_inbox_event_id', d.firing_inbox_event_id, 'resolved_inbox_event_id', d.resolved_inbox_event_id,
    'expected_outcome', 'recorded_and_withheld',
    'incident', CASE WHEN i.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id', i.id, 'status', i.status, 'severity', i.severity, 'incident_class', i.incident_class,
      'escalation_state', i.escalation_state, 'title', i.title, 'opened_at', i.opened_at) END,
    'notification', CASE WHEN n.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id', n.id, 'state', n.state, 'message_id', n.message_id, 'request_id', n.request_id,
      'push_outbox_id', n.push_outbox_id, 'push_state', n.push_state, 'push_detail', n.push_detail,
      'sent_at', n.sent_at, 'last_error', n.last_error) END,
    'escalation_notifications', v_escalations, 'messages_for_request', v_messages, 'push_rows', v_pushes,
    'resolved_disposition', v_resolved_disposition,
    'withheld', coalesce(v_withheld, false), 'resolved', coalesce(v_resolved, false),
    'pass', coalesce(v_withheld, false) AND coalesce(v_resolved, false));
END
$function$;
REVOKE ALL ON FUNCTION public.fn_reliability_drill(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_reliability_drill(text, text) TO service_role;

-- PROBES. Each runs inside a subtransaction that is always undone.

-- @probe-for: smarter_private.reliability_deliver_notifications
-- Fixtures: an engine-crash-alarm status change, a monitoring_self critical
-- escalation, a money warning, a money drill, a validation message, and a
-- critical money-integrity escalation. Only the last may be queued, and a
-- single-row delivery call sends nothing.
DO $probe$
DECLARE
  v_engine uuid; v_self uuid; v_warn uuid; v_drill uuid; v_money uuid;
  n_engine bigint; n_self bigint; n_warn bigint; n_drill bigint; n_money bigint; n_valid bigint;
  v_out jsonb;
BEGIN
  INSERT INTO smarter_private.reliability_incidents (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
  VALUES ('ohom-probe-engine', 'engine_crash', 'probe', 'critical', 'engine-crash-alarm', 'EngineUnreachable', 'engine_crash|ohom-probe', clock_timestamp(), clock_timestamp(), clock_timestamp())
  RETURNING id INTO v_engine;
  INSERT INTO smarter_private.reliability_incidents (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
  VALUES ('ohom-probe-self', 'monitoring_self', 'probe', 'critical', 'alertmanager', 'PagerDeliveryFailing', 'monitoring_self|ohom-probe', clock_timestamp(), clock_timestamp(), clock_timestamp())
  RETURNING id INTO v_self;
  INSERT INTO smarter_private.reliability_incidents (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
  VALUES ('ohom-probe-warn', 'money_integrity', 'probe', 'warning', 'financial-alerts', 'probe_warning', 'money_integrity|ohom-probe-warn', clock_timestamp(), clock_timestamp(), clock_timestamp())
  RETURNING id INTO v_warn;
  INSERT INTO smarter_private.reliability_incidents (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
  VALUES ('ohom-probe-drill', 'money_integrity', 'probe', 'critical', 'drift-incidents', 'fn_ca_alarm_drill', 'money_integrity|ohom-probe-drill', clock_timestamp(), clock_timestamp(), clock_timestamp())
  RETURNING id INTO v_drill;
  INSERT INTO smarter_private.reliability_incidents (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
  VALUES ('ohom-probe-money', 'money_integrity', 'probe', 'critical', 'financial-alerts', 'probe_money', 'money_integrity|ohom-probe-money', clock_timestamp(), clock_timestamp(), clock_timestamp())
  RETURNING id INTO v_money;
  n_engine := smarter_private.reliability_enqueue_notification(v_engine, 'status_change', 'probe status change');
  n_self := smarter_private.reliability_enqueue_notification(v_self, 'escalation', 'probe escalation');
  n_warn := smarter_private.reliability_enqueue_notification(v_warn, 'escalation', 'probe escalation');
  n_drill := smarter_private.reliability_enqueue_notification(v_drill, 'escalation', 'probe escalation');
  n_money := smarter_private.reliability_enqueue_notification(v_money, 'escalation', 'probe escalation');
  n_valid := smarter_private.reliability_enqueue_notification(NULL, 'validation', 'probe validation');
  IF (SELECT count(*) FROM smarter_private.reliability_notifications
       WHERE id IN (n_engine, n_self, n_warn, n_drill, n_valid) AND state = 'suppressed_observe') <> 5 THEN
    RAISE EXCEPTION 'owner-hears-only-money probe: a noisy notification was not born suppressed';
  END IF;
  IF (SELECT state FROM smarter_private.reliability_notifications WHERE id = n_money) <> 'queued' THEN
    RAISE EXCEPTION 'owner-hears-only-money probe: a critical money escalation was not queued';
  END IF;
  -- A row an older function left queued is suppressed by the outbox.
  UPDATE smarter_private.reliability_notifications SET state = 'queued', last_error = NULL WHERE id = n_engine;
  v_out := smarter_private.reliability_deliver_notifications(5, n_engine);
  IF NOT (v_out ? 'skipped') THEN
    IF coalesce((v_out->>'sent')::integer, -1) <> 0
       OR (SELECT state FROM smarter_private.reliability_notifications WHERE id = n_engine) <> 'suppressed_observe' THEN
      RAISE EXCEPTION 'owner-hears-only-money probe: the outbox did not suppress an engine alarm (%)', v_out;
    END IF;
    v_out := smarter_private.reliability_deliver_notifications(1, n_money);
    IF coalesce((v_out->>'sent')::integer, -1) <> 0
       OR (SELECT state FROM smarter_private.reliability_notifications WHERE id = n_money) <> 'queued' THEN
      RAISE EXCEPTION 'owner-hears-only-money probe: a single-row call sent or dropped a money escalation (%)', v_out;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.social_messages m WHERE m.request_id IN
                 (SELECT request_id FROM smarter_private.reliability_notifications WHERE id IN (n_engine, n_self, n_warn, n_drill, n_money, n_valid))) THEN
    RAISE EXCEPTION 'owner-hears-only-money probe: a probe notification reached Messenger';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.reliability_owner_money_summary
-- Where the settings row exists (production) a far-future day is summarised
-- twice: the first call sends exactly one message and one push for the
-- critical money incident and never lists the warning; the second sends
-- nothing. Before 08:00 Chicago nothing is sent. On a schema-only copy only
-- the clock gate runs.
DO $probe$
DECLARE
  v_money uuid; v_warn uuid; n_money bigint; n_warn bigint;
  v_day timestamptz := ((date '2099-06-15' + time '09:30') AT TIME ZONE 'America/Chicago');
  v_early timestamptz := ((date '2099-06-16' + time '07:59') AT TIME ZONE 'America/Chicago');
  v_first jsonb; v_second jsonb; v_out jsonb;
BEGIN
  v_out := smarter_private.reliability_owner_money_summary(v_early);
  IF coalesce((v_out->>'sent')::integer, -1) <> 0 OR v_out->>'reason' <> 'before 08:00 America/Chicago' THEN
    RAISE EXCEPTION 'money summary probe: sent before 08:00 Chicago (%)', v_out;
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.reliability_settings WHERE id) THEN
    INSERT INTO smarter_private.reliability_incidents (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
    VALUES ('ohom-sum-money', 'money_integrity', 'Probe money incident', 'critical', 'financial-alerts', 'probe_money', 'money_integrity|ohom-sum', clock_timestamp(), clock_timestamp(), clock_timestamp())
    RETURNING id INTO v_money;
    INSERT INTO smarter_private.reliability_incidents (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
    VALUES ('ohom-sum-warn', 'money_integrity', 'Probe warning incident', 'warning', 'financial-alerts', 'probe_warning', 'money_integrity|ohom-sum', clock_timestamp(), clock_timestamp(), clock_timestamp())
    RETURNING id INTO v_warn;
    n_money := smarter_private.reliability_enqueue_notification(v_money, 'escalation', 'probe');
    n_warn := smarter_private.reliability_enqueue_notification(v_warn, 'escalation', 'probe');
    INSERT INTO smarter_private.reliability_notification_incidents (notification_id, incident_id) VALUES (n_money, v_warn) ON CONFLICT DO NOTHING;
    v_first := smarter_private.reliability_owner_money_summary(v_day);
    IF coalesce((v_first->>'sent')::integer, -1) <> 1 OR (v_first->>'message_id') IS NULL THEN
      RAISE EXCEPTION 'money summary probe: the first summary of the day was not sent (%)', v_first;
    END IF;
    IF (SELECT count(*) FROM public.social_messages m WHERE m.id = (v_first->>'message_id')::uuid
          AND m.content LIKE 'MONEY INTEGRITY DAILY SUMMARY%' AND m.content LIKE '%Probe money incident%'
          AND m.content NOT LIKE '%Probe warning incident%') <> 1 THEN
      RAISE EXCEPTION 'money summary probe: the summary text is wrong';
    END IF;
    IF (SELECT count(*) FROM public.push_outbox p WHERE p.tag = 'reliability:money-summary:2099-06-15') > 1
       OR (v_first->>'push_state') IS NULL THEN
      RAISE EXCEPTION 'money summary probe: the summary wrote more than one push or did not record its push (%)', v_first;
    END IF;
    IF (SELECT state FROM smarter_private.reliability_notifications WHERE id = n_money) <> 'persisted_in_messenger'
       OR (SELECT state FROM smarter_private.reliability_notifications WHERE id = n_warn) <> 'suppressed_observe' THEN
      RAISE EXCEPTION 'money summary probe: notification states are wrong after the summary';
    END IF;
    n_money := smarter_private.reliability_enqueue_notification(v_money, 'escalation', 'probe again');
    v_second := smarter_private.reliability_owner_money_summary(v_day + interval '3 hours');
    IF coalesce((v_second->>'sent')::integer, -1) <> 0 OR v_second->>'reason' <> 'already summarised today' THEN
      RAISE EXCEPTION 'money summary probe: a second summary on one day (%)', v_second;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_note_cycle_did_not_seal
-- A cycle note is recorded and writes no Messenger message; a replay records
-- nothing more.
DO $probe$
DECLARE
  v_first jsonb;
  v_replay jsonb;
BEGIN
  v_first := public.fn_ca_note_cycle_did_not_seal('1999-01-01T01', 'Probe note, undone with its subtransaction.');
  IF coalesce((v_first->>'sent')::boolean, true) OR NOT coalesce((v_first->>'recorded')::boolean, false)
     OR (SELECT message_id FROM smarter_private.ca_cutover_cycle_notes WHERE cycle = '1999-01-01T01') IS NOT NULL THEN
    RAISE EXCEPTION 'cutover note probe: the note was messaged or not recorded (%)', v_first;
  END IF;
  v_replay := public.fn_ca_note_cycle_did_not_seal('1999-01-01T01', 'Again.');
  IF coalesce((v_replay->>'sent')::boolean, true) OR v_replay->>'reason' <> 'already noted' THEN
    RAISE EXCEPTION 'cutover note probe: a replay was not refused (%)', v_replay;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_reliability_drill
-- verify of an unknown drill refuses with its own code; the body compiles and
-- runs to that point.
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_reliability_drill('verify', 'ohom-probe-no-such-drill');
    RAISE EXCEPTION 'drill probe: an unknown drill was verified';
  EXCEPTION WHEN no_data_found THEN
    IF SQLERRM NOT LIKE 'RELIABILITY_DRILL_UNKNOWN%' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
