-- 20270101051111_an_alert_never_holds_up_the_write_that_raised_it.sql
--
-- AN ALERT NEVER HOLDS UP THE WRITE THAT RAISED IT (owner order, Dan, 2026-12-31
-- 22:49 Chicago: finish everything and harden it; the live hazard reported with
-- 20261231203636).
--
-- WHAT WAS TRUE. An alert is an ordinary row, and money and game writes raise
-- alerts inside their own transactions. Three things then ran in that same
-- transaction and took locks that every alert shares:
--   1. The owner page route, a trigger on public.operational_alert_events,
--      locked the row of its kind in public.ca_owner_page_state and the owner's
--      one public.social_conversations row until the writer committed. Two
--      transactions that raised two kinds in opposite order deadlocked, and one
--      of the two writes failed. A writer behind a long one waited for it.
--   2. public.fn_ca_raise_drift_incident took the row and the advisory lock of
--      the incident its finding folds into, without a limit.
--   3. The reliability intake waited up to two seconds for its incident lock.
-- Each is a lock an alert has no right to make a hand or a payout wait for.
--
-- WHAT THIS CHANGES (one transaction; no chips, seats, rosters or tournaments):
--   smarter_private.ca_owner_page_outbox: the alert row's trigger now only adds
--     one row here, in the writer's transaction. It shares no lock with any
--     other alert. If the write is undone, so is the page.
--   The route itself, public.fn_ca_a_real_alert_reaches_the_owner, is not
--     changed by a letter. It is now the trigger of the outbox row, and runs
--     when smarter_private.ca_owner_pages_drain takes that row, one page per
--     transaction, every ten seconds, in the existing job
--     ca-bulk-read-gives-way-10s (no job is added). One sender at a time, so no two pages
--     can block each other. A page that fails on a lock is tried again.
--   An alert that arrives from outside (Alertmanager, and the Hetzner watch that
--     GitHub runs) is not part of a money or game write, and must not need
--     pg_cron: its page is the last thing its own transaction does, at the
--     commit. The job is the second path. A page is sent once: the row is done.
--   fn_ca_raise_drift_incident waits 50 ms for a lock, never longer, and then
--     queues the finding in smarter_private.ca_incident_raise_queue. The same
--     job files it after the commit. 50 ms is far under the one second after
--     which PostgreSQL looks for a deadlock, so no cycle through it can last.
--     The limit also covers what it calls. A page that waits for its row in
--     public.ca_incident_notify_ledger, or a mirror alert that waits, no longer
--     ends as notify_failed or as nothing: fn_ca_incident_notify hands a lock
--     error to the finding that called it, and the whole finding is queued.
--   public.fn_ca_financial_alert_to_incident, the trigger that turns a critical
--     financial alert into an incident, took the lock of its cause group without
--     a limit before it raised anything. It has the same limit and queue.
--   A queued finding about an alert that was resolved in the meantime is not
--     filed: nothing would ever close it.
--   The reliability intake waits 50 ms instead of two seconds. What it cannot
--     take it already records and replays itself.
--   The promo sweep's own alert has the same limit and is queued too.
--   The hourly watch of the trials sends what is overdue and tells the agents
--     (OwnerPagesNotSent). The weekly drill proves the queue and gains one arm.
--
-- A page reaches him up to ten seconds later than before.
--
-- Messenger: this file sends nothing. The request id of a page is still made from
-- the id of its alert, so public.messenger_send_requests refuses a second send of
-- one page. Alerts recorded before this file are marked as already handled.
--
-- @replaces-md5: public.fn_ca_raise_drift_incident(text,text,text,text,numeric,numeric,numeric,text,text,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid[],uuid[],text,boolean,jsonb)=8687f48f6ebd164536a561a5d4e57dfb
-- @replaces-md5: public.fn_ca_incident_notify(uuid,text,text,boolean)=0abfd723b4d2e129d5038e6b849c6288
-- @replaces-md5: public.fn_ca_financial_alert_to_incident()=402fa9a83825f4bac746d0a6441da282
-- @replaces-md5: public.fn_ca_alert_route_drill()=eb65d85bd07b2449238614797c147a19
-- @replaces-md5: smarter_private.ca_owner_alert_trial_watch(text)=8423ea520e0be190bf0c98dc49fa50cb
-- @replaces-md5: smarter_private.reliability_trg_operational_alert_intake()=b64b8ee4f03b79366be71e9b7bdeb152
-- @replaces-md5: smarter_private.ca_promo_sweep_error_is_heard()=b8e53d9869d2d4e1a8d4bb40b37afef0
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_raise_drift_incident(text,text,text,text,numeric,numeric,numeric,text,text,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid[],uuid[],text,boolean,jsonb)'::regprocedure)) = '3fcf951ed8386773f9c8f0d359552da6'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_incident_notify(uuid,text,text,boolean)'::regprocedure)) = '2d3c99b038cac9c18db5842c5832e0be'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_financial_alert_to_incident()'::regprocedure)) = 'ee915534c8abccd6052c04a4b856d505'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_alert_route_drill()'::regprocedure)) = '100744b9efdc0e330a4f9ca2b738b500'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_alert_trial_watch(text)'::regprocedure)) = '7ed2fe97cc3ffbbbfbdfcfba30fcf0f3'
-- @live-proof: md5(pg_get_functiondef('smarter_private.reliability_trg_operational_alert_intake()'::regprocedure)) = '7f4d29009b7d7195fe275a563a449188'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_promo_sweep_error_is_heard()'::regprocedure)) = 'f9d4151587638871efa082ca91b821b1'
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.operational_alert_events'::regclass AND t.tgfoid = 'public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'smarter_private.ca_owner_page_outbox'::regclass AND t.tgfoid = 'public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure AND t.tgenabled = 'O')
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'smarter_private.ca_owner_page_outbox'::regclass AND t.tgfoid = 'smarter_private.ca_owner_page_send_at_commit()'::regprocedure AND t.tgenabled = 'O' AND t.tgdeferrable AND t.tginitdeferred)
-- @live-proof: EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = 'ca-bulk-read-gives-way-10s' AND j.active AND j.schedule = '10 seconds' AND j.command = 'CALL smarter_private.ca_ten_second_round()')
-- @live-proof: NOT has_table_privilege('authenticated', 'smarter_private.ca_owner_page_outbox', 'SELECT')
-- @live-proof: NOT has_table_privilege('authenticated', 'smarter_private.ca_incident_raise_queue', 'SELECT')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_raise_drift_incident(text,text,text,text,numeric,numeric,numeric,text,text,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid[],uuid[],text,boolean,jsonb)', '8687f48f6ebd164536a561a5d4e57dfb'),
    ('public.fn_ca_incident_notify(uuid,text,text,boolean)', '0abfd723b4d2e129d5038e6b849c6288'),
    ('public.fn_ca_financial_alert_to_incident()', '402fa9a83825f4bac746d0a6441da282'),
    ('public.fn_ca_alert_route_drill()', 'eb65d85bd07b2449238614797c147a19'),
    ('smarter_private.ca_owner_alert_trial_watch(text)', '8423ea520e0be190bf0c98dc49fa50cb'),
    ('smarter_private.reliability_trg_operational_alert_intake()', 'b64b8ee4f03b79366be71e9b7bdeb152'),
    ('smarter_private.ca_promo_sweep_error_is_heard()', 'b8e53d9869d2d4e1a8d4bb40b37afef0')
  ) AS installed(signature, pre) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pre THEN
      RAISE EXCEPTION 'ALERT_LEAVES_THE_WRITER_20270101: pre-image drift on %', r.signature;
    END IF;
  END LOOP;
