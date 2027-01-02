-- 20270101213000_a_closed_door_goes_at_once.sql
--
-- WHAT KEEPS PEOPLE OUT GOES TO HIM AT ONCE (2027-01-01).
-- WHAT WAS TRUE. Three alerts mean that people cannot get in: the check that signs in with
-- Facebook, the one that opens a table and the one that signs in to Club Commander. None
-- reached him: fn_ca_owner_page_kind knew none of them, and the "page" of the Open Claw
-- dispatcher has been a row in the operational inbox since its text messages ended.
--
-- NOW they take the page path that stopped games take. Every Open Claw alert has one name,
-- so the queue adds the job to it (ca_owner_page_name); the alert row keeps its name.
--   Opening a table: raised after three failures in a row, five minutes apart. Two would
--     fire on every engine break.
--   Club Commander: raised after two failures in a row, an hour apart.
--   Facebook: only when signing in itself failed, and failed twice in the same run
--     (failures_in_a_row, from World Hub). The two callbacks are not signing in.
-- One message per episode: the dispatcher repeats an episode on the same row, and the queue
-- takes a row once. Each door has its own limit. Nothing says it is over.
-- Like every new name each is first tried in silence for 24 hours. A trial used to begin with
--   the first alert, so the first closed door would have been kept from him; these three begin
--   theirs when this file installs.
--
-- @replaces-md5: public.fn_ca_owner_page_kind(text,text,text)=126a136b9764453b5a352d64c68515e1
-- @replaces-md5: smarter_private.ca_owner_page_enqueue()=7a846672dcf9d76479096d13db675dc9
-- @replaces-md5: smarter_private.ca_owner_pages_find_unqueued()=7ece4c1786df0ec7bb9d5a0606bce964
-- @replaces-md5: public.fn_ca_a_real_alert_reaches_the_owner()=8dd9348482d9c059f3d9b7b3e83a27fb
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_owner_page_kind(text,text,text)'::regprocedure)) = '16ae4bb88aa4348e06f00040d7c12f84'
-- @live-proof: (SELECT count(*) FROM smarter_private.ca_owner_alert_trials t WHERE t.kind = 'locked_out') = 3
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_page_enqueue()'::regprocedure)) = 'd80db1e2ec232752e711253d205d7633'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_pages_find_unqueued()'::regprocedure)) = '159eb9612f501252ea501f593728a789'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) = '186efc1b91136f8d0baafec1d3373459'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_owner_page_kind(text,text,text)', '126a136b9764453b5a352d64c68515e1'),
    ('smarter_private.ca_owner_page_enqueue()', '7a846672dcf9d76479096d13db675dc9'),
    ('smarter_private.ca_owner_pages_find_unqueued()', '7ece4c1786df0ec7bb9d5a0606bce964'),
    ('public.fn_ca_a_real_alert_reaches_the_owner()', '8dd9348482d9c059f3d9b7b3e83a27fb')
  ) AS installed(signature, pre) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pre THEN
      RAISE EXCEPTION 'A_CLOSED_DOOR_GOES_AT_ONCE_20270101: pre-image drift on %', r.signature;
    END IF;
  END LOOP;
END
$pre$;

