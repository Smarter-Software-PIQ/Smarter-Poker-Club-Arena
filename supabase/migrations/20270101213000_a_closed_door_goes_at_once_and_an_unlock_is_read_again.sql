-- 20270101213000_a_closed_door_goes_at_once_and_an_unlock_is_read_again.sql
--
-- 1. WHAT KEEPS PEOPLE OUT GOES TO HIM AT ONCE (2027-01-01).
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
-- 2. A PROMO UNLOCK FINDING IS READ AGAIN (2027-01-01).
-- WHY THE 7.44 OF DECEMBER 30 WAS SENT. Nothing could read that check a second time, so the
-- door sent it on one reading. The recount has told its own rule from missing chips since
-- 20261230232826, and that morning's finding is a warning now. What was left: when its
-- comparison fails once, it files the same critical, and that went out at once.
-- NOW the door reads the recount and its comparison again, out of the installed recount, for
-- the player and the days of the finding. Every fee on a raw record: nothing is missing and
-- the agents keep it. A fee without one, or a second failure: sent. The limit is unchanged.
--
-- @replaces-md5: public.fn_ca_owner_page_kind(text,text,text)=126a136b9764453b5a352d64c68515e1
-- @replaces-md5: smarter_private.ca_owner_page_enqueue()=7a846672dcf9d76479096d13db675dc9
-- @replaces-md5: smarter_private.ca_owner_pages_find_unqueued()=7ece4c1786df0ec7bb9d5a0606bce964
-- @replaces-md5: public.fn_ca_a_real_alert_reaches_the_owner()=8dd9348482d9c059f3d9b7b3e83a27fb
-- @replaces-md5: smarter_private.ca_money_second_look_after(text,jsonb)=1e807d008cd163b47a358aaa0ececa15
-- @replaces-md5: smarter_private.ca_money_finding_read(public.ca_drift_incidents)=5c3d8457e17b05a2e3ac96275ffd008c
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_owner_page_kind(text,text,text)'::regprocedure)) = '16ae4bb88aa4348e06f00040d7c12f84'
-- @live-proof: (SELECT count(*) FROM smarter_private.ca_owner_alert_trials t WHERE t.kind = 'locked_out') = 3
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_page_enqueue()'::regprocedure)) = 'd80db1e2ec232752e711253d205d7633'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_pages_find_unqueued()'::regprocedure)) = '159eb9612f501252ea501f593728a789'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) = '186efc1b91136f8d0baafec1d3373459'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_money_second_look_after(text,jsonb)'::regprocedure)) = 'ab78616893a4b542f7aef6025363f26b'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_money_finding_read(public.ca_drift_incidents)'::regprocedure)) = 'b9f15e483318553cb9dec52f09b8ae28'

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
    ('public.fn_ca_a_real_alert_reaches_the_owner()', '8dd9348482d9c059f3d9b7b3e83a27fb'),
    ('smarter_private.ca_money_second_look_after(text,jsonb)', '1e807d008cd163b47a358aaa0ececa15'),
    ('smarter_private.ca_money_finding_read(public.ca_drift_incidents)', '5c3d8457e17b05a2e3ac96275ffd008c')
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

