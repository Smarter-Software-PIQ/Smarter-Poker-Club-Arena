-- 20261226071545_the_money_summary_says_what_happened_and_where.sql
--
-- THE MONEY SUMMARY SAYS WHAT HAPPENED AND WHERE (owner order, Dan, 2026-12-25:
-- "YOU NEED TO TELL ME WHAT THE ISSUE IS, WHAT TABLE OR TOURNAMENT IS EFFECTED
-- IN THE MESSAGE").
--
-- WHAT HE GOT on December 25: "ServerTableEngine.authoritative_hand_semantic_refusal
-- (money integrity) (ServerTableEngine.authoritative_hand_semantic_refusal), first
-- seen Dec 24 7:36 PM, recovered / Agents hold every handoff and are working them."
--
-- WHY. The line printed the incident's title and alert name, and the title IS the
-- alert name. The sentence, table, hand and player were already recorded, on the
-- incident's labels and its financial_alerts row, and nothing read them. The last
-- line was a constant: it said agents were working whether or not one was.
--
-- Now each line says what happened, the table, tournament, hand and player, when,
-- and whether it has cleared, is claimed by an agent, or is claimed by nobody. If
-- the details cannot be read the line falls back to the alert's own words, so
-- naming can never cost him the summary. Six lines instead of twelve, because a
-- message holds 2000 characters. When it is sent, to whom, the once-a-day key and
-- the push are unchanged. No chips, seats or ledger rows are read for writing.
--
-- @replaces-md5: smarter_private.reliability_owner_money_summary(timestamp with time zone)=f82fda71dcc81d5a28e697a4059ab897
-- @live-proof: strpos(pg_get_functiondef('smarter_private.reliability_owner_money_summary(timestamp with time zone)'::regprocedure), 'ca_owner_money_incident_line') > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.reliability_owner_money_summary(timestamp with time zone)'::regprocedure)) IS DISTINCT FROM 'f82fda71dcc81d5a28e697a4059ab897' THEN
    RAISE EXCEPTION 'MONEY_SUMMARY_SAYS_WHAT_HAPPENED: reliability_owner_money_summary pre-image drift';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION smarter_private.ca_owner_money_incident_line(p_incident_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  c_uuid CONSTANT text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  c_line CONSTANT integer := 290;
  i smarter_private.reliability_incidents;
  v_name text;
  v_message text;
  v_facts jsonb := '{}'::jsonb;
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
    -- The record that raised it: its own sentence and the ids it is about.
    SELECT f.message, coalesce(f.context, '{}'::jsonb) INTO v_message, v_facts
      FROM public.financial_alerts f
     WHERE f.source = v_name
       AND f.created_at BETWEEN i.opened_at - interval '6 hours' AND i.opened_at + interval '1 hour'
     ORDER BY abs(extract(epoch FROM f.created_at - i.opened_at)) LIMIT 1;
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
REVOKE ALL ON FUNCTION smarter_private.ca_owner_money_incident_line(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.reliability_owner_money_summary(p_now timestamptz DEFAULT NULL)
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
-- Already closed in production; stated here so this file can never reopen it.
REVOKE ALL ON FUNCTION smarter_private.reliability_owner_money_summary(timestamp with time zone) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.ca_owner_money_incident_line
-- Every critical money incident on record reads as a sentence with no code id.
DO $probe$
DECLARE r record;
BEGIN
  FOR r IN SELECT i.id, smarter_private.ca_owner_money_incident_line(i.id) AS line
             FROM smarter_private.reliability_incidents i
            WHERE i.incident_class = 'money_integrity' AND i.severity = 'critical'
            ORDER BY i.opened_at DESC LIMIT 20 LOOP
    IF coalesce(length(r.line), 0) NOT BETWEEN 20 AND 320 OR r.line ~ '[0-9a-f]{8}-[0-9a-f]{4}-' THEN
      RAISE EXCEPTION 'incident % reaches the owner as: %', r.id, r.line;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.reliability_owner_money_summary
-- Before 08:00 Chicago it still sends nothing.
DO $probe$
BEGIN
  IF smarter_private.reliability_owner_money_summary('2026-01-01 07:00 America/Chicago'::timestamptz)->>'sent' IS DISTINCT FROM '0' THEN
    RAISE EXCEPTION 'the money summary no longer waits for 08:00 Chicago';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.reliability_owner_money_summary(timestamp with time zone)', 'f82fda71dcc81d5a28e697a4059ab897', 'b57b401c1e7577313cbdb099f781beb7')
  ) AS installed(signature, pre, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'MONEY_SUMMARY_SAYS_WHAT_HAPPENED: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