-- The name an alert has on its way to him, and the sentence he gets with it.
-- NULL summary: the alert keeps its own name and its own words.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_page_name(p_source text, p_alertname text, p_payload jsonb)
 RETURNS TABLE(alertname text, summary text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT COALESCE(p_alertname || ':' || d.door, p_alertname), d.summary
    FROM (SELECT 1) one
    LEFT JOIN (VALUES
      ('/api/cron/table-socket-probe', 'Our check could not open a table in Club Arena three times in a row, five minutes apart. Players may not be able to either.'),
      ('/api/internal/login-bridge-probe', 'Our check could not sign in to Club Commander twice in a row, an hour apart. Room staff may not be able to either.'),
      ('sign-in', 'Our check could not sign in with Facebook twice in a row. Players who use Facebook may not be able to get in.')
    ) AS d(door, summary) ON d.door = CASE
      WHEN p_source = 'openclaw' AND p_alertname = 'OpenClawOperationalAlert' THEN p_payload ->> 'jobname'
      WHEN p_source = 'meta-oauth-canary' AND p_alertname = 'MetaOAuthCanaryFailed' AND p_payload ->> 'failures_in_a_row' ~ '^([2-9]|[1-9][0-9]+)$'
           AND jsonb_path_exists(p_payload, '$.failures[*] ? (@ like_regex "^(auth_authorize_|wrong_meta_app_id|missing_expected_scopes|meta_)")')
        THEN 'sign-in' END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_page_name(text, text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_ca_owner_page_kind(p_source text, p_alertname text, p_severity text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE
    WHEN p_source = 'ca-stall-watch' AND p_alertname = 'TableStoppedDealing' AND p_severity = 'critical' THEN 'dealing'
    WHEN p_source = 'ca-stall-watch' AND p_alertname = 'TournamentStopNotSettled' AND p_severity = 'critical' THEN 'money'
    WHEN p_source = 'alertmanager' AND p_alertname IN ('SLOTableHasStalled', 'SLOHandsAreNotBeingDealt', 'EngineHandsStopped',
           'EngineLivenessDead', 'EngineDown', 'EngineScrapeDown', 'EngineDiscoveryStalled', 'EngineFleetThroughputCollapsed', 'MttPlayStopped',
           'MttFleetNotDealing', 'TournamentNeverStarted', 'TournamentFleetUnserved', 'PokerTournamentTableNeverStarted') THEN 'dealing'
    WHEN (p_source = 'engine-alerts-backfill' AND p_alertname = 'ClubArenaEngineKillStorm' AND p_severity = 'critical')
      OR (p_source = 'alertmanager' AND p_alertname IN ('EngineRestartedOutsideTheBreak', 'TablesAreReloadingThemselves')) THEN 'restarts'
    WHEN (p_source = 'owner-operational-notifications' AND p_severity = 'critical'
          AND (p_alertname LIKE 'financial\_incident:%' OR p_alertname LIKE 'guarantee\_bank\_short:%'))
      OR (p_source = 'alertmanager' AND p_alertname IN ('UndeclaredTriggerOnAMoneyTable', 'TournamentCompletedUnpaid', 'SpinPrizeUnpaid')) THEN 'money'
    WHEN p_source = 'engine-cutover-watch' AND p_alertname = 'EngineCutoverMissed' AND p_severity = 'critical' THEN 'releases'
    WHEN p_source = 'daily-window' AND p_alertname = 'DailyWindowLobbyCloseKeepsFailing' AND p_severity = 'critical' THEN 'daily_window'
    WHEN p_source = 'migration-install-watch' AND p_alertname = 'MergedMigrationNotInstalled' AND p_severity = 'critical' THEN 'migrations'
    WHEN p_source = 'cutover-readiness-watch' AND p_alertname = 'CutoverReadinessAtRisk' AND p_severity = 'critical' THEN 'cutover_readiness'
    WHEN p_source = 'financial-alerts-backfill' AND p_alertname = 'fn_ca_hand_gap_watch' AND p_severity = 'critical' THEN 'hand_delay'
    WHEN p_source = 'alertmanager' AND p_alertname IN ('DomainRegistrationExpiresWithin21Days', 'DomainRegistrationExpiresWithin7Days') AND p_severity = 'critical' THEN 'domain_renewal'
    WHEN p_source = 'alertmanager' AND p_alertname = 'TlsCertificateExpiresWithin7Days' AND p_severity = 'critical' THEN 'certificate_expiry'
    WHEN p_source = 'hetzner-network-watch' AND p_alertname = 'HetznerPublicIpBlocked' AND p_severity = 'critical' THEN 'hetzner_blocked'
    WHEN p_source = 'hetzner-network-watch' AND p_alertname = 'EngineUnreachableFromOutside' AND p_severity = 'critical' THEN 'engine_unreachable'
    WHEN p_source = 'ca-stall-watch' AND p_alertname = 'TournamentDayHeld' AND p_severity = 'critical' THEN 'stage_held'
    WHEN p_source = 'alertmanager' AND p_alertname IN ('TournamentRestartLoop', 'TournamentDatabaseLaneStarved', 'TournamentBustsNotRecorded') AND p_severity = 'critical' THEN 'tournament_frozen'
    WHEN p_source = 'financial-alerts-backfill' AND p_alertname = 'fn_ca_bust_backlog_page' AND p_severity = 'critical' THEN 'tournament_frozen'
    WHEN p_source = 'alertmanager' AND p_alertname = 'PokerSettlementBlocked' AND p_severity = 'critical' THEN 'settlement_blocked'
    WHEN p_source = 'openclaw' AND p_alertname IN ('OpenClawOperationalAlert:/api/cron/table-socket-probe',
           'OpenClawOperationalAlert:/api/internal/login-bridge-probe') AND p_severity = 'critical' THEN 'locked_out'
    WHEN p_source = 'meta-oauth-canary' AND p_alertname = 'MetaOAuthCanaryFailed:sign-in' AND p_severity = 'critical' THEN 'locked_out'
  END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_owner_page_kind(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_owner_page_kind(text, text, text) TO service_role;

INSERT INTO smarter_private.ca_owner_alert_trials (source, alertname, kind)
SELECT a.source, a.alertname, a.kind FROM smarter_private.ca_owner_page_alerts() a WHERE a.kind = 'locked_out'
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION smarter_private.ca_owner_page_enqueue()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_kind text;
  v_name text := NEW.alertname;
  v_payload jsonb := NEW.payload;
BEGIN
  BEGIN
    SELECT x.alertname, CASE WHEN x.summary IS NULL THEN NEW.payload ELSE NEW.payload || jsonb_build_object('summary', x.summary) END
      INTO v_name, v_payload FROM smarter_private.ca_owner_page_name(NEW.source, NEW.alertname, NEW.payload) x;
  EXCEPTION WHEN OTHERS THEN
    v_name := NEW.alertname;
    v_payload := NEW.payload;
  END;
  BEGIN
    v_kind := public.fn_ca_owner_page_kind(NEW.source, v_name, NEW.severity);
  EXCEPTION WHEN OTHERS THEN
    -- The route knows what to do with a mapping that cannot be read.
    v_kind := CASE WHEN NEW.severity = 'critical' THEN 'unread' END;
  END;
  IF v_kind IS NULL THEN RETURN NULL; END IF;
  INSERT INTO smarter_private.ca_owner_page_outbox (id, source, alertname, severity, payload)
  VALUES (NEW.id, NEW.source, v_name, NEW.severity, v_payload) ON CONFLICT (id) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'the owner page of alert % was not queued: %', NEW.id, SQLERRM;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_page_enqueue() FROM PUBLIC, anon, authenticated;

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
  SELECT e.id, e.source, x.alertname, e.severity, CASE WHEN x.summary IS NULL THEN e.payload ELSE e.payload || jsonb_build_object('summary', x.summary) END
    FROM public.operational_alert_events e
   CROSS JOIN LATERAL smarter_private.ca_owner_page_name(e.source, e.alertname, e.payload) x
   WHERE e.last_received_at > clock_timestamp() - interval '15 minutes' AND e.status <> 'resolved' AND e.status = 'firing'
     AND e.received_at > clock_timestamp() - interval '15 minutes'
     AND public.fn_ca_owner_page_kind(e.source, x.alertname, e.severity) IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM smarter_private.ca_owner_page_outbox o WHERE o.id = e.id)
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_found = ROW_COUNT;
  RETURN v_found;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_pages_find_unqueued() FROM PUBLIC, anon, authenticated;

-- The route gives the new kind its title and its limit per door. Nothing else of it changes.
DO $route$
DECLARE
  d text := pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure);
BEGIN
  d := replace(d, $a$               WHEN 'settlement_blocked' THEN 'Tables Are Stuck After A Hand'
$a$, $b$               WHEN 'settlement_blocked' THEN 'Tables Are Stuck After A Hand'
               WHEN 'locked_out' THEN 'People May Not Be Able To Get In'
$b$);
  d := replace(d, $a$IF v_kind IN ('hand_delay', 'money') THEN$a$, $b$IF v_kind IN ('hand_delay', 'money', 'locked_out') THEN$b$);
  d := replace(d, $a$CASE WHEN v_kind = 'money' THEN c_new_episode END) m;$a$, $b$CASE WHEN v_kind <> 'hand_delay' THEN c_new_episode END) m;$b$);
  EXECUTE d;