END
$pre$;

-- One row per alert that may page the owner. id is the alert's own id; the
-- other columns are what the route reads from an alert.
CREATE TABLE smarter_private.ca_owner_page_outbox (
  id bigint PRIMARY KEY,
  source text NOT NULL,
  alertname text NOT NULL,
  severity text,
  payload jsonb,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  taken_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  next_try_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  done_at timestamptz,
  last_error text
);
CREATE INDEX ca_owner_page_outbox_waiting_idx ON smarter_private.ca_owner_page_outbox (attempts, id) WHERE done_at IS NULL;
-- @nullable: ca_owner_page_outbox.done_at
CREATE INDEX ca_owner_page_outbox_done_idx ON smarter_private.ca_owner_page_outbox (done_at) WHERE done_at IS NOT NULL;
ALTER TABLE smarter_private.ca_owner_page_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.ca_owner_page_outbox FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE smarter_private.ca_owner_page_outbox IS
  'Alerts waiting for the owner page route. Written in the transaction of the alert, sent after it by smarter_private.ca_owner_pages_drain.';

CREATE TABLE smarter_private.ca_incident_raise_queue (
  id bigserial PRIMARY KEY,
  args jsonb NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  filed_at timestamptz
);
CREATE INDEX ca_incident_raise_queue_waiting_idx ON smarter_private.ca_incident_raise_queue (id) WHERE filed_at IS NULL;
ALTER TABLE smarter_private.ca_incident_raise_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.ca_incident_raise_queue FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE smarter_private.ca_incident_raise_queue IS
  'Findings that met the lock of another open transaction, filed after the commit: the arguments of fn_ca_raise_drift_incident, the id of a financial alert, or an inbox alert.';

-- A financial alert becomes an incident in a row trigger. Written here again,
-- the alert meets the same trigger once more, after the commit.
CREATE TABLE smarter_private.ca_financial_alert_retry (
  id uuid PRIMARY KEY,
  severity text NOT NULL,
  source text NOT NULL,
  message text NOT NULL,
  context jsonb,
  resolved boolean NOT NULL
);
ALTER TABLE smarter_private.ca_financial_alert_retry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.ca_financial_alert_retry FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE smarter_private.ca_financial_alert_retry IS
  'Empty between transactions: smarter_private.ca_incident_raise_file writes a queued alert here and removes it.';
CREATE TRIGGER a_queued_alert_reaches_its_incident AFTER INSERT ON smarter_private.ca_financial_alert_retry
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_financial_alert_to_incident();

-- The alert row's trigger. It reads the mapping and adds one row, nothing else.
-- An alert it cannot queue is still recorded; the sender looks for those.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_page_enqueue()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_kind text;
BEGIN
  BEGIN
    v_kind := public.fn_ca_owner_page_kind(NEW.source, NEW.alertname, NEW.severity);
  EXCEPTION WHEN OTHERS THEN
    -- The route knows what to do with a mapping that cannot be read.
    v_kind := CASE WHEN NEW.severity = 'critical' THEN 'unread' END;
  END;
  IF v_kind IS NULL THEN RETURN NULL; END IF;
  INSERT INTO smarter_private.ca_owner_page_outbox (id, source, alertname, severity, payload)
  VALUES (NEW.id, NEW.source, NEW.alertname, NEW.severity, NEW.payload) ON CONFLICT (id) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'the owner page of alert % was not queued: %', NEW.id, SQLERRM;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_page_enqueue() FROM PUBLIC, anon, authenticated;

DROP TRIGGER zz_a_real_alert_reaches_the_owner ON public.operational_alert_events;
CREATE TRIGGER zz_a_real_alert_reaches_the_owner AFTER INSERT ON public.operational_alert_events
  FOR EACH ROW WHEN (NEW.status = 'firing') EXECUTE FUNCTION smarter_private.ca_owner_page_enqueue();

-- Alerts of the last hour went through the route in their own transactions.
-- Reading them after the trigger is replaced leaves no alert in between.
INSERT INTO smarter_private.ca_owner_page_outbox (id, source, alertname, severity, done_at)
SELECT e.id, e.source, e.alertname, e.severity, clock_timestamp()
  FROM public.operational_alert_events e
 WHERE e.last_received_at > clock_timestamp() - interval '1 hour' AND e.status <> 'resolved'
   AND public.fn_ca_owner_page_kind(e.source, e.alertname, e.severity) IS NOT NULL
