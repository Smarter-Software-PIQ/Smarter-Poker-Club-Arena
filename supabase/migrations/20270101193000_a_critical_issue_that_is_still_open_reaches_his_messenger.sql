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
--   Not a daily check that failed once without finding anything (it could not run); it is
--     told when it fails again. Not a job whose failure no player or room can notice, until
--     it has failed for a week. Both stay critical alerts for the agents.
--   Not a problem in a Club Commander room that is not active and has Club Commander switched
--     off. A room that cannot be read is a real room.
--   One that was not told and is still a problem is told later, without a new alert.
-- One problem is one line: Facebook sign-in, or one Monday close, however many alerts.
-- Every line says what stopped working, in words, and since when. No job address, no
--   error body, no alert name.
-- One message a day from 8 AM, one push, at most six lines and "And N more.", as before.
-- A morning with nothing to tell is recorded too, so that the first issue later that day
--   waits for the next morning. Before this it was sent at once (1:11 PM on December 30,
--   8:46 PM on December 26).
-- WHAT GOES AT ONCE is not this message and does not change: money the door has confirmed
--   (ca_drift_incidents), and the kinds named in public.fn_ca_owner_page_kind (games or
--   tables that stopped, an engine that is down or unreachable, a frozen tournament,
--   settlement blocked, a missed update, a domain or certificate about to expire).
--
-- Nothing old is sent when this installs: it touches no waiting row.
--
-- @replaces-md5: smarter_private.reliability_owner_hears(uuid)=67ea324786cb5b0d2bce09c606737f96
-- @replaces-md5: smarter_private.reliability_owner_money_summary(timestamp with time zone)=a2f7e23716b1cff19e3505283a8cadf8
-- @live-proof: md5(pg_get_functiondef('smarter_private.reliability_owner_hears(uuid)'::regprocedure)) = 'c97edf6d6e78549c604822d31c392495'
-- @live-proof: md5(pg_get_functiondef('smarter_private.reliability_owner_money_summary(timestamp with time zone)'::regprocedure)) = '3e257012c7802f01251a3192c632868b'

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

