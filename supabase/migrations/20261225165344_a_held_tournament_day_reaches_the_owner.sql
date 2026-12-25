-- 20261225165344_a_held_tournament_day_reaches_the_owner.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A HELD TOURNAMENT DAY REACHES THE OWNER, AND EVERY CRITICAL PAGE REACHES HIS
-- MESSENGER (owner order, Dan, 2026-12-25 10:41 Chicago: "IT SHOULD BE INCLUDED
-- IN THE DAILY EMAIL UPDATE THAT I RECEIVE, IF THERE IS AN ISSUE OR SOMETHING
-- THAT NEEDS TO BE FIXED OR MY ATTENTION, IT SHOULD BE THERE, IF ITS A CRITICAL
-- ISSUE, IT SHOULD BE SENT TO MY MESSENGER INSIDE OF SMARTER POKER").
--
-- WHAT WAS TRUE. A multi-day tournament whose day-end bag is refused is held:
-- every table paused, the stage 'blocked' with a receipt naming the refusal
-- (20261217215729), and the operator board shows "Needs Attention" (#13616).
-- Nothing else heard it. The 7:00 AM daily email (fn_sp_digest_attention) had
-- no rule for a held day, and no alert was raised, so a running event that
-- deals nothing reached the owner only if he happened to open its board.
-- Separately, the owner page route (fn_ca_a_real_alert_reaches_the_owner, the
-- governed route for the critical alerts only he can act on: tables stopped
-- dealing, engine restart storm, missed 4 AM engine update, lobby close
-- failing, merged migration not installed, 4 AM update at risk, delay between
-- hands, domain renewal due, certificate renewal failed, Hetzner blocked our
-- servers, engine unreachable, money check failed) wrote the bell and a phone
-- push and never his Smarter Poker Messenger.
--
-- WHAT THIS CHANGES (one transaction, cold tables only):
--   1. smarter_private.ca_tournament_day_held_signal(kind, receipt, tournament,
--      stage, facts) and an AFTER INSERT trigger on
--      tournament_stage_transitions for kind 'blocked' / 'unblocked'. A block
--      raises ONE critical TournamentDayHeld alert (source
--      'ca-stall-watch', key day_held:<tournament>:<stage>:<receipt>)
--      naming the event, the day and the reason; the reopen receipt resolves
--      every open one of that day. A failure to raise is a warning and never
--      undoes the block it reports.
--   2. The owner page route gains the kind 'stage_held' ("Tournament Day Is
--      Held") with its own episode clock and the route's anti-flap rules.
--   3. The owner page route also writes each page it sends into the owner's
--      Messenger conversation with the SmarterPokerOfficial sender (the
--      conversation smarter_private.reliability_owner_conversation() keeps),
--      once per alert row (request id md5('owner-real-alert:' || id)). The
--      route's existing guards decide WHEN it pages (new episode after 3 h,
--      reminder after 12 h, 6 h cooldown after 3 pages in 24 h); Messenger
--      follows them exactly, so it adds no message the bell does not get. A
--      Messenger failure is a warning and never stops the bell. The
--      Reliability Controller's outbox (owner decision 2026-12-10, "NARROW",
--      20261210073140) is not touched: its warnings, drills, reminders and
--      status changes stay unsent.
--   4. fn_sp_digest_attention gains tournament_day_held (critical while a day
--      is still held, warning when every day held during the digest day has
--      reopened), placed ahead of the other lines of Needs Your Attention.
--   5. Classes for the two new alert names (tournament_lifecycle).
--
-- Not touched: any seat, stack, roster, wallet, ledger or money row; the
-- stage RPCs; the engine.
--
-- @replaces-md5: public.fn_sp_digest_attention(date,jsonb)=c87d2b283aead0ebf627c30163cd7464
-- @replaces-md5: public.fn_ca_a_real_alert_reaches_the_owner()=2e0699481d6e7599e7be8fa6294fd095
-- @replaces-md5: public.fn_ca_owner_page_kind(text,text,text)=aceab77430adeaecfd1cb423fcb85b2b
-- @live-proof: public.fn_ca_owner_page_kind('ca-stall-watch', 'TournamentDayHeld', 'critical') = 'stage_held'
-- @live-proof: (SELECT count(*) FROM public.ca_owner_page_state WHERE kind = 'stage_held') = 1
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'OWNER_PAGE_REACHES_MESSENGER_20261225') > 0
-- @live-proof: strpos(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure), 'TOURNAMENT_DAY_HELD_20261225') > 0
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'tournament_day_held_reaches_the_owner' AND tgrelid = 'public.tournament_stage_transitions'::regclass AND NOT tgisinternal)
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.ca_tournament_day_held_signal(text,uuid,uuid,integer,jsonb)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) IS DISTINCT FROM 'c87d2b283aead0ebf627c30163cd7464' THEN
    RAISE EXCEPTION 'day-held-20261225: fn_sp_digest_attention pre-image drift';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) IS DISTINCT FROM '2e0699481d6e7599e7be8fa6294fd095' THEN
    RAISE EXCEPTION 'day-held-20261225: fn_ca_a_real_alert_reaches_the_owner pre-image drift';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_owner_page_kind(text,text,text)'::regprocedure)) IS DISTINCT FROM 'aceab77430adeaecfd1cb423fcb85b2b' THEN
    RAISE EXCEPTION 'day-held-20261225: fn_ca_owner_page_kind pre-image drift';
  END IF;
