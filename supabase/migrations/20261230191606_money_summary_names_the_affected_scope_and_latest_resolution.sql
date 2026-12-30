-- One Chicago snapshot. A source can resolve before the controller's bounded
-- recovery batch reaches its row. Verification is distinct from an open alert.
-- Use the current episode's member keys for scoped delays and promo recounts.
-- @replaces-md5: smarter_private.reliability_owner_money_summary(timestamp with time zone)=bdc6d917ecc2df76737c10cefcbc958f
-- @replaces-md5: smarter_private.ca_owner_money_incident_line(uuid)=ae4bd987529a0f76c770a836f0fb1c92
-- @live-proof: position('As of ' in pg_get_functiondef('smarter_private.reliability_owner_money_summary(timestamp with time zone)'::regprocedure)) > 0 AND position('Verification pending' in pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated','smarter_private.ca_owner_money_incident_line(uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.reliability_owner_money_summary(timestamp with time zone)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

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
    || 'As of ' || to_char(v_local, 'FMHH12:MI AM') || ' Chicago time. ' || v_count::text || CASE WHEN v_count = 1 THEN ' new critical money-integrity incident' ELSE ' new critical money-integrity incidents' END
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
REVOKE ALL ON FUNCTION smarter_private.reliability_owner_money_summary(timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

-- 7. smarter_private.ca_owner_money_incident_line: enrich from financial_alerts,
--    ca_drift_incidents, operational_alert_events, hand_history, tables,
--    tournaments, clubs, profiles, and unions, and translate all raw detector
--    and drift codes into plain English with exact entity attribution.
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
  v_effective_name text;
  v_message text;
  v_inbox_summary text;
  v_facts jsonb := '{}'::jsonb;
  v_inbox_payload jsonb;
  v_alert_id uuid;
  v_drift_id uuid;
  v_inbox_id bigint;
  v_hint_table_id uuid;
  v_drift_source text;
  v_drift_class text;
  v_drift_entity_type text;
  v_drift_entity_id uuid;
  v_drift_amt numeric;
  v_exp_amt numeric;
  v_act_amt numeric;
  v_drift_cause text;
  v_drift_meta jsonb := '{}'::jsonb;
  v_table_id uuid;
  v_event_id uuid;
  v_user_id uuid;
  v_club_id uuid;
  v_union_id uuid;
  v_hand_id uuid;
  v_hand_number text;
  v_table text;
  v_event text;
  v_player text;
  v_club text;
  v_amt_txt text;
  v_detail_parens text;
  v_what text;
  v_where text;
  v_tail text;
  v_peak numeric;
  v_wait numeric;
  v_players integer;
  v_names text;
  v_total numeric;
BEGIN
  SELECT * INTO i FROM smarter_private.reliability_incidents x WHERE x.id = p_incident_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_name := regexp_replace(coalesce(i.alertname, ''), '^((drift_incident|financial_alerts|financial_incident):)+', '');
  v_tail := format(' First seen %s. %s', to_char(i.opened_at AT TIME ZONE 'America/Chicago', 'FMMon FMDD FMHH12:MI AM'),
    CASE
      WHEN i.status IN ('recovered', 'closed') THEN 'It has cleared.'
      WHEN i.status = 'verifying' THEN
        CASE WHEN i.last_resolved_at >= i.last_firing_received_at
               AND EXISTS (SELECT 1 FROM smarter_private.reliability_alert_members m
                           WHERE m.fingerprint = i.fingerprint AND m.last_firing_at >= i.opened_at)
               AND NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_members m
                               WHERE m.fingerprint = i.fingerprint AND m.last_firing_at >= i.opened_at
                                 AND m.status IS DISTINCT FROM 'resolved')
             THEN 'Source cleared. Verification pending.'
             ELSE 'Verification pending.' END
      WHEN EXISTS (SELECT 1 FROM smarter_private.reliability_incident_claims c
                    WHERE c.incident_id = i.id AND c.expires_at > statement_timestamp()) THEN 'An agent is working on it.'
      WHEN i.status = 'stale_unverified' THEN 'It stopped firing but nobody has confirmed the fix.'
      ELSE 'Still open, and no agent has claimed it.' END);
  BEGIN
    -- These two controllers combine multiple source records. The last inbox
    -- row or an alert near opened_at cannot stand in for the whole group.
    IF v_name = 'fn_ca_post_commit_lag_watch' THEN
      v_table_id := CASE
        WHEN coalesce(i.scope->>'table_id', i.latest_evidence#>>'{labels,table_id}') ~* ('^' || c_uuid || '$')
        THEN coalesce(i.scope->>'table_id', i.latest_evidence#>>'{labels,table_id}')::uuid END;
      -- Legacy single-event alerts may predate member measurements. Preserve
      -- an exact, short explanation, never borrow one from a nearby table.
      IF i.latest_evidence->>'financial_alert_id' ~* ('^' || c_uuid || '$') THEN
        SELECT f.message, (f.context->>'table_id')::uuid INTO v_message, v_hint_table_id
          FROM public.financial_alerts f
         WHERE f.id = (i.latest_evidence->>'financial_alert_id')::uuid
           AND f.source = v_name AND f.context->>'table_id' ~* ('^' || c_uuid || '$')
           AND (v_table_id IS NULL OR f.context->>'table_id' = v_table_id::text);
        v_table_id := coalesce(v_table_id, v_hint_table_id);
      END IF;
      SELECT t.name, c.name INTO v_table, v_club
        FROM public.tables t LEFT JOIN public.clubs c ON c.id = t.club_id
       WHERE t.id = v_table_id;
      SELECT max(CASE WHEN f.context->>'p95_s' ~ '^[0-9]+([.][0-9]+)?$' THEN (f.context->>'p95_s')::numeric END),
             max(CASE WHEN f.context->>'oldest_pending_s' ~ '^[0-9]+([.][0-9]+)?$' THEN (f.context->>'oldest_pending_s')::numeric END)
        INTO v_peak, v_wait
        FROM smarter_private.reliability_alert_members m
        JOIN public.financial_alerts f ON f.id = CASE
          WHEN m.member_key ~* ('^financial-alert:' || c_uuid || '$') THEN substr(m.member_key, 17)::uuid END
       WHERE m.fingerprint = i.fingerprint AND m.last_firing_at >= i.opened_at
         AND f.source = v_name AND f.context->>'table_id' = v_table_id::text;
      v_what := 'Work after saving hands was delayed'
        || CASE WHEN v_peak > 0 AND v_peak >= coalesce(v_wait, 0)
                THEN format(' (peak p95 %s s)', round(v_peak, 2))
                WHEN v_wait > 0 THEN format(' (oldest pending hand %s s)', round(v_wait, 2))
                ELSE '' END;
      IF v_peak IS NULL AND v_wait IS NULL AND length(btrim(v_message)) BETWEEN 1 AND 85 THEN
        v_what := v_message;
      END IF;
      v_where := concat_ws(', ', 'table ' || v_table, v_club);
    ELSIF v_name = 'promo_job:unlock_recount' THEN
      -- Each exact drift member contributes once even if there are repeated
      -- financial-alert and notification observations. Never name a nearby
      -- player's record when the group cannot be reconstructed.
      WITH players AS (
        SELECT d.entity_id, sum(abs(d.discrepancy_amount)) AS chips,
               bool_and(d.discrepancy_amount IS NOT NULL) AS known
          FROM smarter_private.reliability_alert_members m
          JOIN public.ca_drift_incidents d ON d.id = CASE
            WHEN m.member_key ~* ('^drift-incidents:promo_job:unlock_recount:' || c_uuid || '$')
            THEN split_part(m.member_key, ':', 4)::uuid END
         WHERE m.fingerprint = i.fingerprint AND m.last_firing_at >= i.opened_at
           AND d.source = v_name AND d.entity_type = 'player' AND d.entity_id IS NOT NULL
         GROUP BY d.entity_id
      ), named AS (
        SELECT a.*, coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(p.username), '')) AS player
          FROM players a LEFT JOIN public.profiles p ON p.id = a.entity_id
      )
      SELECT count(*), CASE WHEN bool_and(known) THEN sum(chips) END,
             CASE WHEN count(player) = count(*) AND count(*) <= 6
                  THEN string_agg(player, ', ' ORDER BY player, entity_id) END
        INTO v_players, v_total, v_names FROM named;
      v_what := 'Promo unlock fee recount flagged a discrepancy'
        || CASE WHEN v_players = 1 THEN ' for 1 player'
                WHEN v_players > 1 THEN format(' for %s players', v_players) ELSE '' END
        || CASE WHEN v_total IS NOT NULL THEN format(' (%s chips total)', round(v_total, 2)) ELSE '' END;
      v_where := CASE WHEN length(v_names) <= 110 THEN v_names ELSE '' END;
    ELSE
      v_alert_id := CASE
        WHEN lower(coalesce(i.latest_evidence->>'financial_alert_id', '')) ~ ('^' || c_uuid || '$')
        THEN lower(i.latest_evidence->>'financial_alert_id')::uuid
      END;
      v_drift_id := CASE
        WHEN lower(coalesce(i.latest_evidence->>'drift_incident_id', '')) ~ ('^' || c_uuid || '$')
        THEN lower(i.latest_evidence->>'drift_incident_id')::uuid
      END;
      v_inbox_id := CASE
        WHEN coalesce(i.latest_evidence->>'inbox_event_id', '') ~ '^-?[0-9]+$'
        THEN (i.latest_evidence->>'inbox_event_id')::bigint
      END;
      v_hint_table_id := CASE
        WHEN lower(coalesce(i.latest_evidence->'labels'->>'table_id', '')) ~ ('^' || c_uuid || '$')
        THEN lower(i.latest_evidence->'labels'->>'table_id')::uuid
      END;

      -- 1. Authoritative financial_alerts lookup: exact financial_alert_id first,
      --    then source + table_id + severity + nearest timestamp.
      IF to_regclass('public.financial_alerts') IS NOT NULL THEN
        BEGIN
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
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
      END IF;

      -- 2. Operational inbox payload enrichment (weekly-payout, worldhub.*,
      --    owner-operational-notifications, and drift/financial mirror payloads).
      IF v_inbox_id IS NOT NULL AND to_regclass('public.operational_alert_events') IS NOT NULL THEN
        BEGIN
          SELECT o.payload INTO v_inbox_payload
            FROM public.operational_alert_events o
           WHERE o.id = v_inbox_id;
          IF jsonb_typeof(v_inbox_payload) = 'object' THEN
            v_inbox_summary := coalesce(
              nullif(btrim(v_inbox_payload->>'summary'), ''),
              nullif(btrim(v_inbox_payload#>>ARRAY['alert', 'annotations', 'summary']), ''),
              nullif(btrim(v_inbox_payload->>'message'), ''),
              nullif(btrim(v_inbox_payload#>>ARRAY['original_event', 'message']), '')
            );
            IF v_drift_id IS NULL THEN
              v_drift_id := CASE
                WHEN lower(coalesce(v_inbox_payload#>>ARRAY['original_incident', 'id'], '')) ~ ('^' || c_uuid || '$')
                  THEN lower(v_inbox_payload#>>ARRAY['original_incident', 'id'])::uuid
                WHEN lower(coalesce(v_inbox_payload#>>ARRAY['original_event', 'context', 'incident_id'], '')) ~ ('^' || c_uuid || '$')
                  THEN lower(v_inbox_payload#>>ARRAY['original_event', 'context', 'incident_id'])::uuid
                WHEN lower(coalesce(v_inbox_payload#>>ARRAY['original_notification', 'data', 'incident_id'], '')) ~ ('^' || c_uuid || '$')
                  THEN lower(v_inbox_payload#>>ARRAY['original_notification', 'data', 'incident_id'])::uuid
                WHEN lower(coalesce(substring(coalesce(v_inbox_payload#>>ARRAY['original_push', 'url'], '') FROM 'financial-incidents\?id=([0-9a-fA-F-]{36})'), '')) ~ ('^' || c_uuid || '$')
                  THEN lower(substring(coalesce(v_inbox_payload#>>ARRAY['original_push', 'url'], '') FROM 'financial-incidents\?id=([0-9a-fA-F-]{36})'))::uuid
              END;
            END IF;
            v_facts := CASE WHEN jsonb_typeof(v_inbox_payload#>ARRAY['detail', 'hands', '0']) = 'object'
                            THEN v_inbox_payload#>ARRAY['detail', 'hands', '0'] ELSE '{}'::jsonb END
                    || CASE WHEN jsonb_typeof(v_inbox_payload->'detail') = 'object'
                            THEN v_inbox_payload->'detail' ELSE '{}'::jsonb END
                    || CASE WHEN jsonb_typeof(v_inbox_payload#>ARRAY['original_notification', 'data']) = 'object'
                            THEN v_inbox_payload#>ARRAY['original_notification', 'data'] ELSE '{}'::jsonb END
                    || CASE WHEN jsonb_typeof(v_inbox_payload#>ARRAY['original_incident', 'metadata']) = 'object'
                            THEN v_inbox_payload#>ARRAY['original_incident', 'metadata'] ELSE '{}'::jsonb END
                    || CASE WHEN jsonb_typeof(v_inbox_payload#>ARRAY['original_event', 'context']) = 'object'
                            THEN v_inbox_payload#>ARRAY['original_event', 'context'] ELSE '{}'::jsonb END
                    || v_inbox_payload
                    || coalesce(v_facts, '{}'::jsonb);
          END IF;
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
      END IF;

      IF v_drift_id IS NULL AND lower(coalesce(v_facts->>'incident_id', '')) ~ ('^' || c_uuid || '$') THEN
        v_drift_id := lower(v_facts->>'incident_id')::uuid;
      END IF;

      -- 3. Authoritative ca_drift_incidents lookup (for drift-incidents-*,
      --    drift_incident:* financial_alerts mirrors, and financial_incident:*
      --    notification mirrors).
      IF to_regclass('public.ca_drift_incidents') IS NOT NULL THEN
        BEGIN
          IF v_drift_id IS NOT NULL THEN
            SELECT d.source, d.classification, d.entity_type, d.entity_id,
                   d.discrepancy_amount, d.expected_amount, d.actual_amount,
                   d.suspected_cause, coalesce(d.metadata, '{}'::jsonb),
                   d.table_id, d.tournament_id, d.club_id, d.union_id, d.hand_id
              INTO v_drift_source, v_drift_class, v_drift_entity_type, v_drift_entity_id,
                   v_drift_amt, v_exp_amt, v_act_amt,
                   v_drift_cause, v_drift_meta,
                   v_table_id, v_event_id, v_club_id, v_union_id, v_hand_id
              FROM public.ca_drift_incidents d
             WHERE d.id = v_drift_id;
          END IF;
          IF v_drift_source IS NULL THEN
            SELECT d.source, d.classification, d.entity_type, d.entity_id,
                   d.discrepancy_amount, d.expected_amount, d.actual_amount,
                   d.suspected_cause, coalesce(d.metadata, '{}'::jsonb),
                   d.table_id, d.tournament_id, d.club_id, d.union_id, d.hand_id
              INTO v_drift_source, v_drift_class, v_drift_entity_type, v_drift_entity_id,
                   v_drift_amt, v_exp_amt, v_act_amt,
                   v_drift_cause, v_drift_meta,
                   v_table_id, v_event_id, v_club_id, v_union_id, v_hand_id
              FROM public.ca_drift_incidents d
             WHERE d.source = v_name
               AND d.created_at BETWEEN i.opened_at - interval '6 hours' AND i.opened_at + interval '1 hour'
             ORDER BY
               (v_hint_table_id IS NOT NULL AND (d.table_id = v_hint_table_id OR d.entity_id = v_hint_table_id)) DESC,
               (d.severity IS NOT DISTINCT FROM i.severity) DESC,
               abs(extract(epoch FROM d.created_at - i.opened_at)) ASC
             LIMIT 1;
          END IF;
          -- If the drift row itself wrapped a financial_alerts row we had not yet
          -- read, fetch its exact message/context too.
          IF v_message IS NULL
             AND lower(coalesce(v_drift_meta->>'alert_id', '')) ~ ('^' || c_uuid || '$')
             AND to_regclass('public.financial_alerts') IS NOT NULL THEN
            SELECT f.message, coalesce(f.context, '{}'::jsonb) || coalesce(v_facts, '{}'::jsonb)
              INTO v_message, v_facts
              FROM public.financial_alerts f
             WHERE f.id = lower(v_drift_meta->>'alert_id')::uuid;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
      END IF;

      v_facts := coalesce(v_drift_meta, '{}'::jsonb)
              || coalesce(i.latest_evidence->'labels', '{}'::jsonb)
              || coalesce(v_facts, '{}'::jsonb);

      v_table_id := coalesce(
        v_table_id,
        CASE WHEN lower(coalesce(v_facts->>'table_id', '')) ~ ('^' || c_uuid || '$') THEN lower(v_facts->>'table_id')::uuid END,
        CASE WHEN v_drift_entity_type = 'rake_law' THEN v_drift_entity_id END
      );
      v_event_id := coalesce(
        v_event_id,
        CASE WHEN lower(coalesce(v_facts->>'tournament_id', '')) ~ ('^' || c_uuid || '$') THEN lower(v_facts->>'tournament_id')::uuid END
      );
      v_club_id := coalesce(
        v_club_id,
        CASE WHEN lower(coalesce(v_facts->>'club_id', '')) ~ ('^' || c_uuid || '$') THEN lower(v_facts->>'club_id')::uuid END,
        CASE WHEN v_drift_entity_type IN ('club_treasury', 'chip_circulation') THEN v_drift_entity_id END,
        CASE WHEN v_drift_entity_type = 'insurance_bank' AND coalesce(v_drift_meta->>'bank_type', '') <> 'union' THEN v_drift_entity_id END
      );
      v_union_id := coalesce(
        v_union_id,
        CASE WHEN lower(coalesce(v_facts->>'union_id', '')) ~ ('^' || c_uuid || '$') THEN lower(v_facts->>'union_id')::uuid END,
        CASE WHEN lower(coalesce(v_facts->>'scope', '')) ~ ('^' || c_uuid || '$') THEN lower(v_facts->>'scope')::uuid END,
        CASE WHEN lower(coalesce(v_facts#>>ARRAY['scopes', '0', 'scope', 'id'], '')) ~ ('^' || c_uuid || '$') THEN lower(v_facts#>>ARRAY['scopes', '0', 'scope', 'id'])::uuid END,
        CASE WHEN v_drift_entity_type = 'insurance_bank' AND coalesce(v_drift_meta->>'bank_type', '') = 'union' THEN v_drift_entity_id END
      );
      v_hand_id := coalesce(
        v_hand_id,
        CASE WHEN lower(coalesce(v_facts->>'hand_id', v_facts->>'hand_history_id', '')) ~ ('^' || c_uuid || '$')
             THEN lower(coalesce(v_facts->>'hand_id', v_facts->>'hand_history_id'))::uuid END
      );
      v_user_id := coalesce(
        CASE WHEN lower(coalesce(v_facts->>'user_id', v_facts->>'player_id', '')) ~ ('^' || c_uuid || '$')
             THEN lower(coalesce(v_facts->>'user_id', v_facts->>'player_id'))::uuid END,
        CASE WHEN v_drift_entity_type IN ('seat_stack_exit', 'negative_balance', 'cashout_escrow_stuck', 'over_claimed_send', 'insurance_offer_unresolved', 'promo_wallet')
             THEN v_drift_entity_id END
      );

      v_hand_number := CASE WHEN coalesce(v_facts->>'hand_number', '') ~ '^[0-9]+$' THEN v_facts->>'hand_number' END;
      IF (v_hand_number IS NULL OR v_table_id IS NULL)
         AND v_hand_id IS NOT NULL
         AND to_regclass('public.hand_history') IS NOT NULL THEN
        BEGIN
          SELECT coalesce(v_hand_number, hh.hand_number::text), coalesce(v_table_id, hh.table_id)
            INTO v_hand_number, v_table_id
            FROM public.hand_history hh
           WHERE hh.id = v_hand_id;
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
      END IF;

      SELECT t.name, coalesce(v_club_id, t.club_id), coalesce(v_event_id, t.tournament_id) INTO v_table, v_club_id, v_event_id
        FROM (SELECT v_table_id AS id) k LEFT JOIN public.tables t ON t.id = k.id;
      SELECT e.name, coalesce(e.club_id, v_club_id) INTO v_event, v_club_id
        FROM (SELECT v_event_id AS id) k LEFT JOIN public.tournaments e ON e.id = k.id;
      SELECT c.name INTO v_club FROM public.clubs c WHERE c.id = coalesce(v_club_id, v_union_id);
      SELECT coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(p.username), '')) INTO v_player
        FROM public.profiles p WHERE p.id = v_user_id;
      IF v_club IS NULL AND v_union_id IS NOT NULL AND to_regclass('public.unions') IS NOT NULL THEN
        BEGIN
          SELECT u.name INTO v_club FROM public.unions u WHERE u.id = v_union_id;
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
      END IF;

      v_effective_name := regexp_replace(coalesce(nullif(v_drift_source, ''), v_name), '^((drift_incident|financial_alerts|financial_incident):)+', '');
      IF v_drift_amt IS NULL AND coalesce(v_facts->>'discrepancy', '') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN
        v_drift_amt := (v_facts->>'discrepancy')::numeric;
      END IF;
      v_amt_txt := CASE WHEN v_drift_amt IS NOT NULL THEN to_char(abs(v_drift_amt), 'FM999999990.00') END;
      v_detail_parens := CASE
        WHEN v_act_amt IS NOT NULL AND v_exp_amt IS NOT NULL
          THEN format(' (recorded %s, spec %s)', to_char(v_act_amt, 'FM999999990.00'), to_char(v_exp_amt, 'FM999999990.00'))
        ELSE ''
      END;

      v_what := CASE v_effective_name
        WHEN 'ServerTableEngine.authoritative_hand_semantic_refusal' THEN 'A hand could not be saved, so none of its chips moved'
        WHEN 'ServerTableEngine.authoritative_hand_unreachable' THEN 'A hand could not be confirmed as saved after repeated tries'
        WHEN 'postHandTasks.hand_history_failed' THEN 'A finished hand could not write its hand history'
        WHEN 'union_accounting_scheduler' THEN 'A weekly accounting run did not finish in time'
        WHEN 'StripeVipPaymentUnconfirmed' THEN 'A VIP card payment could not be confirmed'
        WHEN 'StripePaidCheckoutUnconfirmed' THEN 'A card checkout payment could not be confirmed'
        WHEN 'RevenueCatIapSettlementUnconfirmed' THEN 'An in-app purchase payment could not be confirmed'
        WHEN 'WeeklyPayoutNotReadyHalfHourBefore' THEN 'Weekly rakeback payouts were not certified 30 minutes before close'
        WHEN 'ledger_reconcile_log:bbj_over_spec' THEN
          CASE WHEN v_amt_txt IS NOT NULL THEN 'Rake audit flagged a ' || v_amt_txt || '-chip BBJ drop above spec' || v_detail_parens
               ELSE 'Rake audit flagged a BBJ drop above spec' END
        WHEN 'ledger_reconcile_log:bbj_under_spec' THEN
          CASE WHEN v_amt_txt IS NOT NULL THEN 'Rake audit flagged a ' || v_amt_txt || '-chip BBJ drop below spec' || v_detail_parens
               ELSE 'Rake audit flagged a BBJ drop below spec' END
        WHEN 'ledger_reconcile_log:bbj_club_switch_ignored' THEN 'Rake audit flagged a BBJ drop taken while the club BBJ switch was off'
        WHEN 'ledger_reconcile_log:over_spec' THEN
          CASE WHEN v_amt_txt IS NOT NULL THEN 'Rake audit flagged ' || v_amt_txt || ' chips of rake above spec' || v_detail_parens
               ELSE 'Rake audit flagged hand rake above spec' END
        WHEN 'ledger_reconcile_log:over_cap' THEN
          CASE WHEN v_amt_txt IS NOT NULL THEN 'Rake audit flagged ' || v_amt_txt || ' chips of rake above the cap' || v_detail_parens
               ELSE 'Rake audit flagged hand rake above the cap' END
        WHEN 'ledger_reconcile_log:over_percent' THEN
          CASE WHEN v_amt_txt IS NOT NULL THEN 'Rake audit flagged ' || v_amt_txt || ' chips of rake above the table rate' || v_detail_parens
               ELSE 'Rake audit flagged hand rake above the table rate' END
        WHEN 'ledger_reconcile_log:under_spec' THEN
          CASE WHEN v_amt_txt IS NOT NULL THEN 'Rake audit flagged ' || v_amt_txt || ' chips of rake below spec' || v_detail_parens
               ELSE 'Rake audit flagged hand rake below spec' END
        WHEN 'ledger_reconcile_log:no_flop_no_drop' THEN 'Rake audit flagged rake taken on a hand that saw no flop'
        WHEN 'ledger_reconcile_log:diamond_rake_unsettled' THEN 'Rake audit flagged unsettled diamond hand rake'
        WHEN ('ledger_reconcile_log:board_not_' || 'recorded') THEN 'Rake audit could not verify rake because the board cards were not recorded'
        WHEN 'ledger_reconcile_log:players_not_recorded' THEN 'Rake audit could not verify rake because the player list was incomplete'
        WHEN 'ledger_reconcile_log:impossible_showdown' THEN 'Rake audit flagged an inconsistent showdown record on a raked hand'
        WHEN 'ledger_reconcile_log:club_treasury' THEN
          CASE WHEN v_amt_txt IS NOT NULL THEN 'Club treasury balance differed from the chip ledger by ' || v_amt_txt || ' chips'
               ELSE 'Club treasury balance differed from the chip ledger' END
        WHEN 'ledger_reconcile_log:chip_circulation' THEN
          CASE WHEN v_amt_txt IS NOT NULL THEN 'Club chip circulation differed from the chip ledger by ' || v_amt_txt || ' chips'
               ELSE 'Club chip circulation differed from the chip ledger' END
        WHEN 'ledger_reconcile_log:seat_stack_exit' THEN
          CASE WHEN v_amt_txt IS NOT NULL THEN 'A table seat exit differed from its wallet settlement by ' || v_amt_txt || ' chips'
               ELSE 'A table seat exit differed from its wallet settlement' END
        WHEN 'ledger_reconcile_log:negative_balance' THEN 'A wallet or treasury balance dropped below zero'
        WHEN 'ledger_reconcile_log:promo_principal_custody' THEN
          CASE WHEN v_amt_txt IS NOT NULL THEN 'Promo chip custody differed from the ledger by ' || v_amt_txt || ' chips'
               ELSE 'Promo chip custody differed from the ledger' END
        WHEN 'ledger_reconcile_log:insurance_bank' THEN 'Insurance bank balance differed from the chip ledger'
        WHEN 'ledger_reconcile_log:insurance_offer_unresolved' THEN 'An accepted insurance offer remained unresolved past settlement'
        WHEN 'ledger_reconcile_log:cashout_escrow_stuck' THEN 'A player cashout remained stuck in escrow past its settlement window'
        WHEN 'ledger_reconcile_log:over_claimed_send' THEN 'A chip transfer was claimed more than once against the ledger'
        WHEN 'ledger_reconcile_log:frozen_wallets_pool' THEN 'A frozen wallet balance changed without an authorized release'
        WHEN 'ledger_reconcile_log:bomb_award_ledger_gap' THEN 'A bomb pot award had no matching chip ledger entry'
        WHEN 'fn_ca_ledger_replay' THEN
          'Ledger replay found ' || coalesce(v_amt_txt || ' chips of ', 'an ') || 'unexplained balance movement on '
          || replace(coalesce(nullif(v_facts->>'column', ''), nullif(v_drift_entity_type, ''), 'an account'), '_', ' ')
        WHEN 'ledger_invariant.refused' THEN
          'The chip ledger guard refused an unbalanced '
          || replace(coalesce(nullif(v_facts->>'store', ''), nullif(v_facts->>'account_key', ''), 'balance'), '_', ' ')
          || ' write (no chips persisted)'
        ELSE NULL END;

      IF v_what IS NULL AND v_effective_name LIKE 'ledger_reconcile_log:%' THEN
        v_what := 'Ledger reconciliation flagged '
          || CASE WHEN v_amt_txt IS NOT NULL THEN 'a ' || v_amt_txt || '-chip ' ELSE 'a ' END
          || replace(substr(v_effective_name, 22), '_', ' ') || ' mismatch';
      ELSIF v_what IS NULL AND v_effective_name LIKE 'ledger_invariant.%' THEN
        v_what := 'The chip ledger guard flagged ' || replace(substr(v_effective_name, 18), '_', ' ');
      END IF;

      -- Ignore auto-generated drift mirror boilerplate ('reporting_mismatch drift 0.06 chips')
      -- so human summaries or classification translations win instead of raw enum codes.
      IF v_message ~ '^[a-z_]+ drift -?[0-9]+(\.[0-9]+)? chips$' THEN
        v_message := NULL;
      END IF;

      IF v_what IS NULL THEN
        v_what := coalesce(
          nullif(btrim(v_message), ''),
          nullif(btrim(i.latest_evidence->>'summary'), ''),
          nullif(btrim(v_inbox_summary), ''),
          regexp_replace(i.title, ' \(money integrity\)$', '')
        );
        -- Translate standalone notification headlines like '0.06 chip drift: reporting_mismatch'.
        IF v_what ~ '^-?[0-9]+(\.[0-9]+)? chip drift: [a-z_]+$' THEN
          v_amt_txt := coalesce(v_amt_txt, substring(v_what FROM '^-?([0-9]+(?:\.[0-9]+)?) chip drift:'));
          v_drift_class := coalesce(v_drift_class, substring(v_what FROM 'chip drift: ([a-z_]+)$'));
          v_what := CASE v_drift_class
            WHEN 'reporting_mismatch' THEN 'An audit flagged a ' || v_amt_txt || '-chip reporting mismatch against the spec'
            WHEN 'incorrect_rake' THEN 'Rake audit flagged a ' || v_amt_txt || '-chip rake discrepancy against the spec'
            WHEN 'ledger_imbalance' THEN 'Ledger audit flagged a ' || v_amt_txt || '-chip balance-to-journal discrepancy'
            WHEN 'treasury_error' THEN 'Club treasury balance differed from the chip ledger by ' || v_amt_txt || ' chips'
            WHEN 'settlement_error' THEN 'A settlement differed from the chip ledger by ' || v_amt_txt || ' chips'
            WHEN 'missing_payment' THEN 'A ' || v_amt_txt || '-chip payout or seat exit was missing from wallet settlement'
            WHEN 'duplicate_payment' THEN 'A ' || v_amt_txt || '-chip transfer was claimed more than once'
            WHEN 'unauthorized_adjustment' THEN 'An unauthorized ' || v_amt_txt || '-chip balance change was flagged'
            ELSE 'An audit flagged a ' || v_amt_txt || '-chip money discrepancy for review'
          END;
        END IF;
        v_what := replace(v_what, coalesce(v_table_id::text, '-'), coalesce(v_table, v_table_id::text, '-'));
        v_what := replace(v_what, coalesce(v_event_id::text, '-'), coalesce(v_event, v_event_id::text, '-'));
        v_what := replace(v_what, coalesce(v_user_id::text, '-'), coalesce(v_player, v_user_id::text, '-'));
        v_what := regexp_replace(regexp_replace(v_what, '\s*' || c_uuid, '', 'g'), '\s{2,}', ' ', 'g');
      END IF;

      -- Round unformatted 5+ decimal Prometheus rates (e.g. 8.205128205128204 -> 8.20).
      v_what := regexp_replace(v_what, '([0-9]+\.[0-9]{2})[0-9]{3,}', '\1', 'g');

      v_where := concat_ws(', ',
        CASE WHEN v_table IS NOT NULL AND strpos(v_what, v_table) = 0 THEN 'table ' || v_table END,
        CASE WHEN v_event IS NOT NULL AND strpos(v_what, v_event) = 0 THEN 'tournament ' || v_event END,
        CASE WHEN v_club IS NOT NULL AND strpos(v_what, v_club) = 0 THEN v_club END,
        CASE WHEN v_hand_number IS NOT NULL AND strpos(v_what, v_hand_number) = 0 THEN 'hand ' || v_hand_number END,
        CASE WHEN v_player IS NOT NULL AND strpos(v_what, v_player) = 0 THEN 'player ' || v_player END);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_what := CASE v_name WHEN 'fn_ca_post_commit_lag_watch' THEN 'Work after saving hands was delayed'
                          WHEN 'promo_job:unlock_recount' THEN 'Promo unlock fee recount flagged a discrepancy'
                          ELSE regexp_replace(i.title, ' \(money integrity\)$', '') END;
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
REVOKE ALL ON FUNCTION smarter_private.ca_owner_money_incident_line(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.reliability_owner_money_summary
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := smarter_private.reliability_owner_money_summary('2026-12-29 06:00:00+00'::timestamptz);
  IF coalesce(v_res->>'sent', '') <> '0' OR coalesce(v_res->>'reason', '') <> 'before 08:00 America/Chicago' THEN
    RAISE EXCEPTION 'reliability_owner_money_summary pre-08:00 guard failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.ca_owner_money_incident_line
DO $probe$
DECLARE
  r record;
  v_line text;
BEGIN
  FOR r IN
    SELECT id FROM smarter_private.reliability_incidents
     WHERE incident_class = 'money_integrity' AND severity = 'critical'
     ORDER BY opened_at DESC LIMIT 20
  LOOP
    v_line := smarter_private.ca_owner_money_incident_line(r.id);
    IF v_line IS NULL OR length(v_line) NOT BETWEEN 20 AND 320 THEN
      RAISE EXCEPTION 'money summary line out of bounds for %: %', r.id, v_line;
    END IF;
    IF v_line ~ '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' THEN
      RAISE EXCEPTION 'money summary line leaked a UUID for %: %', r.id, v_line;
    END IF;
    IF v_line ~ 'ledger_reconcile_log:' OR v_line ~ 'chip drift: [a-z_]+' THEN
      RAISE EXCEPTION 'money summary line leaked raw code identifier for %: %', r.id, v_line;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