END
$route$;

-- @probe-for: smarter_private.ca_owner_page_name
-- @probe-for: public.fn_ca_owner_page_kind
-- @probe-for: smarter_private.ca_owner_pages_find_unqueued
-- @probe-exempt: smarter_private.ca_owner_page_enqueue trigger function; tests/unit/aClosedDoorGoesAtOnce.pg.test.ts sends alerts through it
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function; tests/unit/aClosedDoorGoesAtOnce.pg.test.ts sends alerts through it
DO $probe$
DECLARE
  v_name text;
  v_kind text;
  v_same text;
  v_found integer;
BEGIN
  v_name := (SELECT x.alertname FROM smarter_private.ca_owner_page_name('openclaw', 'OpenClawOperationalAlert', '{"jobname": "/api/cron/table-socket-probe"}') x);
  v_same := (SELECT x.alertname FROM smarter_private.ca_owner_page_name('meta-oauth-canary', 'MetaOAuthCanaryFailed', '{"failures_in_a_row": 2, "failures": ["deauthorize_callback_cannot_check_signatures"]}') x);
  v_kind := public.fn_ca_owner_page_kind('openclaw', v_name, 'critical');
  v_found := smarter_private.ca_owner_pages_find_unqueued();
  IF v_kind IS DISTINCT FROM 'locked_out' OR v_same IS DISTINCT FROM 'MetaOAuthCanaryFailed' OR v_found IS NULL THEN
    RAISE EXCEPTION 'a closed door has no page: % % %', v_kind, v_same, v_found;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_owner_page_kind(text,text,text)', '16ae4bb88aa4348e06f00040d7c12f84'),
    ('smarter_private.ca_owner_page_enqueue()', 'd80db1e2ec232752e711253d205d7633'),
    ('smarter_private.ca_owner_pages_find_unqueued()', '159eb9612f501252ea501f593728a789'),
    ('public.fn_ca_a_real_alert_reaches_the_owner()', '186efc1b91136f8d0baafec1d3373459')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'A_CLOSED_DOOR_GOES_AT_ONCE_20270101: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