END
$pre$;

-- 1. The signal. One alert per block receipt; the reopen resolves the day.
CREATE OR REPLACE FUNCTION smarter_private.ca_tournament_day_held_signal(
  p_kind text, p_receipt_id uuid, p_tournament_id uuid, p_stage_no integer, p_facts jsonb)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_name text;
  v_day integer;
  v_flight text;
  v_reason text;
  v_label text;
  v_id bigint;
  v_key text;
BEGIN
  IF p_kind NOT IN ('blocked', 'unblocked') OR p_tournament_id IS NULL OR p_stage_no IS NULL OR p_receipt_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT t.name INTO v_name FROM public.tournaments t WHERE t.id = p_tournament_id;
  SELECT s.day_no, s.flight_label INTO v_day, v_flight
    FROM public.tournament_stages s WHERE s.tournament_id = p_tournament_id AND s.stage_no = p_stage_no;
  v_reason := initcap(replace(coalesce(nullif(btrim(p_facts ->> 'reason'), ''), 'unknown'), '_', ' '));
  v_label := concat_ws(' ', coalesce(nullif(btrim(v_name), ''), 'A tournament'), '-',
                       'Day ' || coalesce(v_day, p_stage_no)::text,
                       CASE WHEN nullif(btrim(v_flight), '') IS NOT NULL THEN 'Flight ' || btrim(v_flight) END);

  IF p_kind = 'blocked' THEN
    v_key := 'day_held:' || p_tournament_id::text || ':' || p_stage_no::text || ':' || p_receipt_id::text;
    v_id := public.fn_record_operational_alert(
      'ca-stall-watch', v_key, 'TournamentDayHeld', 'firing', 'critical',
      jsonb_build_object(
        'summary', left(format('%s is held: every table is paused and nothing is dealing. Reason: %s. The engine asks again on its next start; the board shows Needs Attention.',
                               v_label, v_reason), 500),
        'tournament_id', p_tournament_id, 'stage_no', p_stage_no, 'day_no', v_day,
        'reason', p_facts ->> 'reason', 'block_receipt_id', p_receipt_id,
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    RETURN v_id;
  END IF;

  FOR v_key IN
    SELECT e.event_key FROM public.operational_alert_events e
     WHERE e.source = 'ca-stall-watch' AND e.alertname = 'TournamentDayHeld' AND e.status = 'firing'
       AND e.event_key LIKE 'day_held:' || p_tournament_id::text || ':' || p_stage_no::text || ':%'
  LOOP
    v_id := public.fn_record_operational_alert(
      'ca-stall-watch', v_key, 'TournamentDayHeld', 'resolved', 'critical',
      jsonb_build_object('summary', left(format('%s reopened: the engine is asking the bag again.', v_label), 500),
                         'resolved_at', clock_timestamp(), 'unblock_receipt_id', p_receipt_id,
                         'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
  END LOOP;
  RETURN v_id;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.ca_tournament_day_held_signal(text, uuid, uuid, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.ca_tournament_day_held_signal(text, uuid, uuid, integer, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.ca_tournament_day_held_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
BEGIN
  BEGIN
    PERFORM smarter_private.ca_tournament_day_held_signal(NEW.kind, NEW.id, NEW.tournament_id, NEW.stage_no, NEW.facts);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    -- The receipt is the truth; a lost alert never undoes it.
    RAISE WARNING 'ca_tournament_day_held_trigger failed for %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.ca_tournament_day_held_trigger() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tournament_day_held_reaches_the_owner ON public.tournament_stage_transitions;
CREATE TRIGGER tournament_day_held_reaches_the_owner
  AFTER INSERT ON public.tournament_stage_transitions
  FOR EACH ROW WHEN (NEW.kind IN ('blocked', 'unblocked'))
  EXECUTE FUNCTION smarter_private.ca_tournament_day_held_trigger();

-- 2 and 3. The owner page route: the new kind, and Messenger beside the bell.
ALTER TABLE public.ca_owner_page_state DROP CONSTRAINT ca_owner_page_state_kind_check;
ALTER TABLE public.ca_owner_page_state ADD CONSTRAINT ca_owner_page_state_kind_check
  CHECK (kind IN ('dealing', 'restarts', 'money', 'releases', 'daily_window', 'migrations',
                  'cutover_readiness', 'hand_delay', 'domain_renewal', 'certificate_expiry',
                  'hetzner_blocked', 'engine_unreachable', 'stage_held')) NOT VALID;
ALTER TABLE public.ca_owner_page_state VALIDATE CONSTRAINT ca_owner_page_state_kind_check;
INSERT INTO public.ca_owner_page_state (kind) VALUES ('stage_held') ON CONFLICT (kind) DO NOTHING;

-- unqualified-write-ok: public.ca_owner_page_state because the UPDATE named in the
--   replacement text below is the route's own existing statement cut at the anchor; its
--   WHERE kind = v_kind follows unchanged in the production body, so no row-wide write exists.
DO $patch$
DECLARE
  v_kind text := pg_get_functiondef('public.fn_ca_owner_page_kind(text,text,text)'::regprocedure);
  v_page text := pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure);
  c_kind_old constant text := E'THEN ''engine_unreachable''\n  END;';
  c_title_old constant text := E'               WHEN ''engine_unreachable'' THEN ''Engine Unreachable From Outside''\n';
  c_loop_old constant text := E'  END LOOP;\n\n  UPDATE public.ca_owner_page_state\n     SET last_firing_at = v_now, last_paged_at = v_now';
  c_once constant text := 'anchor did not match exactly once';
BEGIN
  IF (length(v_kind) - length(replace(v_kind, c_kind_old, ''))) / length(c_kind_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_owner_page_kind %', c_once;
  END IF;
  IF (length(v_page) - length(replace(v_page, c_title_old, ''))) / length(c_title_old) <> 1
     OR (length(v_page) - length(replace(v_page, c_loop_old, ''))) / length(c_loop_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_a_real_alert_reaches_the_owner %', c_once;
  END IF;
  EXECUTE replace(v_kind, c_kind_old,
    E'THEN ''engine_unreachable''\n'
    || E'    WHEN p_source = ''ca-stall-watch'' AND p_alertname = ''TournamentDayHeld'' AND p_severity = ''critical'' THEN ''stage_held''\n'
    || E'  END;');
  v_page := replace(v_page, c_title_old,
    c_title_old || E'               WHEN ''stage_held'' THEN ''Tournament Day Is Held''\n');
  v_page := replace(v_page, c_loop_old, $loop$  END LOOP;

  -- OWNER_PAGE_REACHES_MESSENGER_20261225 (owner order 2026-12-25: "IF ITS A
  -- CRITICAL ISSUE, IT SHOULD BE SENT TO MY MESSENGER INSIDE OF SMARTER POKER").
  -- The page just sent to the bell also goes to the owner's Messenger, once per
  -- alert row, from the SmarterPokerOfficial sender. A failure here is a
  -- warning and never takes back the bell.
  BEGIN
    PERFORM public.fn_send_message_once(
      smarter_private.reliability_owner_conversation(),
      (SELECT rs.system_sender_id FROM smarter_private.reliability_settings rs WHERE rs.id),
      md5('owner-real-alert:' || NEW.id::text)::uuid,
      left(upper(v_title) || E'\n' || v_summary
           || CASE WHEN v_state.held_since_page > 0
                   THEN format(' %s more of this kind since the last alert.', v_state.held_since_page)
                   ELSE '' END
           || E'\nOpen: https://smarter.poker' || v_action_url, 2000),
      'text',
      jsonb_build_object('kind', 'owner_critical_alert', 'alert_kind', v_kind, 'alert', NEW.alertname,
                         'inbox_id', NEW.id, 'action_url', v_action_url));
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % did not reach Messenger: %', NEW.id, SQLERRM;
  END;

  UPDATE public.ca_owner_page_state
     SET last_firing_at = v_now, last_paged_at = v_now$loop$);
  EXECUTE v_page;
END
$patch$;

-- 4. The daily email.
DO $digest$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
  c_anchor constant text := E'  -- Failed production verification checks (2026-12-17): first in Needs Your Attention.\n';
BEGIN
  IF (length(v_def) - length(replace(v_def, c_anchor, ''))) / length(c_anchor) <> 1 THEN
    RAISE EXCEPTION 'day-held-20261225: the place to add the rule is not there once';
  END IF;
  EXECUTE replace(v_def, c_anchor, $new$  -- Held tournament days (TOURNAMENT_DAY_HELD_20261225, owner order 2026-12-25). A
  -- multi-day day whose bag was refused holds every table; the owner reads it here
  -- while it is still held, or once if it was held during the day and reopened.
  SELECT jsonb_agg(to_jsonb(x) ORDER BY x.still_held DESC, x.held_since) AS held INTO r
    FROM (SELECT DISTINCT ON (b.tournament_id, b.stage_no)
                 b.tournament_id, coalesce(nullif(btrim(t.name), ''), 'A tournament') AS name,
                 b.stage_no, coalesce(st.day_no, b.stage_no) AS day_no,
                 initcap(replace(coalesce(b.facts ->> 'reason', 'unknown'), '_', ' ')) AS reason,
                 b.created_at AS held_since, st.state = 'blocked' AS still_held
            FROM public.tournament_stage_transitions b
            JOIN public.tournament_stages st ON st.tournament_id = b.tournament_id AND st.stage_no = b.stage_no
            LEFT JOIN public.tournaments t ON t.id = b.tournament_id
           WHERE b.kind = 'blocked' AND b.created_at < e
             AND (st.state = 'blocked' OR b.created_at >= s)
           ORDER BY b.tournament_id, b.stage_no, b.created_at DESC, b.id DESC
           LIMIT 20) x;
  IF r.held IS NOT NULL THEN
    a := jsonb_build_array(jsonb_build_object('rule', 'tournament_day_held',
      'severity', CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(r.held) h WHERE (h ->> 'still_held')::boolean) THEN 'critical' ELSE 'warning' END,
      'title', format('%s: %s',
                      CASE WHEN jsonb_array_length(r.held) = 1 THEN '1 tournament day was held' ELSE jsonb_array_length(r.held) || ' tournament days were held' END,
                      (SELECT string_agg(format('%s Day %s (%s, %s)', h ->> 'name', h ->> 'day_no', h ->> 'reason',
                                                CASE WHEN (h ->> 'still_held')::boolean THEN 'still held, nothing is dealing' ELSE 'reopened' END),
                                         '; ' ORDER BY o)
                         FROM jsonb_array_elements(r.held) WITH ORDINALITY AS f(h, o))),
      'detail', jsonb_build_object('held', r.held))) || a;
  END IF;

$new$ || c_anchor);
END
$digest$;

-- 5. Classes.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class, default_severity, escalate_immediately, is_incident, note)
SELECT 150, '%', v.name, '%', 'tournament_lifecycle', v.sev, false, true, v.note
  FROM (VALUES
    ('TournamentDayHeld', 'critical', 'smarter_private.ca_tournament_day_held_signal: a multi-day day is held (20261225165344)'),
    ('DailyDigest.tournament_day_held', 'warning', 'fn_sp_digest_attention: a tournament day was held (20261225165344)')) v(name, sev, note)
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes c
                    WHERE c.source_pattern = '%' AND c.alertname_pattern = v.name AND c.severity_pattern = '%');

-- @probe-for: smarter_private.ca_tournament_day_held_signal
-- @probe-exempt: smarter_private.ca_tournament_day_held_trigger trigger function on tournament_stage_transitions, not callable directly; the probe below drives the signal it calls, and the stage harness drives the trigger through the stage RPCs
-- @probe-for: public.fn_ca_owner_page_kind
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function on operational_alert_events, not callable directly; the probe below drives it with a synthetic held day and checks the bell and Messenger it writes
-- A held day, replayed on a synthetic event: the block raises one critical
-- TournamentDayHeld, the owner is paged on the bell and in Messenger (where
-- this copy has an owner), a second block of the same day adds an alert but
-- no second page inside the episode, and the reopen resolves both. Everything
-- unwinds.
DO $probe$
DECLARE
  c_t constant uuid := '00000000-0000-4000-8000-0000000d4e1d';
  c_b1 constant uuid := '00000000-0000-4000-8000-0000000d4e11';
  c_b2 constant uuid := '00000000-0000-4000-8000-0000000d4e12';
  c_u constant uuid := '00000000-0000-4000-8000-0000000d4e13';
  v_id bigint;
  v_id2 bigint;
  v_owner uuid;
  v_conv uuid;
  v_text text;
BEGIN
  IF public.fn_ca_owner_page_kind('ca-stall-watch', 'TournamentDayHeld', 'critical') IS DISTINCT FROM 'stage_held'
     OR public.fn_ca_owner_page_kind('ca-stall-watch', 'TournamentDayHeld', 'warning') IS NOT NULL
     OR public.fn_ca_owner_page_kind('hetzner-network-watch', 'EngineUnreachableFromOutside', 'critical') IS DISTINCT FROM 'engine_unreachable'
     OR public.fn_ca_owner_page_kind('alertmanager', 'TlsCertificateExpiresWithin7Days', 'critical') IS DISTINCT FROM 'certificate_expiry' THEN
    RAISE EXCEPTION 'fn_ca_owner_page_kind does not map the held day alone';
  END IF;

  UPDATE public.ca_owner_page_state
     SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0, held_since_page = 0
   WHERE kind = 'stage_held';
  SELECT r.user_id INTO v_owner FROM public.ca_incident_recipients r
   WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL LIMIT 1;
  SELECT rs.conversation_id INTO v_conv FROM smarter_private.reliability_settings rs WHERE rs.id;

  v_id := smarter_private.ca_tournament_day_held_signal('blocked', c_b1, c_t, 2, '{"reason":"stack_invalid"}');
  SELECT payload ->> 'summary' INTO v_text FROM public.operational_alert_events
   WHERE id = v_id AND source = 'ca-stall-watch' AND alertname = 'TournamentDayHeld'
     AND status = 'firing' AND severity = 'critical';
  IF v_text IS DISTINCT FROM 'A tournament - Day 2 is held: every table is paused and nothing is dealing. Reason: Stack Invalid. The engine asks again on its next start; the board shows Needs Attention.' THEN
    RAISE EXCEPTION 'a block did not raise the named alert: %', v_text;
  END IF;
  IF v_owner IS NOT NULL THEN
    IF (SELECT count(*) FROM public.notifications
         WHERE user_id = v_owner AND created_at >= now() AND title = 'Tournament Day Is Held') <> 1 THEN
      RAISE EXCEPTION 'a held day did not page the owner on the bell once';
    END IF;
    IF v_conv IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.social_messages m
          WHERE m.request_id = md5('owner-real-alert:' || v_id::text)::uuid
            AND strpos(m.content, 'TOURNAMENT DAY IS HELD') = 1
            AND strpos(m.content, 'Open: https://smarter.poker/hub/club-arena/tournaments/' || c_t::text) > 0) THEN
      RAISE EXCEPTION 'a held day did not reach the owner''s Messenger';
    END IF;
  END IF;

  v_id2 := smarter_private.ca_tournament_day_held_signal('blocked', c_b2, c_t, 2, '{"reason":"roster_mismatch"}');
  IF v_id2 IS NULL OR v_id2 = v_id THEN
    RAISE EXCEPTION 'a second block of the day did not raise its own alert';
  END IF;
  IF v_owner IS NOT NULL AND (SELECT count(*) FROM public.notifications
       WHERE user_id = v_owner AND created_at >= now() AND title = 'Tournament Day Is Held') <> 1 THEN
    RAISE EXCEPTION 'a second block inside the episode paged again';
  END IF;

  PERFORM smarter_private.ca_tournament_day_held_signal('unblocked', c_u, c_t, 2, '{"reason":"roster_mismatch"}');
  IF (SELECT count(*) FROM public.operational_alert_events WHERE id IN (v_id, v_id2) AND status = 'resolved') <> 2 THEN
    RAISE EXCEPTION 'the reopen did not resolve the held day';
  END IF;
  IF smarter_private.ca_tournament_day_held_signal('seal', c_u, c_t, 2, '{}') IS NOT NULL THEN
    RAISE EXCEPTION 'a receipt other than blocked or unblocked raised something';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_sp_digest_attention
-- The daily email still answers, and a day with no held stage says nothing of one.
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_sp_digest_attention('2020-01-06'::date, '{}'::jsonb);
  IF jsonb_typeof(v_res) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'day-held-20261225: the digest no longer answers a list: %', left(v_res::text, 200);
  END IF;
  IF v_res::text LIKE '%tournament_day_held%' THEN
    RAISE EXCEPTION 'day-held-20261225: a day with no held stage reported one';
  END IF;
  IF position('max_degraded_run' IN pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) = 0
     OR position('ONE_PERSON_ONE_FAULT_20261225' IN pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'day-held-20261225: an earlier digest rule was lost';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The images this change leaves installed (read on a rehearsed copy of
-- production's schema, draft run 51823992582).
DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_owner_page_kind(text,text,text)', 'aceab77430adeaecfd1cb423fcb85b2b', 'c1f8b5fb8b2bfb0f58b3a2ec507047ac'),
    ('public.fn_ca_a_real_alert_reaches_the_owner()', '2e0699481d6e7599e7be8fa6294fd095', '81ff25ad9fdfe8ea86e5374859fe50c9'),
    ('public.fn_sp_digest_attention(date,jsonb)', 'c87d2b283aead0ebf627c30163cd7464', 'ab08f784e409b3697e7688529c3ef300')
  ) AS installed(signature, pre, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'day-held-20261225: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