ON CONFLICT (id) DO NOTHING;

CREATE TRIGGER a_page_is_sent_when_its_row_is_taken AFTER UPDATE OF taken_at ON smarter_private.ca_owner_page_outbox
  FOR EACH ROW WHEN (NEW.done_at IS NULL) EXECUTE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner();

-- Why a page may be waiting, or NULL when none is.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_pages_waiting_reason()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT NULLIF(concat_ws('; ',
    CASE WHEN w.n > 0 THEN format('%s owner page(s) have waited since %s, the last error is: %s', w.n, w.since, COALESCE(w.why, 'none')) END,
    CASE WHEN q.n > 0 THEN format('%s finding(s) have waited to be filed since %s', q.n, q.since) END,
    CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.active AND j.command = 'CALL smarter_private.ca_ten_second_round()')
      THEN 'the ten second job does not send pages' END,
    CASE WHEN EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.operational_alert_events'::regclass
                        AND t.tgfoid = 'public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)
      OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.operational_alert_events'::regclass AND t.tgenabled = 'O'
                        AND t.tgfoid = 'smarter_private.ca_owner_page_enqueue()'::regprocedure)
      THEN 'an alert does not go through the queue' END), '')
    FROM (SELECT count(*) AS n, min(o.queued_at) AS since, max(o.last_error) AS why
            FROM smarter_private.ca_owner_page_outbox o
           WHERE o.done_at IS NULL AND o.queued_at < clock_timestamp() - interval '5 minutes') w
   CROSS JOIN (SELECT count(*) AS n, min(i.queued_at) AS since
                 FROM smarter_private.ca_incident_raise_queue i
                WHERE i.filed_at IS NULL AND i.queued_at < clock_timestamp() - interval '5 minutes') q;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_pages_waiting_reason() FROM PUBLIC, anon, authenticated;

