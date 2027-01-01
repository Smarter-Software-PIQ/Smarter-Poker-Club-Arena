-- 20270101193000_a_critical_issue_that_is_still_open_reaches_his_messenger.sql
--
-- A CRITICAL ISSUE THAT IS STILL OPEN REACHES HIS MESSENGER (owner order, 2026-12-25
-- 10:41 AM Central): "IF ITS A CRITICAL ISSUE, IT SHOULD BE SENT TO MY MESSENGER INSIDE
-- OF SMARTER POKER". Takes over #15208, whose rule and summary text these are.
--
-- WHAT WAS TRUE. The 8 AM message listed critical money alerts and nothing else, cleared
-- or not. A tournament, a table, a release or a failing job never reached him there, and
-- what did was mostly over: of the 37 money alerts due on the seven mornings of December
-- 26 to January 1, 27 had cleared before 8 AM and 3 more were waiting for their
-- clearance to be confirmed.
--
-- THE RULE NOW, in one function:
--   A critical alert of any class that is not a drill, while it is still a problem.
--   Recovered and closed are over. So is verifying: its source has sent its all-clear and
--     the controller only waits half an hour to confirm it. If it fires again it is
--     escalated again and is back in the list.
--   stale_unverified stays: it went quiet and nobody has confirmed a fix.
--   Not one whose finding the door of the money findings read a second time and kept for
--     the agents (20270101170500).
-- One message a day from 8 AM, one push, at most six lines and "And N more.", as before.
-- Money that is really missing does not wait for it: the door sends that at once.
--
-- Nothing old is sent when this installs: it touches no waiting row.
--
-- @replaces-md5: smarter_private.reliability_owner_hears(uuid)=67ea324786cb5b0d2bce09c606737f96
-- @replaces-md5: smarter_private.reliability_owner_money_summary(timestamp with time zone)=a2f7e23716b1cff19e3505283a8cadf8
-- @live-proof: md5(pg_get_functiondef('smarter_private.reliability_owner_hears(uuid)'::regprocedure)) = '42bf178a1849a8f41e70b6c99568a831'
-- @live-proof: md5(pg_get_functiondef('smarter_private.reliability_owner_money_summary(timestamp with time zone)'::regprocedure)) = 'e06838ed38980e9503a447e9fe1e2f12'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE r record;
BEGIN
  IF to_regclass('smarter_private.ca_money_second_readings') IS NULL THEN
    RAISE EXCEPTION 'A_CRITICAL_ISSUE_STILL_OPEN_20270101: install 20270101170500_a_money_alert_proves_itself_before_it_reaches_the_owner first';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.reliability_owner_hears(uuid)', '67ea324786cb5b0d2bce09c606737f96'),
    ('smarter_private.reliability_owner_money_summary(timestamp with time zone)', 'a2f7e23716b1cff19e3505283a8cadf8')
  ) AS installed(signature, pre) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pre THEN
      RAISE EXCEPTION 'A_CRITICAL_ISSUE_STILL_OPEN_20270101: pre-image drift on %', r.signature;
    END IF;
  END LOOP;
END
$pre$;