CREATE OR REPLACE FUNCTION smarter_private.ca_money_second_look_after(p_source text, p_metadata jsonb)
 RETURNS interval
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE
    -- The Diamond books compare stored figures with live ones. What settles by
    -- itself there is a transaction that commits while the report is running,
    -- and the report takes up to 18 seconds.
    WHEN p_source = 'ca_diamond_incidents' AND p_metadata ->> 'rule' IN ('DR0:health_critical', 'DR11:trial_balance_break') THEN interval '45 seconds'
    WHEN p_source ~ '^fn_ca_conservation_sweep:[a-z0-9_]+$' THEN interval '30 seconds'
    WHEN starts_with(p_source, 'ledger_reconcile_log:') AND p_metadata ?& ARRAY['kind', 'hand_id', 'occurred_at'] THEN interval '30 seconds'
    WHEN p_source = 'promo_job:unlock_recount' AND p_metadata ?& ARRAY['user_id', 'player_club', 'pool_from', 'last_unlock', 'fees_claimed', 'fees_spent'] THEN interval '30 seconds'
    WHEN p_source = 'money-alert-drill' THEN interval '30 seconds'
  END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_second_look_after(text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.ca_money_finding_read(p_inc public.ca_drift_incidents)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_check text;
  v_sql text;
  v_n bigint;
  v_rows jsonb;
  v_rule text := p_inc.metadata ->> 'rule';
  v_named text[];
  v_bad text[];
  v_amount numeric;
  v_since timestamptz;
  v_found timestamptz := p_inc.last_seen_at;
  v_books boolean;
  v_missing integer;
  v_call text[];
  v_fees numeric;
  v_claimed numeric;
  v_spent numeric;
  v_unlock numeric;
  v_unproven numeric;
  v_gap numeric;
BEGIN
  IF p_inc.source = 'money-alert-drill' THEN
    RETURN p_inc.metadata -> 'second_reading';
  END IF;

  v_check := substring(p_inc.source FROM '^fn_ca_conservation_sweep:([a-z0-9_]+)$');
  IF v_check IS NOT NULL THEN
    -- The query the sweep itself runs, read from the installed sweep.
    SELECT replace((regexp_match(p.prosrc, '\(''' || v_check || ''',\s*''((?:[^'']|'''')+)'',\s*''(?:critical|warning|info)''\)'))[1], '''''', '''')
      INTO v_sql FROM pg_proc p WHERE p.oid = 'public.fn_ca_conservation_sweep()'::regprocedure;
    IF v_sql IS NULL THEN RETURN jsonb_build_object('state', 'unreadable', 'why', 'the sweep no longer has this check'); END IF;
    EXECUTE v_sql INTO v_n, v_rows;
    IF COALESCE(v_n, 0) = 0 THEN
      -- The payout checks look back p_days or p_hours. One unit more shows what
      -- only left that window; it counts when it is the row that was found.
      v_call := regexp_match(v_sql, '(public\.(' || v_check || ')\()(\d+)\)');
      IF v_call IS NULL OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = v_call[2]
                                          AND p.proargnames[1] IN ('p_days', 'p_hours')) THEN
        RETURN jsonb_build_object('state', 'gone');
      END IF;
      EXECUTE replace(replace(v_sql, v_call[1] || v_call[3] || ')', v_call[1] || (v_call[3]::integer + 1) || ')'), ' limit 20)', ' limit 1000)') INTO v_n, v_rows;
      SELECT jsonb_agg(w) INTO v_rows FROM jsonb_array_elements(v_rows) w
       WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_inc.metadata -> 'rows') = 'array' THEN p_inc.metadata -> 'rows' ELSE '[]'::jsonb END) o
                      WHERE o - 'owed' - 'found' = w - 'owed' - 'found');
      IF v_rows IS NULL THEN RETURN jsonb_build_object('state', 'gone'); END IF;
    END IF;
    RETURN jsonb_build_object('state', 'stands', 'rows', v_rows, 'amount', smarter_private.ca_money_rows_amount(v_rows));
  END IF;

  IF p_inc.source = 'ca_diamond_incidents' AND v_rule IN ('DR0:health_critical', 'DR11:trial_balance_break') THEN
    v_named := CASE WHEN v_rule = 'DR11:trial_balance_break' THEN ARRAY['trial balance']
      ELSE ARRAY(SELECT d ->> 'area' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_inc.metadata #> '{detail,detail}') = 'array'
                                                                  THEN p_inc.metadata #> '{detail,detail}' ELSE '[]'::jsonb END) d) END;
    IF cardinality(v_named) = 0 THEN RETURN jsonb_build_object('state', 'unreadable', 'why', 'the finding names no area'); END IF;
    v_books := 'trial balance' = ANY (v_named);
    v_named := array_remove(v_named, 'trial balance');
    IF cardinality(v_named) > 0 THEN
      -- An area is fine when it says ok. 'attention' may only mean that the
      -- failure is an hour old, and an area that is not in the report says nothing.
      SELECT array_agg(h.area ORDER BY h.area) FILTER (WHERE (h.status = 'critical' AND h.area <> 'trial balance') OR (h.status <> 'ok' AND h.area = ANY (v_named))),
             cardinality(v_named) - count(DISTINCT h.area) FILTER (WHERE h.area = ANY (v_named))
        INTO v_bad, v_missing FROM public.fn_ca_diamond_health() h;
      IF v_missing > 0 THEN RETURN jsonb_build_object('state', 'unreadable', 'why', 'an area is no longer in the report'); END IF;
      -- Rewards a Horse has not been handed yet are late, not missing: a claim that
      -- cannot be made at all, or a reward that expired, is an area of its own.
      IF cardinality(array_remove(v_bad, 'horse claims')) > 0 THEN RETURN jsonb_build_object('state', 'stands'); END IF;
    END IF;
    IF v_books THEN
      -- THE WINDOW IT WAS FOUND IN. The books are measured from the first snapshot
      -- of the last 75 minutes. Measured from now, the next snapshot becomes the
      -- base while the finding waits, and a break before it reads 0.
      IF pg_input_is_valid(COALESCE(p_inc.metadata ->> 'occurred_at', ''), 'timestamptz') THEN
        v_found := least(v_found, (p_inc.metadata ->> 'occurred_at')::timestamptz);
      END IF;
      v_since := least(v_found - interval '75 minutes',
                       (SELECT max(s.taken_at) FROM public.ca_diamond_snapshots s WHERE s.taken_at <= v_found));
      -- The accounts that hold somebody's Diamonds. The total is their sum, and
      -- the test accounts have a row of their own.
      SELECT count(*) FILTER (WHERE x.difference IS NOT NULL), max(abs(x.difference)) INTO v_n, v_amount
        FROM public.fn_ca_diamond_trial_balance(v_since) x WHERE x.account IN ('player_diamonds', 'diamond_house', 'register');
      IF v_n < 3 THEN
        RETURN jsonb_build_object('state', CASE WHEN v_amount > 0 THEN 'stands' ELSE 'unreadable' END, 'amount', NULL, 'why', 'an account could not be compared');
      END IF;
      RETURN jsonb_build_object('state', 'stands', 'amount', v_amount, 'why', 'every account of players, house and register agrees');
    END IF;
    IF v_bad IS NULL THEN RETURN jsonb_build_object('state', 'gone'); END IF;
    RETURN jsonb_build_object('state', 'stands', 'amount', 0, 'why', 'the rewards are late and none is missing');
  END IF;

  IF starts_with(p_inc.source, 'ledger_reconcile_log:') AND p_inc.metadata ?& ARRAY['kind', 'hand_id', 'occurred_at'] THEN
    v_since := (p_inc.metadata ->> 'occurred_at')::timestamptz;
    IF v_since < now() - interval '6 hours' THEN RETURN jsonb_build_object('state', 'unreadable', 'why', 'the hand is too old to read again quickly'); END IF;
    -- A hand whose record is incomplete has no allowed amount. Then the amount is
    -- unknown, whatever the other rows say: never a zero and never the known part.
    SELECT count(*), CASE WHEN bool_and(v.rake - v.allowed IS NOT NULL) THEN max(abs(v.rake - v.allowed)) END INTO v_n, v_amount
      FROM public.fn_rake_law_violations(now() - v_since + interval '1 minute') v
     WHERE v.hand_id = (p_inc.metadata ->> 'hand_id')::uuid AND v.kind = p_inc.metadata ->> 'kind';
    IF v_n = 0 THEN RETURN jsonb_build_object('state', 'gone'); END IF;
    RETURN jsonb_build_object('state', 'stands', 'amount', v_amount);
  END IF;

  IF p_inc.source = 'promo_job:unlock_recount' THEN
    -- The recount and its comparison, read from the installed recount, for the
    -- player and the days of the finding. A fee that was posted after it counts.
    SELECT replace(replace(replace(replace(t.total, 'r.club_id', '$1'), 'r.user_id', '$2'), 'r.pool_from', '$3'), 'r.last_at', '$4'),
           replace(replace(replace(replace(t.compared, 'r.club_id', '$1'), 'r.user_id', '$2'), 'r.pool_from', '$3'), 'r.last_at', '$4')
      INTO v_sql, v_check
      FROM (SELECT (regexp_match(p.prosrc, '(SELECT COALESCE\(\(SELECT sum\(a\.rake_amount\).*?)\s+INTO v_fees;'))[1] AS total,
                   (regexp_match(p.prosrc, '(WITH paid AS MATERIALIZED.*?)\s+INTO v_payer, v_unproven, v_gap, v_charges;'))[1] AS compared
              FROM pg_proc p WHERE p.oid = 'public.fn_ca_promo_recount_unlocks(integer)'::regprocedure) t;
    IF v_sql IS NULL OR v_check IS NULL THEN RETURN jsonb_build_object('state', 'unreadable', 'why', 'the recount no longer reads this way'); END IF;
    v_claimed := (p_inc.metadata ->> 'fees_claimed')::numeric;
    v_spent := (p_inc.metadata ->> 'fees_spent')::numeric;
    EXECUTE v_sql INTO v_fees USING (p_inc.metadata ->> 'player_club')::uuid, (p_inc.metadata ->> 'user_id')::uuid,
      (p_inc.metadata ->> 'pool_from')::timestamptz, (p_inc.metadata ->> 'last_unlock')::timestamptz;
    v_amount := greatest(v_spent, v_claimed) - v_fees;
    IF v_amount < 0.01 THEN RETURN jsonb_build_object('state', 'gone'); END IF;
    EXECUTE v_check INTO v_unlock, v_unproven, v_gap, v_rows USING (p_inc.metadata ->> 'player_club')::uuid, (p_inc.metadata ->> 'user_id')::uuid,
      (p_inc.metadata ->> 'pool_from')::timestamptz, (p_inc.metadata ->> 'last_unlock')::timestamptz;
    -- The five things the recount itself asks before it calls the difference its own rule.
    IF COALESCE(v_spent < v_claimed + 0.01 AND v_unlock > v_claimed - 0.01 AND v_unproven < 0.01
                AND abs(v_gap - (v_unlock - v_fees)) < 0.01 AND v_rows IS NOT NULL, false) THEN
      RETURN jsonb_build_object('state', 'stands', 'amount', 0, 'why', 'every fee behind this unlock is on a raw record, and only the rule of the recount is behind');
    END IF;
    RETURN jsonb_build_object('state', 'stands', 'amount', v_amount);
  END IF;

  RETURN jsonb_build_object('state', 'unreadable', 'why', 'nothing reads this check again');
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_finding_read(public.ca_drift_incidents) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.ca_owner_page_name
-- @probe-for: public.fn_ca_owner_page_kind
-- @probe-for: smarter_private.ca_owner_pages_find_unqueued
-- @probe-for: smarter_private.ca_money_second_look_after
-- @probe-for: smarter_private.ca_money_finding_read
-- @probe-exempt: smarter_private.ca_owner_page_enqueue trigger function; tests/unit/aClosedDoorGoesAtOnce.pg.test.ts sends alerts through it
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function; tests/unit/aClosedDoorGoesAtOnce.pg.test.ts sends alerts through it
DO $probe$
DECLARE
  v_name text;
  v_kind text;
  v_same text;
  v_wait interval;
  v_read jsonb;
  v_found integer;
BEGIN
  v_name := (SELECT x.alertname FROM smarter_private.ca_owner_page_name('openclaw', 'OpenClawOperationalAlert', '{"jobname": "/api/cron/table-socket-probe"}') x);
  v_same := (SELECT x.alertname FROM smarter_private.ca_owner_page_name('meta-oauth-canary', 'MetaOAuthCanaryFailed', '{"failures_in_a_row": 2, "failures": ["deauthorize_callback_cannot_check_signatures"]}') x);
  v_kind := public.fn_ca_owner_page_kind('openclaw', v_name, 'critical');
  v_wait := smarter_private.ca_money_second_look_after('promo_job:unlock_recount', '{"user_id": 1, "player_club": 1, "pool_from": 1, "last_unlock": 1, "fees_claimed": 1, "fees_spent": 1}');
  -- Nobody, in a day long ago: one chip claimed, no fee and no record.
  v_read := smarter_private.ca_money_finding_read(jsonb_populate_record(NULL::public.ca_drift_incidents, jsonb_build_object('source', 'promo_job:unlock_recount',
    'metadata', jsonb_build_object('user_id', gen_random_uuid(), 'player_club', gen_random_uuid(), 'pool_from', '2020-01-01T00:00:00Z', 'last_unlock', '2020-01-02T00:00:00Z', 'fees_claimed', 1, 'fees_spent', 0))));
  v_found := smarter_private.ca_owner_pages_find_unqueued();
  IF v_kind IS DISTINCT FROM 'locked_out' OR v_same IS DISTINCT FROM 'MetaOAuthCanaryFailed' OR v_wait IS NULL OR v_found IS NULL
     OR v_read ->> 'state' IS DISTINCT FROM 'stands' OR (v_read ->> 'amount')::numeric IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'a closed door has no page, or an unlock without a fee is not read as missing: % % % %', v_kind, v_same, v_wait, v_read;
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
    ('public.fn_ca_a_real_alert_reaches_the_owner()', '186efc1b91136f8d0baafec1d3373459'),
    ('smarter_private.ca_money_second_look_after(text,jsonb)', 'ab78616893a4b542f7aef6025363f26b'),
    ('smarter_private.ca_money_finding_read(public.ca_drift_incidents)', 'b9f15e483318553cb9dec52f09b8ae28')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'A_CLOSED_DOOR_GOES_AT_ONCE_20270101: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