-- One open alert for the agents while pages wait, closed when none does. Its
-- source maps to no owner page kind.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_pages_say_waiting(p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF p_reason IS NULL THEN
    UPDATE public.operational_alert_events e
       SET status = 'resolved', last_received_at = clock_timestamp(),
           payload = e.payload || jsonb_build_object('resolved_at', clock_timestamp(), 'resolution', 'no owner page is waiting')
     WHERE e.source = 'alert-route-drill' AND e.alertname = 'OwnerPagesNotSent' AND e.status = 'firing';
  ELSIF NOT EXISTS (SELECT 1 FROM public.operational_alert_events e
                     WHERE e.source = 'alert-route-drill' AND e.event_key = 'owner-pages-not-sent' AND e.status = 'firing') THEN
    PERFORM public.fn_record_operational_alert(
      'alert-route-drill', 'owner-pages-not-sent', 'OwnerPagesNotSent', 'firing', 'critical',
      jsonb_build_object('summary', left('Owner pages are not being sent: ' || p_reason, 1000), 'runbook', 'docs/runbooks/alert-route-drill.md')
        || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_pages_say_waiting(text) FROM PUBLIC, anon, authenticated;

-- Send one page: taking the row runs the route. True when it is done, sent or
-- held by a rule. An error a retry can cure leaves it waiting.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_page_send(p_id bigint)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_error text;
BEGIN
  BEGIN
    UPDATE smarter_private.ca_owner_page_outbox o SET taken_at = clock_timestamp() WHERE o.id = p_id AND o.done_at IS NULL;
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE smarter_private.ca_owner_page_outbox o SET done_at = clock_timestamp(), last_error = NULL WHERE o.id = p_id;
    RETURN true;
  EXCEPTION WHEN OTHERS THEN
    v_error := left(SQLSTATE || ' ' || SQLERRM, 1000);
  END;
  UPDATE smarter_private.ca_owner_page_outbox o
     SET attempts = o.attempts + 1, last_error = v_error,
         next_try_at = clock_timestamp() + least(make_interval(secs => 5 * (o.attempts + 1)), interval '1 minute')
   WHERE o.id = p_id;
  RETURN false;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_page_send(bigint) FROM PUBLIC, anon, authenticated;

-- An alert from outside is alone in its transaction: no chips, no hand, no seat.
-- PostgreSQL has nothing that runs after a commit without a job, so its page is
-- the last thing that transaction does. If the page fails or meets a lock the
-- alert is still recorded, and the ten second job sends it. One such
-- transaction at a time, so two batches can never hold each other's rows; the
-- limit on every other lock is under the one second of a deadlock.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_page_send_at_commit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
 SET lock_timeout TO '500ms'
AS $function$
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  PERFORM pg_advisory_xact_lock(hashtextextended('ca-owner-pages-at-commit', 0));
  PERFORM set_config('lock_timeout', '500ms', true);
  PERFORM smarter_private.ca_owner_page_send(NEW.id);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'the page of alert % is left to the ten second job: %', NEW.id, SQLERRM;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_page_send_at_commit() FROM PUBLIC, anon, authenticated;
CREATE CONSTRAINT TRIGGER an_alert_from_outside_needs_no_job AFTER INSERT ON smarter_private.ca_owner_page_outbox
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.done_at IS NULL AND NEW.source IN ('alertmanager', 'hetzner-network-watch'))
  EXECUTE FUNCTION smarter_private.ca_owner_page_send_at_commit();

-- File one queued finding. One that is locked again goes back to the end of the
-- queue. One that cannot be filed is on record and never stops the others.
CREATE OR REPLACE FUNCTION smarter_private.ca_incident_raise_file(p_id bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  q smarter_private.ca_incident_raise_queue%ROWTYPE;
  v_alert uuid;
  v_resolved boolean;
  v_failing boolean;
BEGIN
  SELECT * INTO q FROM smarter_private.ca_incident_raise_queue x WHERE x.id = p_id AND x.filed_at IS NULL FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE smarter_private.ca_incident_raise_queue x SET filed_at = clock_timestamp() WHERE x.id = p_id;
  BEGIN
    IF q.args ? 'inbox_alert' THEN
      -- The promo sweep: say only what is still so.
      SELECT EXISTS (SELECT 1 FROM public.ca_promo_profit_sweep_state s WHERE s.last_error IS NOT NULL) INTO v_failing;
      IF v_failing = (q.args #>> '{inbox_alert,status}' = 'firing') THEN
        PERFORM public.fn_record_operational_alert(
          q.args #>> '{inbox_alert,source}', q.args #>> '{inbox_alert,event_key}', q.args #>> '{inbox_alert,alertname}',
          q.args #>> '{inbox_alert,status}', q.args #>> '{inbox_alert,severity}',
          (q.args #> '{inbox_alert,payload}') || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
      END IF;
      RETURN NULL;
    END IF;

    -- An incident closes when its alert does. One filed for an alert that is
    -- already resolved would stay open for good, so the alert is held still
    -- while it is asked; its own writer goes first.
    v_alert := CASE WHEN q.args ? 'alert_raised' THEN (q.args ->> 'alert_raised')::uuid
                    WHEN starts_with(q.args ->> 'p_source', 'financial_alerts:')
                     AND pg_input_is_valid(COALESCE(q.args #>> '{p_metadata,alert_id}', ''), 'uuid')
                      THEN (q.args #>> '{p_metadata,alert_id}')::uuid END;
    IF v_alert IS NOT NULL THEN
      SELECT a.resolved INTO v_resolved FROM public.financial_alerts a WHERE a.id = v_alert FOR SHARE NOWAIT;
      IF v_resolved THEN RETURN NULL; END IF;
    END IF;
    IF q.args ? 'alert_raised' THEN
      INSERT INTO smarter_private.ca_financial_alert_retry (id, severity, source, message, context, resolved)
      SELECT a.id, a.severity, a.source, a.message, a.context, a.resolved FROM public.financial_alerts a WHERE a.id = v_alert;
      DELETE FROM smarter_private.ca_financial_alert_retry x WHERE x.id = v_alert;
      RETURN NULL;
    END IF;
    RETURN public.fn_ca_raise_drift_incident(
      p_source => q.args ->> 'p_source',
      p_classification => q.args ->> 'p_classification',
      p_severity => q.args ->> 'p_severity',
      p_dedupe_key => q.args ->> 'p_dedupe_key',
      p_discrepancy => (q.args ->> 'p_discrepancy')::numeric,
      p_expected => (q.args ->> 'p_expected')::numeric,
      p_actual => (q.args ->> 'p_actual')::numeric,
      p_layer => q.args ->> 'p_layer',
      p_entity_type => q.args ->> 'p_entity_type',
      p_entity_id => (q.args ->> 'p_entity_id')::uuid,
      p_club_id => (q.args ->> 'p_club_id')::uuid,
      p_union_id => (q.args ->> 'p_union_id')::uuid,
      p_table_id => (q.args ->> 'p_table_id')::uuid,
      p_tournament_id => (q.args ->> 'p_tournament_id')::uuid,
      p_hand_id => (q.args ->> 'p_hand_id')::uuid,
      p_settlement_id => q.args ->> 'p_settlement_id',
      p_wallet_ids => CASE WHEN jsonb_typeof(q.args -> 'p_wallet_ids') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(q.args -> 'p_wallet_ids')::uuid) END,
      p_transaction_ids => CASE WHEN jsonb_typeof(q.args -> 'p_transaction_ids') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(q.args -> 'p_transaction_ids')::uuid) END,
      p_suspected_cause => q.args ->> 'p_suspected_cause',
      p_ledger_balanced => (q.args ->> 'p_ledger_balanced')::boolean,
      p_metadata => NULLIF(q.args -> 'p_metadata', 'null'::jsonb));
  EXCEPTION
    WHEN lock_not_available OR deadlock_detected THEN
      INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES (q.args);
    WHEN OTHERS THEN
      RAISE WARNING 'queued finding % was not filed: %', p_id, SQLERRM;
      INSERT INTO public.ca_incident_file_failures (source, dedupe_key, classification, severity, discrepancy, sqlstate, message)
      VALUES ('ca_incident_raise_file', 'queue:' || p_id, 'unknown', 'warning', 0, SQLSTATE, left(SQLERRM, 1000));
  END;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_incident_raise_file(bigint) FROM PUBLIC, anon, authenticated;

-- An alert whose row could not be queued, found again within a quarter hour.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_pages_find_unqueued()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_found integer;
BEGIN
  INSERT INTO smarter_private.ca_owner_page_outbox (id, source, alertname, severity, payload)
  SELECT e.id, e.source, e.alertname, e.severity, e.payload
    FROM public.operational_alert_events e
   WHERE e.last_received_at > clock_timestamp() - interval '15 minutes' AND e.status <> 'resolved' AND e.status = 'firing'
     AND e.received_at > clock_timestamp() - interval '15 minutes'
     AND public.fn_ca_owner_page_kind(e.source, e.alertname, e.severity) IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM smarter_private.ca_owner_page_outbox o WHERE o.id = e.id)
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_found = ROW_COUNT;
  RETURN v_found;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_pages_find_unqueued() FROM PUBLIC, anon, authenticated;

-- The sender. One at a time; every page and every finding is its own
-- transaction, so the locks of one are gone before the next begins.
CREATE OR REPLACE PROCEDURE smarter_private.ca_owner_pages_drain(p_limit integer DEFAULT 50)
 LANGUAGE plpgsql
AS $procedure$
DECLARE
  v_id bigint;
  v_done boolean;
  v_last bigint;
  v_tried bigint[] := '{}';
  v_began timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF NOT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtextextended('ca-owner-pages-drain', 0)) THEN RETURN; END IF;
  PERFORM pg_catalog.set_config('lock_timeout', '2s', false);
  BEGIN
    PERFORM smarter_private.ca_owner_pages_find_unqueued();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'unqueued owner pages were not looked for: %', SQLERRM;
  END;
  COMMIT;
  FOR i IN 1..p_limit LOOP
    SELECT o.id INTO v_id FROM smarter_private.ca_owner_page_outbox o
     WHERE o.done_at IS NULL AND o.next_try_at <= pg_catalog.clock_timestamp() AND NOT o.id = ANY (v_tried)
     ORDER BY o.attempts, o.id LIMIT 1;
    EXIT WHEN v_id IS NULL OR pg_catalog.clock_timestamp() - v_began > interval '8 seconds';
    v_tried := v_tried || v_id;
    v_done := smarter_private.ca_owner_page_send(v_id);
    COMMIT;
    IF NOT v_done AND (SELECT o.attempts = 6 FROM smarter_private.ca_owner_page_outbox o WHERE o.id = v_id) THEN
      PERFORM smarter_private.ca_owner_pages_say_waiting(
        pg_catalog.format('the page of alert %s failed six times: %s', v_id,
          (SELECT o.last_error FROM smarter_private.ca_owner_page_outbox o WHERE o.id = v_id)));
      COMMIT;
    END IF;
  END LOOP;
  -- A finding that is still locked goes to the end of the queue, past v_last,
  -- and is left for the next run.
  SELECT pg_catalog.max(q.id) INTO v_last FROM smarter_private.ca_incident_raise_queue q WHERE q.filed_at IS NULL;
  FOR i IN 1..p_limit LOOP
    SELECT q.id INTO v_id FROM smarter_private.ca_incident_raise_queue q
     WHERE q.filed_at IS NULL AND q.id <= v_last ORDER BY q.id LIMIT 1;
    EXIT WHEN v_id IS NULL OR pg_catalog.clock_timestamp() - v_began > interval '8 seconds';
    PERFORM smarter_private.ca_incident_raise_file(v_id);
    COMMIT;
  END LOOP;
  DELETE FROM smarter_private.ca_owner_page_outbox o
   WHERE o.id IN (SELECT x.id FROM smarter_private.ca_owner_page_outbox x WHERE x.done_at < pg_catalog.clock_timestamp() - interval '30 days' ORDER BY x.done_at LIMIT 100);
  DELETE FROM smarter_private.ca_incident_raise_queue q
   WHERE q.id IN (SELECT x.id FROM smarter_private.ca_incident_raise_queue x WHERE x.filed_at < pg_catalog.clock_timestamp() - interval '30 days' ORDER BY x.id LIMIT 100);
  COMMIT;
  PERFORM pg_catalog.pg_advisory_unlock(pg_catalog.hashtextextended('ca-owner-pages-drain', 0));
END;
$procedure$;
REVOKE ALL ON PROCEDURE smarter_private.ca_owner_pages_drain(integer) FROM PUBLIC, anon, authenticated;

-- The ten second job. At most 25 jobs may start in one minute
-- (todo12-ops-perf-cron-storage-20261229), and every minute is full, so the
-- sender shares the one that gives way to live play. That read takes 13 ms and
-- comes first; its failure is still a failed run, after the pages are sent.
CREATE OR REPLACE PROCEDURE smarter_private.ca_ten_second_round()
 LANGUAGE plpgsql
AS $procedure$
DECLARE
  v_error text;
BEGIN
  BEGIN
    PERFORM smarter_private.fn_ca_bulk_read_gives_way(20);
  EXCEPTION WHEN OTHERS THEN
    v_error := SQLERRM;
  END;
  COMMIT;
  CALL smarter_private.ca_owner_pages_drain();
  IF v_error IS NOT NULL THEN
    RAISE EXCEPTION 'fn_ca_bulk_read_gives_way failed: %', v_error;
  END IF;
END;
$procedure$;
REVOKE ALL ON PROCEDURE smarter_private.ca_ten_second_round() FROM PUBLIC, anon, authenticated;

-- The second path, from the hourly watch: send what is overdue and tell the
-- agents that it was.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_pages_overdue()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_reason text := smarter_private.ca_owner_pages_waiting_reason();
  v_id bigint;
BEGIN
  PERFORM smarter_private.ca_owner_pages_say_waiting(v_reason);
  FOR v_id IN SELECT o.id FROM smarter_private.ca_owner_page_outbox o
               WHERE o.done_at IS NULL AND o.queued_at < clock_timestamp() - interval '5 minutes' ORDER BY o.id LIMIT 20
  LOOP
    PERFORM smarter_private.ca_owner_page_send(v_id);
  END LOOP;
  RETURN v_reason;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_pages_overdue() FROM PUBLIC, anon, authenticated;

-- For the drill: record an alert the way the intake does and send its page at
-- once, inside the drill's own transaction, where everything is unwound.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_alert_drill_send(
  p_source text, p_event_key text, p_alertname text, p_status text, p_severity text, p_payload jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_id bigint := public.fn_record_operational_alert(p_source, p_event_key, p_alertname, p_status, p_severity,
    p_payload || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
BEGIN
  PERFORM smarter_private.ca_owner_page_send(v_id);
  RETURN v_id;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_alert_drill_send(text, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;

-- The installed texts are changed at their anchors and pinned on both sides.
CREATE FUNCTION pg_temp.ca_leaves_the_writer_subst(p_signature regprocedure, p_old text[], p_new text[])
RETURNS void LANGUAGE plpgsql AS $h$
DECLARE
  v_def text := pg_get_functiondef(p_signature);
BEGIN
  FOR i IN 1..array_length(p_old, 1) LOOP
    IF (length(v_def) - length(replace(v_def, p_old[i], ''))) / length(p_old[i]) <> 1 THEN
      RAISE EXCEPTION 'ALERT_LEAVES_THE_WRITER_20270101: anchor % of % is not there once', i, p_signature;
    END IF;
    v_def := replace(v_def, p_old[i], p_new[i]);
  END LOOP;
  EXECUTE v_def;
END $h$;

SELECT pg_temp.ca_leaves_the_writer_subst('public.fn_ca_raise_drift_incident(text,text,text,text,numeric,numeric,numeric,text,text,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid[],uuid[],text,boolean,jsonb)'::regprocedure,
  ARRAY[$o1$
 SET search_path TO 'public'
AS $function$$o1$, $o2$    RAISE WARNING 'fn_ca_raise_drift_incident(%) failed: %', p_source, v_msg;
$o2$, $o3$  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  IF p_severity = 'info' THEN$o3$, $o4$    PERFORM public.fn_ca_incident_notify(
$o4$, $o5$      false);
  END IF;

  RETURN v_id;
$o5$],
  ARRAY[$n1$
 SET search_path TO 'public'
 SET lock_timeout TO '50ms'
AS $function$$n1$, $n2$    /* AN ALERT NEVER HOLDS UP THE WRITE THAT RAISED IT (2027-01-01). A money or
       game write raises a finding inside its own transaction. Another open
       transaction may own the same incident row, so a lock here is waited for
       50 ms at most and the finding is then filed after the commit, by
       smarter_private.ca_owner_pages_drain. Nothing is lost: it is queued in
       this same transaction. */
    IF v_state IN ('55P03', '40P01') THEN
      BEGIN
        INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES (jsonb_build_object(
          'p_source', to_jsonb(p_source), 'p_classification', to_jsonb(p_classification), 'p_severity', to_jsonb(p_severity),
          'p_dedupe_key', to_jsonb(p_dedupe_key), 'p_discrepancy', to_jsonb(p_discrepancy), 'p_expected', to_jsonb(p_expected),
          'p_actual', to_jsonb(p_actual), 'p_layer', to_jsonb(p_layer), 'p_entity_type', to_jsonb(p_entity_type),
          'p_entity_id', to_jsonb(p_entity_id), 'p_club_id', to_jsonb(p_club_id), 'p_union_id', to_jsonb(p_union_id),
          'p_table_id', to_jsonb(p_table_id), 'p_tournament_id', to_jsonb(p_tournament_id), 'p_hand_id', to_jsonb(p_hand_id),
          'p_settlement_id', to_jsonb(p_settlement_id), 'p_wallet_ids', to_jsonb(p_wallet_ids), 'p_transaction_ids', to_jsonb(p_transaction_ids),
          'p_suspected_cause', to_jsonb(p_suspected_cause), 'p_ledger_balanced', to_jsonb(p_ledger_balanced), 'p_metadata', to_jsonb(p_metadata)));
        RETURN NULL;
      EXCEPTION WHEN OTHERS THEN
        v_msg := v_msg || ' (and it could not be queued: ' || SQLERRM || ')';
      END;
    END IF;
    RAISE WARNING 'fn_ca_raise_drift_incident(%) failed: %', p_source, v_msg;
$n2$, $n3$  EXCEPTION WHEN OTHERS THEN
    -- A mirror alert that met a lock is queued with its finding.
    IF SQLSTATE IN ('55P03', '40P01') THEN RAISE; END IF;
  END;

  IF p_severity = 'info' THEN$n3$, $n4$    -- A page that meets a lock is queued with its finding, never lost.
    PERFORM set_config('ca.finding_can_be_queued', 'on', true);
    PERFORM public.fn_ca_incident_notify(
$n4$, $n5$      false);
    PERFORM set_config('ca.finding_can_be_queued', '', true);
  END IF;

  RETURN v_id;
$n5$]);

-- The page of a finding writes one row per finding in ca_incident_notify_ledger.
-- Another open transaction may hold it and may still be undone, so a lock error
-- is for the raiser to queue. Every other caller keeps what it had.
SELECT pg_temp.ca_leaves_the_writer_subst('public.fn_ca_incident_notify(uuid,text,text,boolean)'::regprocedure,
  ARRAY[$o1$    EXCEPTION WHEN OTHERS THEN
      INSERT INTO public.ca_incident_events$o1$, $o2$EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'fn_ca_incident_notify failed for$o2$],
  ARRAY[$n1$    EXCEPTION WHEN OTHERS THEN
      -- A_PAGE_IS_QUEUED_WITH_ITS_FINDING_20270101: the raiser files it again.
      IF SQLSTATE IN ('55P03', '40P01') AND current_setting('ca.finding_can_be_queued', true) = 'on' THEN RAISE; END IF;
      INSERT INTO public.ca_incident_events$n1$, $n2$EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE IN ('55P03', '40P01') AND current_setting('ca.finding_can_be_queued', true) = 'on' THEN RAISE; END IF;
  RAISE WARNING 'fn_ca_incident_notify failed for$n2$]);

-- A critical financial alert takes the lock of its cause group here, before it
-- raises anything.
SELECT pg_temp.ca_leaves_the_writer_subst('public.fn_ca_financial_alert_to_incident()'::regprocedure,
  ARRAY[$o1$
 SET search_path TO 'public'
AS $function$$o1$, $o2$EXCEPTION WHEN OTHERS THEN
$o2$],
  ARRAY[$n1$
 SET search_path TO 'public'
 SET lock_timeout TO '50ms'
AS $function$$n1$, $n2$EXCEPTION WHEN OTHERS THEN
  /* AN ALERT NEVER HOLDS UP THE WRITE THAT RAISED IT (2027-01-01). */
  IF SQLSTATE IN ('55P03', '40P01') THEN
    BEGIN
      INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES (jsonb_build_object('alert_raised', NEW.id));
      RETURN NEW;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'financial alert % was not queued for its incident: %', NEW.id, SQLERRM;
      RETURN NEW;
    END;
  END IF;
$n2$]);

-- The drill: every synthetic alert is sent at once, except its own failure.
DO $drill$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_alert_route_drill()'::regprocedure);
BEGIN
  IF (length(v_def) - length(replace(v_def, 'public.fn_record_operational_alert(', ''))) / length('public.fn_record_operational_alert(') <> 11 THEN
    RAISE EXCEPTION 'ALERT_LEAVES_THE_WRITER_20270101: the drill does not raise its 11 alerts';
  END IF;
  EXECUTE replace(v_def, 'public.fn_record_operational_alert(', 'smarter_private.ca_owner_alert_drill_send(');
END $drill$;
SELECT pg_temp.ca_leaves_the_writer_subst('public.fn_ca_alert_route_drill()'::regprocedure,
  ARRAY[$o1$    PERFORM smarter_private.ca_owner_alert_drill_send(
      'alert-route-drill', 'alert-route-drill-failed:'$o1$, $o2$  INSERT INTO smarter_private.ca_alert_route_drills (pass, failing, results)
$o2$, $o3$IN ('AlertRouteDrillFailed', 'OwnerAlertRouteBroken')$o3$],
  ARRAY[$n1$    PERFORM public.fn_record_operational_alert(
      'alert-route-drill', 'alert-route-drill-failed:'$n1$, $n2$  -- 12. A_PAGE_LEAVES_THE_WRITERS_TRANSACTION_20270101. The alert row only
  --     queues its page, the job that sends pages is scheduled, and none waits.
  v_note := smarter_private.ca_owner_pages_waiting_reason();
  v_ok := v_note IS NULL;
  v_results := v_results || jsonb_build_object('arm', 'pages_are_sent_after_the_commit', 'ok', v_ok,
    'note', COALESCE(v_note, 'an alert only queues its page, the sending job is scheduled and no page is waiting'));
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'pages_are_sent_after_the_commit'); END IF;

  INSERT INTO smarter_private.ca_alert_route_drills (pass, failing, results)
$n2$, $n3$IN ('AlertRouteDrillFailed', 'OwnerAlertRouteBroken', 'OwnerPagesNotSent')$n3$]);

SELECT pg_temp.ca_leaves_the_writer_subst('smarter_private.ca_owner_alert_trial_watch(text)'::regprocedure,
  ARRAY[$o1$  RETURN v_open;
END;$o1$], ARRAY[$n1$  -- The hourly second path for a page the sending job has not sent.
  BEGIN
    PERFORM smarter_private.ca_owner_pages_overdue();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'overdue owner pages were not read: %', SQLERRM;
  END;
  RETURN v_open;
END;$n1$]);

ALTER FUNCTION smarter_private.reliability_trg_operational_alert_intake() SET lock_timeout TO '50ms';
ALTER FUNCTION smarter_private.ca_promo_sweep_error_is_heard() SET lock_timeout TO '50ms';
SELECT pg_temp.ca_leaves_the_writer_subst('smarter_private.ca_promo_sweep_error_is_heard()'::regprocedure,
  ARRAY[$o1$  -- The alert store being unavailable never stops the sweep; last_error keeps the record.
$o1$],
  ARRAY[$n1$  -- The sweep writes last_error once per refusal, so an alert that met a lock
  -- is not raised again by itself: it is queued.
  IF SQLSTATE IN ('55P03', '40P01') THEN
    BEGIN
      INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES (jsonb_build_object('inbox_alert', jsonb_build_object(
        'source', 'promo-unlock-sweep', 'event_key', 'promo-unlock-sweep-failing', 'alertname', 'PromoUnlockSweepFailing',
        'status', CASE WHEN v_failing THEN 'firing' ELSE 'resolved' END, 'severity', 'warning',
        'payload', jsonb_build_object(
          'problem_key', 'promo-unlock-sweep-failing',
          'summary', CASE WHEN v_failing THEN 'The promo sweep cannot settle an account.' ELSE 'The promo sweep settles every account again.' END,
          'club_id', NEW.club_id, 'user_id', NEW.user_id, 'error', left(NEW.last_error, 300)))));
      RETURN NULL;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'promo sweep alert not queued: %', SQLERRM;
      RETURN NULL;
    END;
  END IF;
  -- The alert store being unavailable never stops the sweep; last_error keeps the record.
$n1$]);

DO $declare$
BEGIN
  PERFORM public.fn_ca_declare_guard_redefinition('fn_ca_raise_drift_incident', 'migration 20270101051111_an_alert_never_holds_up_the_write_that_raised_it');
  PERFORM public.fn_ca_declare_guard_redefinition('fn_ca_incident_notify', 'migration 20270101051111_an_alert_never_holds_up_the_write_that_raised_it');
  PERFORM public.fn_ca_declare_guard_redefinition('fn_ca_financial_alert_to_incident', 'migration 20270101051111_an_alert_never_holds_up_the_write_that_raised_it');
END $declare$;

-- periodic-work: this is how a page is sent, not a check that one was. A page sent
-- inside the writer's transaction holds its locks until the writer commits, which is
-- the fault; PostgreSQL has no after-commit hook, so a job reads the queue. It finds
-- nothing on almost every run and repairs, refunds and back-pays nothing.
-- No job is added: the existing ten second job runs both.
SELECT cron.schedule('ca-bulk-read-gives-way-10s', '10 seconds', 'CALL smarter_private.ca_ten_second_round()');

-- @probe-for: public.fn_ca_raise_drift_incident
-- @probe-for: public.fn_ca_incident_notify
-- @probe-for: public.fn_ca_alert_route_drill
-- @probe-for: smarter_private.ca_owner_alert_trial_watch
-- @probe-for: smarter_private.ca_owner_pages_waiting_reason
-- @probe-for: smarter_private.ca_owner_pages_say_waiting
-- @probe-for: smarter_private.ca_owner_page_send
-- @probe-for: smarter_private.ca_incident_raise_file
-- @probe-for: smarter_private.ca_owner_pages_find_unqueued
-- @probe-for: smarter_private.ca_owner_pages_overdue
-- @probe-for: smarter_private.ca_owner_alert_drill_send
-- @probe-exempt: smarter_private.ca_owner_page_enqueue trigger function on operational_alert_events; the drill records alerts through it and reads the pages they queue
-- @probe-exempt: smarter_private.ca_owner_page_send_at_commit trigger function that runs at a commit, which a probe that unwinds never reaches; it only calls ca_owner_page_send, which the probe and the drill call
-- @probe-exempt: smarter_private.ca_owner_pages_drain a procedure that commits after each page cannot run inside a migration; the drill and the probe call every function it calls
-- @probe-exempt: smarter_private.ca_ten_second_round a procedure that commits cannot run inside a migration; it calls the bulk read guard, unchanged, and the sender
-- @probe-exempt: smarter_private.reliability_trg_operational_alert_intake only its lock_timeout changes, and the drill records alerts through it
-- @probe-exempt: smarter_private.ca_promo_sweep_error_is_heard trigger function of ca_promo_profit_sweep_state; the probe files the alert it queues
-- @probe-exempt: public.fn_ca_financial_alert_to_incident trigger function of financial_alerts; the probe files a queued alert through the same trigger
DO $probe$
DECLARE
  v_run jsonb;
  v_bad text;
  v_queue bigint;
  v_incident uuid;
  v_alert uuid;
  v_found integer;
  v_sent boolean;
BEGIN
  v_run := public.fn_ca_alert_route_drill();
  SELECT string_agg(f, ', ') INTO v_bad FROM jsonb_array_elements_text(v_run->'failing') f
   WHERE f <> 'alertmanager_delivered_recently';
  IF jsonb_array_length(v_run->'results') < 13 THEN
    RAISE EXCEPTION 'the alert route drill did not run every arm: %', v_run->'results';
  END IF;
  -- A copy of the schema with nobody to tell has no route to prove.
  IF v_bad IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.ca_incident_recipients r
                  WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL)
     AND EXISTS (SELECT 1 FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') THEN
    RAISE EXCEPTION 'the alert route drill does not pass on the installed route: % (%)', v_bad, v_run->'results';
  END IF;
  v_bad := smarter_private.ca_owner_pages_overdue();
  v_bad := concat_ws('; ', v_bad, smarter_private.ca_owner_pages_waiting_reason());
  v_found := smarter_private.ca_owner_pages_find_unqueued();
  v_sent := smarter_private.ca_owner_page_send(-1);
  PERFORM smarter_private.ca_owner_alert_drill_send('alert-route-drill', 'probe-alert-leaves-the-writer', 'ProbeNotForTheOwner', 'firing', 'warning', '{}'::jsonb);
  IF v_bad <> '' OR v_found <> 0 OR v_sent THEN
    RAISE EXCEPTION 'a page waits on a fresh queue: % (% unqueued, sent a page that does not exist: %)', v_bad, v_found, v_sent;
  END IF;
  PERFORM smarter_private.ca_owner_pages_say_waiting(NULL);
  PERFORM smarter_private.ca_owner_alert_trial_watch('probe-none');
  -- A queued finding is filed with what it was raised with.
  INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES (jsonb_build_object(
    'p_source', 'probe-alert-leaves-the-writer', 'p_severity', 'info', 'p_dedupe_key', 'probe-alert-leaves-the-writer',
    'p_discrepancy', 1.5, 'p_metadata', jsonb_build_object('probe', true))) RETURNING id INTO v_queue;
  v_incident := smarter_private.ca_incident_raise_file(v_queue);
  IF NOT EXISTS (SELECT 1 FROM public.ca_drift_incidents d
                  WHERE d.id = v_incident AND d.discrepancy_amount = 1.5 AND d.metadata ->> 'probe' = 'true') THEN
    RAISE EXCEPTION 'a queued finding was not filed';
  END IF;
  -- A queued financial alert meets the trigger that turns it into an incident.
  INSERT INTO public.financial_alerts (severity, source, message, context, resolved)
  VALUES ('critical', 'probe-alert-leaves-the-writer', 'probe', '{"amount": 1.5}'::jsonb, true) RETURNING id INTO v_alert;
  INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES (jsonb_build_object('alert_raised', v_alert)) RETURNING id INTO v_queue;
  PERFORM smarter_private.ca_incident_raise_file(v_queue);
  INSERT INTO smarter_private.ca_financial_alert_retry (id, severity, source, message, context, resolved)
  VALUES (v_alert, 'critical', 'probe-alert-leaves-the-writer', 'probe', '{"amount": 1.5}'::jsonb, false);
  IF (SELECT count(*) FROM public.ca_drift_incidents d WHERE d.source = 'financial_alerts:probe-alert-leaves-the-writer' AND d.status <> 'resolved') <> 1 THEN
    RAISE EXCEPTION 'a queued alert did not reach its incident once, or a resolved one did';
  END IF;
  PERFORM public.fn_ca_incident_notify(v_alert, 'notified', 'probe', false);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_raise_drift_incident(text,text,text,text,numeric,numeric,numeric,text,text,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid[],uuid[],text,boolean,jsonb)', '3fcf951ed8386773f9c8f0d359552da6'),
    ('public.fn_ca_incident_notify(uuid,text,text,boolean)', '2d3c99b038cac9c18db5842c5832e0be'),
    ('public.fn_ca_financial_alert_to_incident()', 'ee915534c8abccd6052c04a4b856d505'),
    ('public.fn_ca_alert_route_drill()', '100744b9efdc0e330a4f9ca2b738b500'),
    ('smarter_private.ca_owner_alert_trial_watch(text)', '7ed2fe97cc3ffbbbfbdfcfba30fcf0f3'),
    ('smarter_private.reliability_trg_operational_alert_intake()', '7f4d29009b7d7195fe275a563a449188'),
    ('smarter_private.ca_promo_sweep_error_is_heard()', 'f9d4151587638871efa082ca91b821b1')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'ALERT_LEAVES_THE_WRITER_20270101: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