-- True only when every source of the alert is a finding the door read and kept for the
-- agents. One that was sent, is still waiting, or never came to the door is not held.
CREATE OR REPLACE FUNCTION smarter_private.ca_money_finding_is_held(p_incident_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH alert AS (
    SELECT i.fingerprint, i.opened_at FROM smarter_private.reliability_incidents i WHERE i.id = p_incident_id
  ), member AS (
    SELECT m.member_key AS k, a.opened_at, substring(m.member_key FROM '([0-9a-f]{8}-[0-9a-f-]{27})$')::uuid AS id
      FROM alert a JOIN smarter_private.reliability_alert_members m ON m.fingerprint = a.fingerprint AND m.last_firing_at >= a.opened_at
  ), finding AS (
    SELECT m.k, CASE
        WHEN starts_with(m.k, 'drift-incidents:') THEN ARRAY[m.id]
        WHEN starts_with(m.k, 'financial-alerts:drift_incident:') THEN ARRAY(SELECT f.context ->> 'incident_id' FROM public.financial_alerts f WHERE f.id = m.id)::uuid[]
        -- The agents' own alerts that stand beside a finding.
        ELSE ARRAY(SELECT d.id FROM public.ca_drift_incidents d WHERE d.last_seen_at >= m.opened_at - interval '5 minutes' AND d.source = CASE
            WHEN starts_with(m.k, 'promo-leak-watch:') THEN 'promo_job:untracked_leak'
            WHEN starts_with(m.k, 'weekly-payout:close-check-ran:') THEN 'weekly-close:not_running'
            WHEN starts_with(m.k, 'weekly-payout:close-check:') THEN 'weekly-close:' || substring(m.k FROM ':([a-z_]+)$') END) END AS ids
      FROM member m
  )
  SELECT COALESCE(bool_and(COALESCE((SELECT bool_and(r.verdict IS NOT DISTINCT FROM 'agents')
                                       FROM smarter_private.ca_money_second_readings r WHERE r.incident_id = ANY (f.ids)), false)), false)
    FROM finding f;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_finding_is_held(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.reliability_owner_hears(p_incident_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
  SELECT coalesce((
    SELECT i.severity = 'critical'
       AND i.source IS DISTINCT FROM 'reliability-drill'
       AND concat_ws(' ', i.source, i.alertname, i.group_key, i.title, i.latest_evidence::text) !~* 'drill'
       AND coalesce(i.status, '') NOT IN ('recovered', 'closed', 'verifying')
       AND NOT smarter_private.ca_money_finding_is_held(i.id)
      FROM smarter_private.reliability_incidents i
     WHERE i.id = p_incident_id), false)
$function$;
REVOKE ALL ON FUNCTION smarter_private.reliability_owner_hears(uuid) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION smarter_private.reliability_owner_hears(uuid) IS
  'What the one daily Messenger message lists (owner order 2026-12-25, migration 20270101193000): a critical, non-drill alert of any class that is still a problem, and not one whose finding the money door kept for the agents.';

CREATE OR REPLACE FUNCTION smarter_private.reliability_owner_money_summary(p_now timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  c_send_from CONSTANT time := time '08:00';
  c_listed CONSTANT integer := 6;
  v_local timestamp := coalesce(p_now, clock_timestamp()) AT TIME ZONE 'America/Chicago';
  v_day date := v_local::date;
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
    FROM (SELECT DISTINCT ON (x0.problem_key) x0.incident_id, x0.opened_at
            FROM (SELECT ni.incident_id,
                         i.opened_at,
                         CASE
                           WHEN nullif(btrim(i.latest_evidence->>'financial_alert_id'), '') IS NOT NULL
                             THEN 'fa:' || lower(btrim(i.latest_evidence->>'financial_alert_id'))
                           WHEN nullif(btrim(i.latest_evidence->>'drift_incident_id'), '') IS NOT NULL
                             THEN 'di:' || lower(btrim(i.latest_evidence->>'drift_incident_id'))
                           WHEN nullif(to_jsonb(i)->>'related_incident_id', '') IS NOT NULL
                             THEN 'inc:' || lower(to_jsonb(i)->>'related_incident_id')
                           ELSE 'inc:' || ni.incident_id::text
                         END
                         -- A single drift mirror can represent two delayed tables.
                         || CASE WHEN i.group_key = 'money_integrity|fn_ca_post_commit_lag_watch'
                            THEN ':table:' || coalesce(nullif(i.scope->>'table_id', ''),
                                     nullif(i.latest_evidence#>>'{labels,table_id}', ''), i.id::text)
                            ELSE '' END AS problem_key,
                         (coalesce(to_jsonb(i)->>'source', '') IN ('owner-operational-notifications', 'owner-operational-push')) AS is_notif_mirror,
                         (nullif(to_jsonb(i)->>'related_incident_id', '') IS NOT NULL) AS is_wrapper
                    FROM smarter_private.reliability_notification_incidents ni
                    JOIN smarter_private.reliability_incidents i ON i.id = ni.incident_id
                   WHERE ni.notification_id = ANY (v_ids)
                     AND smarter_private.reliability_owner_hears(ni.incident_id)) x0
           ORDER BY x0.problem_key, x0.is_notif_mirror ASC, x0.is_wrapper ASC, x0.opened_at ASC, x0.incident_id ASC) x;
  IF v_incidents IS NULL THEN
    UPDATE smarter_private.reliability_notifications
       SET state = 'suppressed_observe',
           last_error = 'owner_hears: no longer a critical issue the owner hears about (20270101193000)'
     WHERE id = ANY (v_ids);
    RETURN jsonb_build_object('sent', 0, 'reason', 'nothing still critical', 'suppressed', cardinality(v_ids), 'summary_date', v_day);
  END IF;
  v_count := cardinality(v_incidents);
  SELECT string_agg('- ' || smarter_private.ca_owner_money_incident_line(k.id), E'\n' ORDER BY k.ord)
    INTO v_lines
    FROM unnest(v_incidents) WITH ORDINALITY AS k(id, ord)
   WHERE k.ord <= c_listed;
  v_body := left(
    'CRITICAL ISSUES DAILY SUMMARY, ' || to_char(v_day, 'FMMon FMDD, YYYY') || ' (Chicago)' || E'\n'
    || 'As of ' || to_char(v_local, 'FMHH12:MI AM') || ' Chicago time. ' || v_count::text || CASE WHEN v_count = 1 THEN ' new critical issue' ELSE ' new critical issues' END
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
    IF to_regclass('public.messenger_send_requests') IS NOT NULL THEN
      SELECT r.message_id INTO v_msg
        FROM public.messenger_send_requests r
       WHERE r.sender_id = s.system_sender_id
         AND r.request_id = md5('reliability-money-summary:' || v_day::text)::uuid
         AND r.message_id IS NOT NULL;
    END IF;
    IF v_msg IS NULL THEN
      v_answer := public.fn_send_message_once(
        v_conv, s.system_sender_id, md5('reliability-money-summary:' || v_day::text)::uuid, v_body, 'text',
        jsonb_build_object('kind', 'reliability_money_summary', 'summary_date', v_day,
                           'incident_ids', to_jsonb(v_incidents), 'handoff_version', 1));
      v_msg := (v_answer->>'message_id')::uuid;
    END IF;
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
            'Critical Issues Daily Summary',
            left(v_count::text || CASE WHEN v_count = 1 THEN ' critical issue' ELSE ' critical issues' END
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

REVOKE ALL ON FUNCTION smarter_private.reliability_owner_money_summary(timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.ca_money_finding_is_held
-- @probe-for: smarter_private.reliability_owner_hears
-- @probe-for: smarter_private.reliability_owner_money_summary
DO $probe$
DECLARE
  v_held boolean;
  v_hears boolean;
  v_early jsonb;
BEGIN
  v_held := smarter_private.ca_money_finding_is_held(gen_random_uuid());
  v_hears := smarter_private.reliability_owner_hears(gen_random_uuid());
  -- 3 AM: before its time it reads the clock and nothing else.
  v_early := smarter_private.reliability_owner_money_summary('2026-01-05 09:00:00+00');
  IF v_held OR v_hears OR v_early ->> 'reason' IS DISTINCT FROM 'before 08:00 America/Chicago' THEN
    RAISE EXCEPTION 'an alert that does not exist was heard, or the summary ran before 8 AM: %', v_early;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.reliability_owner_hears(uuid)', '42bf178a1849a8f41e70b6c99568a831'),
    ('smarter_private.reliability_owner_money_summary(timestamp with time zone)', 'e06838ed38980e9503a447e9fe1e2f12')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'A_CRITICAL_ISSUE_STILL_OPEN_20270101: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
