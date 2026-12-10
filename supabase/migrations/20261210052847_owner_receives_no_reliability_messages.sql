-- 20261210052847_owner_receives_no_reliability_messages.sql
--
-- Version reserved against origin/main and every remote branch.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Dan (owner) received 17+ SmarterPokerOfficial DMs on 2026-12-09: ENGINE
-- HEALTH ENDPOINT UNREACHABLE / RECOVERED, engine DRILL crash notices, AI AGENT
-- NEEDED escalations, engine cutover cycle notes. Owner decision (2026-12-09,
-- 23:21 Chicago): he does not want to see any of them, ever.
--
-- Every one of those messages had exactly two doors into his Messenger:
--   1. smarter_private.reliability_enqueue_notification ->
--      smarter_private.reliability_deliver_notifications (DM + phone push)
--   2. public.fn_ca_note_cycle_did_not_seal (engine cutover cycle note DM)
--
-- Both doors are closed here in code, NOT through reliability_settings, so
-- flipping notify_mode back cannot reopen them. Incidents, observations,
-- handoffs, claims (fn_claim_reliability_incident) and cutover notes are all
-- still recorded exactly as before: agents keep working from the tables; only
-- the owner DMs and pushes stop. Reminders stop by construction, since
-- reliability_tick only reminds a group whose last message reached Messenger.
--
-- To reopen a door, a new migration must replace these functions; a setting
-- change is not enough. Law test: tests/unit/ownerReceivesNoReliabilityMessages.test.ts

BEGIN;

-- Door 1a: every notification is born suppressed (validation included).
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
  -- OWNER RECEIVES NO RELIABILITY MESSAGES (20261210052847): hard-coded.
  v_state constant text := 'suppressed_observe';
  v_note constant text := 'owner_dm_off: the owner receives no reliability messages (20261210052847)';
  v_request uuid;
BEGIN
  IF p_incident_id IS NULL THEN
    v_seq := 0;
    v_request := md5('reliability-controller:validation:' || v_id::text)::uuid;
  ELSE
    SELECT severity, group_key INTO STRICT v_severity, v_group FROM smarter_private.reliability_incidents WHERE id = p_incident_id FOR UPDATE;
    SELECT coalesce(max(n.seq), 0) + 1 INTO v_seq FROM smarter_private.reliability_notifications n WHERE n.incident_id = p_incident_id;
    v_request := md5('reliability-controller:' || p_incident_id::text || ':' || v_seq::text)::uuid;
  END IF;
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

-- Door 1b: the outbox never sends a DM or a push. Anything still pending is
-- suppressed, so no row written by an older function can slip through.
CREATE OR REPLACE FUNCTION smarter_private.reliability_deliver_notifications(p_limit integer DEFAULT 10, p_only_id bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  v_suppressed integer;
BEGIN
  IF COALESCE(auth.role(), '') NOT IN ('', 'service_role') THEN
    RAISE EXCEPTION 'smarter_private.reliability_deliver_notifications is service-only' USING ERRCODE = '42501';
  END IF;
  UPDATE smarter_private.reliability_notifications
     SET state = 'suppressed_observe',
         last_error = 'owner_dm_off: the owner receives no reliability messages (20261210052847)'
   WHERE state IN ('queued', 'rate_limited')
     AND (p_only_id IS NULL OR id = p_only_id);
  GET DIAGNOSTICS v_suppressed = ROW_COUNT;
  RETURN jsonb_build_object('sent', 0, 'rate_limited', 0, 'failed', 0, 'suppressed', v_suppressed, 'owner_dm_off', true);
END
$function$;

-- Door 2: engine cutover cycle notes are recorded, never messaged.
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
  -- OWNER RECEIVES NO RELIABILITY MESSAGES (20261210052847): recorded only.
  RETURN jsonb_build_object('sent', false, 'reason', 'owner_dm_off', 'recorded', true, 'cycle', p_cycle);
END
$function$;

-- Keep the reported mode honest (health/drill readouts show it).
UPDATE smarter_private.reliability_settings SET notify_mode = 'observe', updated_at = now() WHERE id;

COMMIT;