-- What a critical alert means, in his words.
--   key   alerts with the same key are one problem and one line
--   what  the sentence, or NULL when the money line already says it
--   tell  false while it is only for the agents
-- NULL for an alert it does not know: that one is told, with the money line.
CREATE OR REPLACE FUNCTION smarter_private.owner_plain_issue(p_incident_id uuid, p_now timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  i smarter_private.reliability_incidents;
  v_name text;
  v_job text;
  v_payload jsonb := '{}'::jsonb;
  v_msg text;
  v_key text;
  v_what text;
  v_tell boolean := true;
  v_found boolean;
  v_week timestamp;
  w record;
  f record;
BEGIN
  SELECT * INTO i FROM smarter_private.reliability_incidents x WHERE x.id = p_incident_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_name := regexp_replace(coalesce(i.alertname, ''), '^((drift_incident|financial_alerts|financial_incident):)+', '');
  v_job := coalesce(i.scope ->> 'jobname', i.latest_evidence #>> '{labels,jobname}');
  IF i.latest_evidence ->> 'inbox_event_id' ~ '^[0-9]+$' THEN
    SELECT coalesce(o.payload, '{}'::jsonb) INTO v_payload FROM public.operational_alert_events o
     WHERE o.id = (i.latest_evidence ->> 'inbox_event_id')::bigint;
  END IF;
  v_msg := coalesce(v_payload ->> 'message', v_payload ->> 'summary', i.latest_evidence ->> 'summary', '');

  IF v_name = 'MetaOAuthCanaryFailed' OR v_job = '/api/cron/meta-oauth-canary' THEN
    v_key := 'facebook-sign-in';
    SELECT CASE WHEN count(*) = 0 OR bool_or(x ~ '^(auth_authorize_|wrong_meta_app_id|missing_expected_scopes|meta_)')
                  THEN 'Signing in with Facebook may not be working'
                WHEN bool_or(x ~ '_callback_')
                  THEN 'Facebook cannot tell us when a player removes our app or asks for their data to be deleted. Signing in with Facebook still works'
                ELSE 'Something Facebook reads on our site is missing or wrong. Signing in with Facebook still works' END
      INTO v_what
      FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(v_payload -> 'failures') = 'array' THEN v_payload -> 'failures' ELSE '[]'::jsonb END) x;

  ELSIF v_name IN ('MondayCloseBlockerFoundEarly', 'WeeklyPayoutNotReadyHalfHourBefore', 'weekly_club_accounting', 'union_accounting_scheduler', 'weekly-close:not_running')
     OR (v_name = 'fn_union_treasury_selftest' AND EXISTS (SELECT 1 FROM public.financial_alerts a
           WHERE a.id::text = i.latest_evidence ->> 'financial_alert_id' AND a.context ->> 'check' = 'lapsed_week_unclosed')) THEN
    -- The week closes at 2 AM on Monday; what is found on the Saturday or Sunday before is that week's.
    v_week := date_trunc('week', (i.opened_at AT TIME ZONE 'America/Chicago') + interval '2 days');
    v_key := 'monday-close:' || v_week::date;
    v_what := CASE WHEN coalesce(p_now, clock_timestamp()) AT TIME ZONE 'America/Chicago' < v_week + interval '2 hours'
      THEN 'Something is in the way of Monday''s close. If it is not repaired by then, the week''s square-ups and payouts will wait'
      ELSE 'Monday''s close has not finished, so the week''s square-ups and payouts are waiting' END;

  ELSIF i.source = 'openclaw' THEN
    v_key := 'job:' || coalesce(v_job, i.id::text);
    -- theirs: a player, a room or the business notices. once_a_day: one failure is one missed check.
    SELECT * INTO w FROM (VALUES
      ('/api/internal/login-bridge-probe', 'Staff may not be able to sign in to Club Commander', true, false),
      ('/api/internal/commander-floor-call-alerts', 'Urgent floor calls in Club Commander may not be reaching staff phones', true, false),
      ('/api/internal/commander-tournament-watch-live', 'A tournament running in a Club Commander room has a problem', true, false),
      ('/api/internal/commander-tournament-watch-money', 'A finished Club Commander tournament does not balance', true, true),
      ('/api/internal/commander-cashier-probe', 'The Club Commander cashier may not be able to register or refund players', true, false),
      ('/api/internal/commander-cage-reconciliation', 'The nightly check of Club Commander cash drawers is failing', true, true),
      ('/api/internal/commander-credential-expiry-watch', 'The check that Club Commander''s outside logins still work is failing', true, true),
      ('/api/internal/commander-tournament-alerts', 'Tournament reminders from Club Commander may not be going out', true, false),
      ('/api/internal/commander-telemetry-retention', 'Old Club Commander activity records are not being cleared. No player or room notices this', false, true),
      ('/api/internal/commander-member-messages', 'Old Club Commander messages are not being cleared. No player or room notices this', false, false),
      ('/api/internal/commander-sandbox-canary', 'The weekly rehearsal of a new Club Commander room is failing. No real room is affected', false, true),
      ('/api/internal/pnm-integrity-refresh', 'The Poker Near Me room list is not being refreshed', true, false),
      ('/api/internal/scheduled-github-check?check=production-integrity', 'Our hourly checks of the live site are not starting. No player notices this', false, false),
      ('/api/internal/scheduled-github-check?check=schema-integrity', 'Our hourly security checks are not starting. No player notices this', false, false),
      ('/api/internal/scheduled-github-check?check=estate-integrity', 'Our checks of the servers are not starting. No player notices this', false, false),
      ('/api/cron/video-library-scraper', 'No new videos are being added to the Video Library', true, false),
      ('/api/cron/video-library-reels', 'New Video Library videos are not reaching the Reels feed', true, false),
      ('/api/cron/video-reel-candidates', 'New clips for the Reels feed are not being found', true, false),
      ('/api/cron/video-native-studio', 'New Reels are not being made', true, false),
      ('/api/cron/horse-video-reels', 'New video posts for the Reels feed are not being published', true, false),
      ('/api/cron/scrape-poker-clips', 'New poker clips are not being collected', true, false),
      ('/api/cron/content-supply-watchdog', 'The check that new posts and videos keep arriving is failing. No player notices this', false, false),
      ('/api/cron/phase6-content', 'New posts for the feed are not being written', true, false),
      ('/api/cron/training-cache-drift-audit', 'The nightly check of the Training answers is failing. No player notices this', false, false),
      ('/api/cron/table-socket-probe', 'Players may not be able to open a table in Club Arena', true, false),
      ('/api/cron/trivia-nightly-tournament', 'The nightly Trivia tournament is not running properly', true, false),
      ('/api/cron/signup-welcome-back', 'New players are not being sent their 25 chips', true, false),
      ('/api/cron/seo-indexnow', 'New pages are not being sent to the search engines', true, false),
      ('/api/cron/live-reminders?mode=growth-events', 'Follow-up messages to player leads are not going out', true, false),
      ('/api/cron/live-reminders?mode=growth-harvester', 'New player leads are not being collected', true, false),
      ('/api/cron/live-reminders?mode=growth-morning-playbook', 'The morning outreach list was not made', true, true)
    ) AS known(job, what, theirs, once_a_day) WHERE known.job = v_job;
    IF NOT FOUND THEN
      v_what := 'A background job on the site keeps failing, and what it means for players is not known yet';
    ELSE
      v_what := w.what;
      -- The check ran and found something, which is not the same as a check that could not run.
      v_found := v_msg ~ '"problems":\[\{' OR (v_msg ~ '"failure_code":"' AND v_msg !~ '"failure_code":"[A-Z_]*(UNREADABLE|UNAVAILABLE)');
      v_tell := CASE
        WHEN NOT w.theirs THEN i.last_firing_at >= i.opened_at + interval '7 days'
        WHEN w.once_a_day THEN v_found OR v_msg ~ ' ([2-9]|[0-9]{2,})x in a row' OR i.last_firing_at >= i.opened_at + interval '20 hours'
        ELSE true END;
      IF v_found AND v_job = '/api/internal/commander-cage-reconciliation' THEN
        v_what := 'Two Club Commander screens disagree about the money in a cash drawer';
      END IF;
      -- A room that is not active and has Club Commander switched off has no players: what
      -- is wrong there is for the agents. Read from the room itself. One that cannot be read
      -- is a real room, and a real room is named before any other.
      IF v_found THEN
        SELECT p.value ->> 'name' AS event, p.value ->> 'detail' AS detail, v.name AS room,
               COALESCE(NOT v.is_active AND NOT v.commander_enabled, false) AS closed INTO f
          FROM (SELECT c.result FROM public.cron_execution_log c
                 WHERE c.job_name = CASE WHEN v_job LIKE '/api/internal/commander-tournament-watch-%'
                                         THEN '/commander/internal/tournament-watch/' || substring(v_job FROM '[a-z]+$')
                                         WHEN v_job = '/api/internal/commander-cage-reconciliation' THEN '/commander/internal/cage-reconciliation' END
                   AND c.status = 'error' AND c.started_at BETWEEN i.opened_at - interval '6 hours' AND coalesce(p_now, clock_timestamp())
                 ORDER BY c.started_at DESC LIMIT 1) run
          CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(run.result -> 'problems') = 'array' THEN run.result -> 'problems' ELSE '[]'::jsonb END
                                               || CASE WHEN jsonb_typeof(run.result -> 'findings') = 'array' THEN run.result -> 'findings' ELSE '[]'::jsonb END)
                     WITH ORDINALITY AS p(value, n)
          LEFT JOIN public.poker_venues v ON v.id::text = p.value ->> 'venue_id'
         ORDER BY COALESCE(NOT v.is_active AND NOT v.commander_enabled, false), p.n LIMIT 1;
        v_tell := v_tell AND NOT COALESCE(f.closed, false);
        IF f.event IS NOT NULL AND f.detail IS NOT NULL THEN
          v_what := format('%s. %s at %s: %s', v_what, f.event, coalesce(f.room, 'a room'), lower(rtrim(f.detail, '. ')));
        ELSIF f.room IS NOT NULL THEN
          v_what := v_what || ' at ' || f.room;
        END IF;
      END IF;
    END IF;

  ELSIF v_name = 'OpenClawFleetLongSilence' THEN
    v_what := 'One of the site''s background jobs has not finished for more than a day';
  ELSIF v_name = 'VercelDeploymentFailed' THEN
    v_what := 'The newest website update did not publish. The site is still running the version before it';
  ELSIF v_name = 'CredentialNeedsRenewal' THEN
    v_what := CASE WHEN v_payload ->> 'provider' = 'printful'
      THEN 'Merch Store orders cannot reach the printer, because our Printful login stopped working'
      ELSE format('Our %s login stopped working', coalesce(initcap(v_payload ->> 'provider'), 'outside')) END;
  ELSIF v_name = 'SignupFunnelHealth' THEN
    v_what := nullif(split_part(v_msg, ':', 1), '');
  ELSIF v_name = 'ProviderAccountChange' THEN
    v_what := CASE WHEN v_payload ->> 'kind' IN ('ruleset', 'branch-protection')
      THEN 'The rules that protect our code changed, and the change was not one our agents'' account is known to make'
      ELSE 'A setting on one of our accounts changed: ' || v_msg END;
  ELSIF v_name = 'ProviderAccountEvent' THEN
    v_what := 'Someone used one of our accounts for something sensitive: ' || v_msg;
  ELSIF v_name = 'FeeReconciler.exhausted' THEN
    SELECT a.message INTO v_msg FROM public.financial_alerts a WHERE a.id::text = i.latest_evidence ->> 'financial_alert_id';
    v_what := CASE WHEN v_msg ~ 'bbj_payout' THEN 'A jackpot payout has not reached its player' ELSE 'A payment has not reached where it was going' END
      || coalesce(' after ' || substring(v_msg FROM 'after ([0-9]+) attempts') || ' tries', '');
  ELSE
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('key', v_key, 'what', v_what, 'tell', v_tell);
EXCEPTION WHEN OTHERS THEN
  -- An alert this cannot read is told.
  RAISE WARNING 'owner_plain_issue could not read %: %', p_incident_id, SQLERRM;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.owner_plain_issue(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

-- One line of the message: what stopped working, and since when.
CREATE OR REPLACE FUNCTION smarter_private.owner_issue_line(p_incident_id uuid, p_now timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_line text := smarter_private.ca_owner_money_incident_line(p_incident_id);
  v_tail text := coalesce(substring(v_line FROM ' First seen [A-Z][a-z]{2} [0-9].*$'), '');
  v_what text := smarter_private.owner_plain_issue(p_incident_id, p_now) ->> 'what';
  v_name text;
BEGIN
  IF v_line IS NULL THEN RETURN NULL; END IF;
  IF v_what IS NULL THEN
    v_what := left(v_line, length(v_line) - length(v_tail));
    -- An alert name or the body of an error is not a sentence. Its name, in words, is the least it can say.
    IF v_what ~ '[{}<>]|/api/|HTTP [0-9]{3}|\mfn_|^[A-Za-z]*[a-z][A-Z][A-Za-z]*([ .]|$)|[\U0001F000-\U0001FAFF\u2600-\u27BF]' THEN
      SELECT i.alertname INTO v_name FROM smarter_private.reliability_incidents i WHERE i.id = p_incident_id;
      v_name := lower(regexp_replace(regexp_replace(regexp_replace(v_name, '^.*:', ''), '([a-z])([A-Z])', '\1 \2', 'g'), '[^A-Za-z0-9]+', ' ', 'g'));
      v_what := 'An agent needs to look at this: ' || v_name;
    END IF;
  END IF;
  RETURN rtrim(smarter_private.reliability_one_line(v_what, 290 - length(v_tail)), '. ') || '.' || v_tail;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.owner_issue_line(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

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
       AND coalesce((smarter_private.owner_plain_issue(i.id) ->> 'tell')::boolean, true)
      FROM smarter_private.reliability_incidents i
     WHERE i.id = p_incident_id), false)
$function$;
REVOKE ALL ON FUNCTION smarter_private.reliability_owner_hears(uuid) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION smarter_private.reliability_owner_hears(uuid) IS
  'What the one daily Messenger message lists (owner order 2026-12-25, migration 20270101193000): a critical, non-drill alert of any class that is still a problem, and not one the money door or owner_plain_issue keeps for the agents.';

CREATE OR REPLACE FUNCTION smarter_private.reliability_owner_money_summary(p_now timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  c_send_from CONSTANT time := time '08:00';
  c_listed CONSTANT integer := 6;
  -- Older alerts that nobody was told about stay with the agents; he gets no old news.
  c_untold_from CONSTANT timestamptz := '2027-01-02 00:00:00-06';
  v_local timestamp := coalesce(p_now, clock_timestamp()) AT TIME ZONE 'America/Chicago';
  v_day date := v_local::date;
  s smarter_private.reliability_settings;
  v_ids bigint[];
  v_incidents uuid[];
  v_members uuid[];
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
  v_ids := coalesce(v_ids, '{}');
  SELECT array_agg(x.incident_id ORDER BY x.since, x.incident_id) FILTER (WHERE x.n = 1), array_agg(x.incident_id)
    INTO v_incidents, v_members
    FROM (SELECT x0.incident_id, min(x0.opened_at) OVER (PARTITION BY x0.problem_key) AS since,
                 row_number() OVER (PARTITION BY x0.problem_key
                   ORDER BY x0.is_notif_mirror, x0.is_job, x0.is_wrapper, x0.opened_at, x0.incident_id) AS n
            FROM (SELECT i.id AS incident_id,
                         i.opened_at,
                         i.source = 'openclaw' AS is_job,
                         CASE
                           WHEN p.key IS NOT NULL THEN p.key
                           WHEN nullif(btrim(i.latest_evidence->>'financial_alert_id'), '') IS NOT NULL
                             THEN 'fa:' || lower(btrim(i.latest_evidence->>'financial_alert_id'))
                           WHEN nullif(btrim(i.latest_evidence->>'drift_incident_id'), '') IS NOT NULL
                             THEN 'di:' || lower(btrim(i.latest_evidence->>'drift_incident_id'))
                           WHEN nullif(to_jsonb(i)->>'related_incident_id', '') IS NOT NULL
                             THEN 'inc:' || lower(to_jsonb(i)->>'related_incident_id')
                           ELSE 'inc:' || i.id::text
                         END
                         -- A single drift mirror can represent two delayed tables.
                         || CASE WHEN i.group_key = 'money_integrity|fn_ca_post_commit_lag_watch'
                            THEN ':table:' || coalesce(nullif(i.scope->>'table_id', ''),
                                     nullif(i.latest_evidence#>>'{labels,table_id}', ''), i.id::text)
                            ELSE '' END AS problem_key,
                         (coalesce(to_jsonb(i)->>'source', '') IN ('owner-operational-notifications', 'owner-operational-push')) AS is_notif_mirror,
                         (nullif(to_jsonb(i)->>'related_incident_id', '') IS NOT NULL) AS is_wrapper
                    FROM smarter_private.reliability_incidents i
                    CROSS JOIN LATERAL (SELECT smarter_private.owner_plain_issue(i.id, p_now) ->> 'key' AS key) p
                   WHERE i.severity = 'critical' AND i.status NOT IN ('recovered', 'closed', 'verifying')
                     AND (EXISTS (SELECT 1 FROM smarter_private.reliability_notification_incidents ni
                                   WHERE ni.incident_id = i.id AND ni.notification_id = ANY (v_ids))
                          -- Kept for the agents when it was raised, and his now.
                          OR (i.opened_at >= c_untold_from
                              AND NOT EXISTS (SELECT 1 FROM smarter_private.reliability_owner_money_summaries m
                                               WHERE i.id = ANY (m.incident_ids) AND m.created_at >= i.opened_at)))
                     AND smarter_private.reliability_owner_hears(i.id)) x0) x;
  IF v_incidents IS NULL THEN
    UPDATE smarter_private.reliability_notifications
       SET state = 'suppressed_observe',
           last_error = 'owner_hears: no longer a critical issue the owner hears about (20270101193000)'
     WHERE id = ANY (v_ids);
    -- This morning is done: what comes later today waits for the next one.
    INSERT INTO smarter_private.reliability_owner_money_summaries (summary_date, notification_ids, incident_ids, body, created_at)
    VALUES (v_day, v_ids, '{}', 'Nothing was still wrong. No message was sent.', coalesce(p_now, clock_timestamp()))
    ON CONFLICT (summary_date) DO NOTHING;
    RETURN jsonb_build_object('sent', 0, 'reason', 'nothing still critical', 'suppressed', cardinality(v_ids), 'summary_date', v_day);
  END IF;
  v_count := cardinality(v_incidents);
  SELECT string_agg('- ' || smarter_private.owner_issue_line(k.id, p_now), E'\n' ORDER BY k.ord)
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
    INSERT INTO smarter_private.reliability_owner_money_summaries (summary_date, notification_ids, incident_ids, body, created_at)
    VALUES (v_day, v_ids, v_members, v_body, coalesce(p_now, clock_timestamp()))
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
    FROM unnest(v_members) AS k(id);
  RETURN jsonb_build_object('sent', 1, 'summary_date', v_day, 'message_id', v_msg, 'incidents', v_count,
                            'notifications', cardinality(v_ids), 'push_state', v_push_state);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.reliability_owner_money_summary(timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.ca_money_finding_is_held
-- @probe-for: smarter_private.owner_plain_issue
-- @probe-for: smarter_private.owner_issue_line
-- @probe-for: smarter_private.reliability_owner_hears
-- @probe-for: smarter_private.reliability_owner_money_summary
DO $probe$
DECLARE
  v_held boolean;
  v_hears boolean;
  v_early jsonb;
  v_plain jsonb;
  v_line text;
BEGIN
  v_held := smarter_private.ca_money_finding_is_held(gen_random_uuid());
  v_hears := smarter_private.reliability_owner_hears(gen_random_uuid());
  v_plain := smarter_private.owner_plain_issue(gen_random_uuid(), now());
  v_line := smarter_private.owner_issue_line(gen_random_uuid(), now());
  -- 3 AM: before its time it reads the clock and nothing else.
  v_early := smarter_private.reliability_owner_money_summary('2026-01-05 09:00:00+00');
  IF v_held OR v_hears OR v_plain IS NOT NULL OR v_line IS NOT NULL OR v_early ->> 'reason' IS DISTINCT FROM 'before 08:00 America/Chicago' THEN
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
    ('smarter_private.reliability_owner_hears(uuid)', 'c97edf6d6e78549c604822d31c392495'),
    ('smarter_private.reliability_owner_money_summary(timestamp with time zone)', '3e257012c7802f01251a3192c632868b')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'A_CRITICAL_ISSUE_STILL_OPEN_20270101: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
