-- 20270101170500_a_money_alert_proves_itself_before_it_reaches_the_owner.sql
--
-- A MONEY ALERT PROVES ITSELF BEFORE IT REACHES HIS PHONE (owner order, Dan,
-- 2027-01-01 10:37 Chicago: finish everything at its source and harden it).
-- Installs after 20270101062111_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.
--
-- WHAT WAS TRUE. A finding paged him on one reading. Of the five money findings
-- that reached his inbox since December 15 one was real (18 players stuck in the
-- Nightly, December 30 9:19 PM) and four were not. The last two said 0 Diamonds
-- were in doubt: late Horse rewards, and a test account's 2 Diamond stake. And
-- the other way round: a critical payout check of the hourly sweep files with no
-- amount, and the rule "nothing is unaccounted for (0.00)" kept it from him.
--
-- WHAT THIS CHANGES (no chips, Diamonds, seats or tournaments):
--   fn_ca_incident_notify is the one door every money finding takes to his bell,
--     his phone and Messenger. It now asks smarter_private.ca_money_page_gate.
--   A finding whose check can be read again is read again 30 or 45 seconds
--     later, by the ten second job after it has sent its pages, and is sent only
--     when it still stands.
--   A check that cannot be read again, or whose reading fails, is sent and says so.
--   1,000 chips or Diamonds and more, or a finding that grew, is sent without a
--     second reading. The number is in smarter_private.ca_money_page_terms.
--   Nothing missing, or nobody but test accounts: the finding stays open for the
--     agents and he is not messaged. It is read again each time it is found again.
--   A critical check of the sweep that found rows is no longer a zero.
--   Ten findings in two minutes silence the rest, but no longer a large one.
--   A writer only adds one row, so it waits for nobody (20270101051111).
--   A reading that hangs is ended after 30 seconds, and the next round sends the
--     finding unread. No job is added.
--
-- Messenger: this file sends nothing. It adds no all-clear.
--
-- @replaces-md5: public.fn_ca_incident_notify(uuid,text,text,boolean)=163fe1a18fb36232f1919d72804148f4
-- @replaces-md5: public.fn_ca_raise_drift_incident(text,text,text,text,numeric,numeric,numeric,text,text,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid[],uuid[],text,boolean,jsonb)=3fcf951ed8386773f9c8f0d359552da6
-- @replaces-md5: public.fn_ca_alert_route_drill()=d825a3f8b57a130cbb1745445782ee5c
-- @replaces-md5: smarter_private.ca_ten_second_round()=138b6d3f8d6d5c9e730f5c9356ac9e5f
-- @replaces-md5: smarter_private.ca_owner_pages_overdue()=1cf7cd25c6329c6f650624dc44a87a20
-- @replaces-md5: smarter_private.ca_owner_pages_waiting_reason()=9c584c3058fb7a531c4459299dd1bf06
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_incident_notify(uuid,text,text,boolean)'::regprocedure)) = '8b236477e18c7d206a87ba12693a47de'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_raise_drift_incident(text,text,text,text,numeric,numeric,numeric,text,text,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid[],uuid[],text,boolean,jsonb)'::regprocedure)) = '9af78a29adc7912fa203448af0348212'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_alert_route_drill()'::regprocedure)) = 'cdcd78aff7f1b07e8cfeb7e46985cf3e'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_ten_second_round()'::regprocedure)) = '736bfa0a8f6a8ea78c0c9e62b150bd81'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_pages_overdue()'::regprocedure)) = '19f83c9e8aa67e99b3a9cd37684257ee'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_pages_waiting_reason()'::regprocedure)) = 'bcab6b074fc1798e02e78fd43a7520fc'
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.ca_money_finding_decide(uuid,boolean)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_incident_notify(uuid,text,text,boolean)', '163fe1a18fb36232f1919d72804148f4'),
    ('public.fn_ca_raise_drift_incident(text,text,text,text,numeric,numeric,numeric,text,text,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid[],uuid[],text,boolean,jsonb)', '3fcf951ed8386773f9c8f0d359552da6'),
    ('public.fn_ca_alert_route_drill()', 'd825a3f8b57a130cbb1745445782ee5c'),
    ('smarter_private.ca_ten_second_round()', '138b6d3f8d6d5c9e730f5c9356ac9e5f'),
    ('smarter_private.ca_owner_pages_overdue()', '1cf7cd25c6329c6f650624dc44a87a20'),
    ('smarter_private.ca_owner_pages_waiting_reason()', '9c584c3058fb7a531c4459299dd1bf06')
  ) AS installed(signature, pre) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pre THEN
      RAISE EXCEPTION 'A_MONEY_ALERT_PROVES_ITSELF_20270101: pre-image drift on %', r.signature;
    END IF;
  END LOOP;
END
$pre$;

CREATE FUNCTION pg_temp.ca_money_subst(p_signature regprocedure, p_old text[], p_new text[])
RETURNS void LANGUAGE plpgsql AS $h$
DECLARE
  v_def text := pg_get_functiondef(p_signature);
BEGIN
  FOR i IN 1..array_length(p_old, 1) LOOP
    IF (length(v_def) - length(replace(v_def, p_old[i], ''))) / length(p_old[i]) <> 1 THEN
      RAISE EXCEPTION 'A_MONEY_ALERT_PROVES_ITSELF_20270101: anchor % of % is not there once', i, p_signature;
    END IF;
    v_def := replace(v_def, p_old[i], p_new[i]);
  END LOOP;
  EXECUTE v_def;
END $h$;

-- One row per finding that came to his door: what was decided, when and why.
CREATE TABLE smarter_private.ca_money_second_readings (
  incident_id uuid PRIMARY KEY,
  source text NOT NULL,
  notify_kind text NOT NULL,
  headline text NOT NULL,
  senior_only boolean NOT NULL DEFAULT false,
  first_amount numeric NOT NULL DEFAULT 0,
  first_occurrences integer NOT NULL DEFAULT 1,
  found_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  due_at timestamptz NOT NULL,
  decided_at timestamptz,
  verdict text CHECK (verdict IN ('page', 'agents')),
  reason text,
  note text,
  CHECK ((decided_at IS NULL) = (verdict IS NULL))
);
CREATE INDEX ca_money_second_readings_due ON smarter_private.ca_money_second_readings (due_at) WHERE decided_at IS NULL;
ALTER TABLE smarter_private.ca_money_second_readings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.ca_money_second_readings FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE smarter_private.ca_money_second_readings IS
  'Money findings that came to the owner''s door. verdict NULL: waiting for the second reading. agents: he was not messaged and the incident is open for the agents.';

-- LARGE, IN ONE PLACE. Ruling 13 of docs/DIAMOND-RULINGS.md already calls a
-- break above 1,000 Diamonds critical. The critical findings since October 15
-- end at 601.94 and start again at 16,400; the line is in that gap. A large one
-- can still be wrong (the 16,400 was): he hears of it at once all the same.
-- reading_limit: when a reading is ended. overdue_after: how long past its time a
-- reading may be before the finding is sent unread.
CREATE OR REPLACE FUNCTION smarter_private.ca_money_page_terms()
 RETURNS TABLE(large_amount numeric, overdue_after interval, reading_limit interval)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT 1000::numeric, interval '30 seconds', interval '30 seconds';
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_page_terms() FROM PUBLIC, anon, authenticated;

-- How long after a finding its own check is read again. NULL: nothing can read
-- it again, so it is sent at once. A check added to the hourly sweep, and an area
-- added to the Diamond health report, is covered without a change here.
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
    WHEN p_source = 'money-alert-drill' THEN interval '30 seconds'
  END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_second_look_after(text, jsonb) FROM PUBLIC, anon, authenticated;

-- What rows that say who was owed what add up to. NULL: they do not say.
CREATE OR REPLACE FUNCTION smarter_private.ca_money_rows_amount(p_rows jsonb)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE WHEN count(*) > 0 AND bool_and(pg_input_is_valid(COALESCE(x.r ->> 'owed', ''), 'numeric') AND pg_input_is_valid(COALESCE(x.r ->> 'found', ''), 'numeric'))
    THEN sum(abs(CASE WHEN pg_input_is_valid(COALESCE(x.r ->> 'owed', ''), 'numeric') THEN (x.r ->> 'owed')::numeric END
               - CASE WHEN pg_input_is_valid(COALESCE(x.r ->> 'found', ''), 'numeric') THEN (x.r ->> 'found')::numeric END)) END
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_rows) = 'array' THEN p_rows ELSE '[]'::jsonb END) AS x(r);
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_rows_amount(jsonb) FROM PUBLIC, anon, authenticated;

-- True only when every person the finding names is a test account or, when it
-- names nobody, every club and union it is about is a test one. An id is known by
-- what it is, not by the name it is filed under: fn_ca_weekly_payout_check calls
-- its player payee, others say winner_id or tableId, and some only write it into a
-- sentence. A Horse is a player. Anything that cannot be found is real.
CREATE OR REPLACE FUNCTION smarter_private.ca_money_finding_is_test_only(p_inc public.ca_drift_incidents, p_rows jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_uuid CONSTANT text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  v_rows jsonb := COALESCE(p_rows, p_inc.metadata -> 'rows');
  v_has_rows boolean := COALESCE(jsonb_typeof(v_rows) = 'array' AND jsonb_array_length(v_rows) > 0, false);
  v_self jsonb;
  v_one record;
  v_people boolean;
  v_places boolean;
BEGIN
  -- The sweep keeps twenty rows. When there were more, nobody knows the rest.
  IF v_has_rows AND COALESCE(NULLIF(p_inc.metadata ->> 'row_count', '')::numeric, 0) > jsonb_array_length(v_rows) THEN RETURN false; END IF;
  v_self := (COALESCE(p_inc.metadata, '{}'::jsonb) - 'rows') || jsonb_strip_nulls(jsonb_build_object(
    'incident_club_id', p_inc.club_id, 'incident_union_id', p_inc.union_id, 'incident_table_id', p_inc.table_id,
    'incident_tournament_id', p_inc.tournament_id, 'incident_hand_id', p_inc.hand_id, 'incident_entity', p_inc.entity_id,
    'incident_player_id', CASE WHEN p_inc.entity_type IN ('player', 'user', 'profile') THEN p_inc.entity_id END,
    'incident_wallets', to_jsonb(p_inc.wallet_ids)));
  FOR v_one IN
    SELECT e.value AS said, true AS is_row FROM jsonb_array_elements(CASE WHEN v_has_rows THEN v_rows ELSE '[]'::jsonb END) e
    UNION ALL SELECT v_self, NOT v_has_rows
  LOOP
    WITH ids AS (
      SELECT DISTINCT lower(m[1])::uuid AS id FROM regexp_matches(v_one.said::text, '(' || c_uuid || ')', 'gi') m
    ), named AS (
      -- A person or a place by its name that cannot be found is not a test one.
      SELECT lower(k ->> 'value')::uuid AS id,
             bool_or(k ->> 'key' ~* '(^|_)(user|player|payee)(_?id)?$' OR k ->> 'key' ~ '(user|player|payee|User|Player|Payee)Id$') AS person,
             bool_or(k ->> 'key' ~* '(club|union|table|tournament|hand)_?id$') AS place
        FROM jsonb_path_query(jsonb_build_array(v_one.said), '$.** ? (@.type() == "object").keyvalue()') k
       WHERE jsonb_typeof(k -> 'value') = 'string' AND k ->> 'value' ~* ('^' || c_uuid || '$') GROUP BY 1
    ), seen AS (
      SELECT i.id, COALESCE(n.person, false) OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = i.id) AS person,
             COALESCE(n.place, false) AS place, c.club_id, u.owner_id AS union_owner, u.id IS NOT NULL AS is_union
        FROM ids i
        LEFT JOIN named n ON n.id = i.id
        LEFT JOIN public.unions u ON u.id = i.id
        LEFT JOIN LATERAL (
          SELECT x.id AS club_id FROM public.clubs x WHERE x.id = COALESCE(
            (SELECT k.id FROM public.clubs k WHERE k.id = i.id),
            (SELECT t.club_id FROM public.tables t WHERE t.id = i.id),
            (SELECT t.club_id FROM public.tournaments t WHERE t.id = i.id),
            (SELECT t.club_id FROM public.hand_history h JOIN public.tables t ON t.id = h.table_id WHERE h.id = i.id LIMIT 1))) c ON true
    )
    SELECT bool_and(COALESCE(public.fn_ca_is_fixture_account(s.id) OR public.fn_ca_is_cert_account(s.id)
                             OR public.fn_ca_reserved_certification_identity(s.id), false)) FILTER (WHERE s.person),
           bool_and(CASE WHEN s.is_union THEN COALESCE(public.fn_ca_is_cert_account(s.union_owner), false)
                         WHEN s.club_id IS NOT NULL THEN COALESCE((SELECT public.fn_ca_is_cert_account(x.owner_id) FROM public.clubs x WHERE x.id = s.club_id), false)
                              OR smarter_private.fn_accounting_party_is_certification_only('club', s.club_id)
                         ELSE false END) FILTER (WHERE NOT s.person AND (s.place OR s.is_union OR s.club_id IS NOT NULL))
      INTO v_people, v_places FROM seen s;
    IF NOT COALESCE(v_people, v_places, NOT v_one.is_row) THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_finding_is_test_only(public.ca_drift_incidents, jsonb) FROM PUBLIC, anon, authenticated;

-- Reads the finding's own check again. state: stands, gone or unreadable.
-- amount: what is in doubt now; NULL when the check does not measure an amount.
-- TIME PASSING IS NOT A REPAIR. A check that looks back over a window is read for
-- the window it was found in: a loss must not slip out of it between two readings.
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
        RETURN jsonb_build_object('state', CASE WHEN v_amount > 0 THEN 'stands' ELSE 'unreadable' END, 'amount', v_amount, 'why', 'an account could not be compared');
      END IF;
      RETURN jsonb_build_object('state', 'stands', 'amount', v_amount, 'why', 'every account of players, house and register agrees');
    END IF;
    IF v_bad IS NULL THEN RETURN jsonb_build_object('state', 'gone'); END IF;
    RETURN jsonb_build_object('state', 'stands', 'amount', 0, 'why', 'the rewards are late and none is missing');
  END IF;

  IF starts_with(p_inc.source, 'ledger_reconcile_log:') AND p_inc.metadata ?& ARRAY['kind', 'hand_id', 'occurred_at'] THEN
    v_since := (p_inc.metadata ->> 'occurred_at')::timestamptz;
    IF v_since < now() - interval '6 hours' THEN RETURN jsonb_build_object('state', 'unreadable', 'why', 'the hand is too old to read again quickly'); END IF;
    SELECT count(*), max(abs(v.rake - COALESCE(v.allowed, 0))) INTO v_n, v_amount
      FROM public.fn_rake_law_violations(now() - v_since + interval '1 minute') v
     WHERE v.hand_id = (p_inc.metadata ->> 'hand_id')::uuid AND v.kind = p_inc.metadata ->> 'kind';
    IF v_n = 0 THEN RETURN jsonb_build_object('state', 'gone'); END IF;
    RETURN jsonb_build_object('state', 'stands', 'amount', v_amount);
  END IF;

  RETURN jsonb_build_object('state', 'unreadable', 'why', 'nothing reads this check again');
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_finding_read(public.ca_drift_incidents) FROM PUBLIC, anon, authenticated;

-- His door. It runs inside the write that found the fault: it reads, adds one
-- row about an incident this transaction made, and waits for nobody.
CREATE OR REPLACE FUNCTION smarter_private.ca_money_page_gate(p_inc public.ca_drift_incidents, p_kind text, p_headline text, p_senior_only boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  r smarter_private.ca_money_second_readings%ROWTYPE;
  v_large numeric;
  v_amount numeric;
  v_wait interval;
  v_test boolean := false;
  v_verdict text;
  v_reason text;
  v_note text;
BEGIN
  SELECT * INTO r FROM smarter_private.ca_money_second_readings x WHERE x.incident_id = p_inc.id;
  IF FOUND THEN
    RETURN jsonb_build_object('page', r.verdict IS NOT DISTINCT FROM 'page', 'note', r.note,
      'reason', COALESCE(r.reason, 'its check is read a second time first'));
  END IF;
  SELECT t.large_amount INTO v_large FROM smarter_private.ca_money_page_terms() t;
  v_amount := greatest(abs(COALESCE(p_inc.discrepancy_amount, 0)), COALESCE(smarter_private.ca_money_rows_amount(p_inc.metadata -> 'rows'), 0));
  BEGIN
    v_test := smarter_private.ca_money_finding_is_test_only(p_inc, NULL);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'whose money finding % is could not be read: %', p_inc.id, SQLERRM;
  END;
  v_wait := smarter_private.ca_money_second_look_after(p_inc.source, COALESCE(p_inc.metadata, '{}'::jsonb));
  IF v_test THEN
    v_verdict := 'agents'; v_reason := 'it belongs only to test accounts';
  ELSIF v_amount >= v_large THEN
    v_verdict := 'page'; v_reason := 'large';
  ELSIF v_wait IS NULL THEN
    v_verdict := 'page'; v_reason := 'nothing can read its check again';
    v_note := 'Read once: this check cannot be read a second time.';
  END IF;
  INSERT INTO smarter_private.ca_money_second_readings (incident_id, source, notify_kind, headline, senior_only, first_amount, first_occurrences, due_at, decided_at, verdict, reason, note)
  VALUES (p_inc.id, p_inc.source, p_kind, p_headline, COALESCE(p_senior_only, false), v_amount, p_inc.occurrences,
          clock_timestamp() + COALESCE(v_wait, interval '0'), CASE WHEN v_verdict IS NOT NULL THEN clock_timestamp() END, v_verdict, v_reason, v_note);
  RETURN jsonb_build_object('page', v_verdict IS NOT DISTINCT FROM 'page', 'note', v_note,
    'reason', COALESCE(v_reason, 'its check is read a second time first'));
EXCEPTION WHEN OTHERS THEN
  -- A finding is never lost to its own proof. One that met a lock is queued whole.
  IF SQLSTATE IN ('55P03', '40P01') THEN RAISE; END IF;
  RAISE WARNING 'money finding % is sent without a second reading: %', p_inc.id, SQLERRM;
  RETURN jsonb_build_object('page', true, 'note', 'Read once: its second reading could not be arranged.');
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_page_gate(public.ca_drift_incidents, text, text, boolean) FROM PUBLIC, anon, authenticated;

-- Decides one finding, after the commit of the write that found it. True: sent.
CREATE OR REPLACE FUNCTION smarter_private.ca_money_finding_decide(p_incident_id uuid, p_overdue boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  r smarter_private.ca_money_second_readings%ROWTYPE;
  inc public.ca_drift_incidents;
  v_large numeric;
  v_amount numeric;
  v_read jsonb;
  v_test boolean := false;
  v_verdict text := 'page';
  v_reason text;
  v_note text;
BEGIN
  SELECT * INTO r FROM smarter_private.ca_money_second_readings x
   WHERE x.incident_id = p_incident_id AND x.decided_at IS NULL FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT t.large_amount INTO v_large FROM smarter_private.ca_money_page_terms() t;
  SELECT * INTO inc FROM public.ca_drift_incidents i WHERE i.id = p_incident_id;
  v_amount := greatest(abs(COALESCE(inc.discrepancy_amount, 0)), COALESCE(smarter_private.ca_money_rows_amount(inc.metadata -> 'rows'), 0));
  IF inc.id IS NOT NULL THEN
    BEGIN
      v_test := smarter_private.ca_money_finding_is_test_only(inc, NULL);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'whose money finding % is could not be read: %', p_incident_id, SQLERRM;
    END;
  END IF;
  IF inc.id IS NULL OR inc.status = 'resolved' THEN
    v_verdict := 'agents'; v_reason := 'it was closed before it was sent';
  ELSIF v_test THEN
    v_verdict := 'agents'; v_reason := 'it belongs only to test accounts';
  ELSIF v_amount >= v_large THEN
    v_reason := 'large';
  ELSIF v_amount > r.first_amount AND inc.occurrences > r.first_occurrences THEN
    v_reason := 'it grew'; v_note := 'Its check found it again and it had grown.';
  ELSIF p_overdue THEN
    v_reason := 'the second reading did not finish in time';
    v_note := 'Read once: the second reading did not finish in time.';
  ELSE
    BEGIN
      v_read := smarter_private.ca_money_finding_read(inc);
    EXCEPTION WHEN OTHERS THEN
      v_read := jsonb_build_object('state', 'unreadable', 'why', left(SQLERRM, 300));
    END;
    IF v_read ->> 'state' = 'gone' THEN
      v_verdict := 'agents'; v_reason := 'its check was read again and no longer finds it';
    ELSIF v_read ->> 'state' IS DISTINCT FROM 'stands' THEN
      v_reason := 'the second reading failed: ' || COALESCE(v_read ->> 'why', 'no answer');
      v_note := 'Read once: the second reading failed.';
    ELSIF (v_read ->> 'amount')::numeric = 0 THEN
      v_verdict := 'agents'; v_reason := 'nothing is missing: ' || COALESCE(v_read ->> 'why', 'the amount is zero');
    ELSE
      BEGIN
        v_test := v_read ? 'rows' AND smarter_private.ca_money_finding_is_test_only(
          jsonb_populate_record(inc, jsonb_build_object('metadata', inc.metadata - 'row_count')), v_read -> 'rows')
          AND jsonb_array_length(v_read -> 'rows') < 20;
      EXCEPTION WHEN OTHERS THEN
        v_test := false;
      END;
      IF v_test THEN
        v_verdict := 'agents'; v_reason := 'it belongs only to test accounts';
      ELSE
        v_reason := 'its check found it twice';
        v_note := format('Its check found it again %s seconds later.', round(extract(epoch FROM clock_timestamp() - r.found_at)));
      END IF;
    END IF;
  END IF;
  UPDATE smarter_private.ca_money_second_readings x
     SET decided_at = clock_timestamp(), verdict = v_verdict, reason = left(v_reason, 500), note = v_note, first_amount = v_amount,
         first_occurrences = COALESCE(inc.occurrences, x.first_occurrences)
   WHERE x.incident_id = p_incident_id;
  IF v_verdict <> 'page' THEN
    IF inc.id IS NOT NULL THEN
      INSERT INTO public.ca_incident_events (incident_id, kind, detail)
      VALUES (inc.id, 'notify_withheld', jsonb_build_object('reason', v_reason, 'for', 'the agents'));
    END IF;
    RETURN false;
  END IF;
  -- A page that meets a lock undoes this decision, and the next round takes it.
  PERFORM set_config('ca.finding_can_be_queued', 'on', true);
  PERFORM public.fn_ca_incident_notify(p_incident_id, r.notify_kind, r.headline, r.senior_only);
  PERFORM set_config('ca.finding_can_be_queued', '', true);
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_finding_decide(uuid, boolean) FROM PUBLIC, anon, authenticated;

-- What changed about findings already decided. Returns how many it took up again.
CREATE OR REPLACE FUNCTION smarter_private.ca_money_findings_again()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_large numeric;
  v_n integer;
  x record;
BEGIN
  SELECT t.large_amount INTO v_large FROM smarter_private.ca_money_page_terms() t;
  -- Held for the agents and found again since: it is read again now.
  UPDATE smarter_private.ca_money_second_readings m
     SET decided_at = NULL, verdict = NULL, reason = NULL, note = NULL, found_at = clock_timestamp(), due_at = clock_timestamp()
    FROM public.ca_drift_incidents i
   WHERE m.verdict = 'agents' AND i.id = m.incident_id AND i.status <> 'resolved' AND i.last_seen_at > m.decided_at;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  -- Sent while it was small and large now: fn_ca_incident_notify names it anew.
  FOR x IN SELECT m.incident_id, m.notify_kind, m.headline, m.senior_only, abs(i.discrepancy_amount) AS now_amount
             FROM smarter_private.ca_money_second_readings m JOIN public.ca_drift_incidents i ON i.id = m.incident_id
            WHERE m.verdict = 'page' AND m.first_amount < v_large AND abs(i.discrepancy_amount) >= v_large AND i.status <> 'resolved'
            LIMIT 10 FOR UPDATE OF m SKIP LOCKED LOOP
    UPDATE smarter_private.ca_money_second_readings m SET first_amount = x.now_amount, note = 'It has grown since he was told.' WHERE m.incident_id = x.incident_id;
    PERFORM public.fn_ca_incident_notify(x.incident_id, x.notify_kind, x.headline, x.senior_only);
    v_n := v_n + 1;
  END LOOP;
  DELETE FROM smarter_private.ca_money_second_readings m
   WHERE m.incident_id IN (SELECT o.incident_id FROM smarter_private.ca_money_second_readings o
                            WHERE o.decided_at < clock_timestamp() - interval '30 days'
                              AND NOT EXISTS (SELECT 1 FROM public.ca_drift_incidents i WHERE i.id = o.incident_id AND i.status <> 'resolved')
                            ORDER BY o.decided_at LIMIT 100);
  RETURN v_n;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_findings_again() FROM PUBLIC, anon, authenticated;

-- The next finding to decide: one whose time has come, or that is large or has
-- grown while it waited.
CREATE OR REPLACE FUNCTION smarter_private.ca_money_finding_next(p_tried uuid[])
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT m.incident_id
    FROM smarter_private.ca_money_second_readings m
   CROSS JOIN smarter_private.ca_money_page_terms() t
    LEFT JOIN public.ca_drift_incidents i ON i.id = m.incident_id
   WHERE m.decided_at IS NULL AND NOT m.incident_id = ANY (p_tried)
     AND (m.due_at <= clock_timestamp() OR abs(i.discrepancy_amount) >= t.large_amount
          OR (i.occurrences > m.first_occurrences AND abs(i.discrepancy_amount) > m.first_amount))
   ORDER BY abs(COALESCE(i.discrepancy_amount, 0)) >= t.large_amount DESC, m.due_at LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_finding_next(uuid[]) FROM PUBLIC, anon, authenticated;

-- Reads what is due, each finding in a transaction of its own, and sends its page
-- in the same round. transaction_timeout ends a reading that hangs: nothing else
-- can end one statement inside a CALL. It ends the session too, and the next round
-- starts a new one ten seconds later.
CREATE OR REPLACE PROCEDURE smarter_private.ca_money_findings_round()
 LANGUAGE plpgsql
AS $procedure$
DECLARE
  v_began timestamptz := pg_catalog.clock_timestamp();
  v_limit text := (SELECT (pg_catalog.date_part('epoch', t.reading_limit) * 1000)::integer::text FROM smarter_private.ca_money_page_terms() t);
  v_can_end boolean := pg_catalog.current_setting('transaction_timeout', true) IS NOT NULL;
  v_tried uuid[] := '{}';
  v_id uuid;
BEGIN
  BEGIN
    PERFORM smarter_private.ca_money_findings_again();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'money findings that came back were not read: %', SQLERRM;
  END;
  COMMIT;
  LOOP
    v_id := smarter_private.ca_money_finding_next(v_tried);
    EXIT WHEN v_id IS NULL OR pg_catalog.clock_timestamp() - v_began > interval '15 seconds';
    v_tried := v_tried || v_id;
    IF v_can_end THEN PERFORM pg_catalog.set_config('transaction_timeout', v_limit, false); END IF;
    COMMIT;
    BEGIN
      PERFORM smarter_private.ca_money_finding_decide(v_id, false);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'money finding % is left to the next round: %', v_id, SQLERRM;
    END;
    IF v_can_end THEN PERFORM pg_catalog.set_config('transaction_timeout', '0', false); END IF;
    COMMIT;
  END LOOP;
  IF pg_catalog.cardinality(v_tried) > 0 THEN CALL smarter_private.ca_owner_pages_drain(); END IF;
END;
$procedure$;
REVOKE ALL ON PROCEDURE smarter_private.ca_money_findings_round() FROM PUBLIC, anon, authenticated;

-- The second path: a finding whose reading is overdue is sent as it is.
CREATE OR REPLACE FUNCTION smarter_private.ca_money_findings_overdue()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_id uuid;
  v_sent integer := 0;
BEGIN
  FOR v_id IN SELECT m.incident_id FROM smarter_private.ca_money_second_readings m
               WHERE m.decided_at IS NULL AND m.due_at < clock_timestamp() - (SELECT t.overdue_after FROM smarter_private.ca_money_page_terms() t)
               ORDER BY m.due_at LIMIT 20 LOOP
    IF smarter_private.ca_money_finding_decide(v_id, true) THEN v_sent := v_sent + 1; END IF;
  END LOOP;
  RETURN v_sent;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_findings_overdue() FROM PUBLIC, anon, authenticated;

SELECT pg_temp.ca_money_subst('public.fn_ca_incident_notify(uuid,text,text,boolean)'::regprocedure,
  ARRAY[$o1$  v_is_diamond_rule boolean;
BEGIN$o1$, $o2$  v_is_liveness := COALESCE(inc.source, '') = ANY (v_liveness);$o2$,
  $o3$  SELECT name INTO club_name  FROM public.clubs  WHERE id = inc.club_id;$o3$,
  $o4$               || COALESCE('|' || COALESCE(inc.tournament_id, inc.table_id)::text, '');
$o4$],
  ARRAY[$n1$  v_is_diamond_rule boolean;
  v_gate jsonb;
BEGIN$n1$, $n2$  /* A CHECK THAT FOUND ROWS IS NOT A ZERO (2027-01-01). The hourly sweep files
     every critical check without an amount, so a jackpot share or a rakeback
     payment sent to the wrong player read as "nothing is unaccounted for" and
     was kept from him. A check added to the sweep is covered by its name. */
  v_is_liveness := COALESCE(inc.source, '') = ANY (v_liveness) OR starts_with(COALESCE(inc.source, ''), 'fn_ca_conservation_sweep:');$n2$,
  $n3$  /* A_MONEY_ALERT_PROVES_ITSELF_20270101. Two messages in ten hours said money
     was wrong and it was not. What his check finds once is read a second time
     before he hears of it, and the incident is open for the agents meanwhile.
     An escalation (the kill switch) is its own judgement and is not held. */
  IF v_kind = 'raised' THEN
    v_gate := smarter_private.ca_money_page_gate(inc, p_kind, p_headline, p_senior_only);
    IF NOT COALESCE((v_gate ->> 'page')::boolean, true) THEN
      INSERT INTO public.ca_incident_events (incident_id, kind, detail)
      VALUES (inc.id, 'notify_withheld', jsonb_build_object('reason', v_gate ->> 'reason', 'kind', v_kind, 'severity', inc.severity,
                'discrepancy', inc.discrepancy_amount, 'headline', left(p_headline, 110)));
      RETURN 0;
    END IF;
  END IF;

  SELECT name INTO club_name  FROM public.clubs  WHERE id = inc.club_id;$n3$,
  $n4$               || COALESCE('|' || COALESCE(inc.tournament_id, inc.table_id)::text, '')
               -- Small when he was told and large now is news.
               || CASE WHEN abs(inc.discrepancy_amount) >= (SELECT t.large_amount FROM smarter_private.ca_money_page_terms() t) THEN '|large' ELSE '' END;
  body := left(body, 400) || COALESCE(' ' || (v_gate ->> 'note'), '');
$n4$]);

-- Ten findings in two minutes silence the rest. A large one is not one of them.
SELECT pg_temp.ca_money_subst('public.fn_ca_raise_drift_incident(text,text,text,text,numeric,numeric,numeric,text,text,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid[],uuid[],text,boolean,jsonb)'::regprocedure,
  ARRAY[$o1$       WHERE created_at > now() - interval '2 minutes') >= 10 THEN$o1$],
  ARRAY[$n1$       WHERE created_at > now() - interval '2 minutes') >= 10
       AND abs(COALESCE(p_discrepancy, 0)) < (SELECT t.large_amount FROM smarter_private.ca_money_page_terms() t) THEN$n1$]);

-- The ten second job sends a finding whose reading is overdue, then the pages, and
-- only then reads findings again: no page waits behind a reading that is not running yet.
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
  BEGIN
    PERFORM smarter_private.ca_money_findings_overdue();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'overdue money findings were not sent: %', SQLERRM;
  END;
  COMMIT;
  CALL smarter_private.ca_owner_pages_drain();
  BEGIN
    PERFORM smarter_private.ca_owner_slow_hands_update();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'the summary of slow hands was not updated: %', SQLERRM;
  END;
  COMMIT;
  CALL smarter_private.ca_money_findings_round();
  IF v_error IS NOT NULL THEN
    RAISE EXCEPTION 'fn_ca_bulk_read_gives_way failed: %', v_error;
  END IF;
END;
$procedure$;
REVOKE ALL ON PROCEDURE smarter_private.ca_ten_second_round() FROM PUBLIC, anon, authenticated;

-- The hourly watch sends what the job left, and says what has waited.
SELECT pg_temp.ca_money_subst('smarter_private.ca_owner_pages_overdue()'::regprocedure,
  ARRAY[$o1$  PERFORM smarter_private.ca_owner_pages_say_waiting(v_reason);$o1$],
  ARRAY[$n1$  PERFORM smarter_private.ca_owner_pages_say_waiting(v_reason);
  PERFORM smarter_private.ca_money_findings_overdue();$n1$]);
SELECT pg_temp.ca_money_subst('smarter_private.ca_owner_pages_waiting_reason()'::regprocedure,
  ARRAY[$o1$      THEN 'the ten second job does not send pages' END,$o1$],
  ARRAY[$n1$      THEN 'the ten second job does not send pages' END,
    (SELECT format('%s money finding(s) have waited for a second reading since %s', count(*), min(m.due_at))
       FROM smarter_private.ca_money_second_readings m
      WHERE m.decided_at IS NULL AND m.due_at < clock_timestamp() - interval '5 minutes' HAVING count(*) > 0),$n1$]);

-- The weekly drill: one that stands, one that is gone, one with nothing missing,
-- one that cannot be read, and a large one.
SELECT pg_temp.ca_money_subst('public.fn_ca_alert_route_drill()'::regprocedure,
  ARRAY[$o0$  v_named record;
$o0$, $o1$    -- 13. A_SECOND_GAME_IS_NEVER_HIDDEN_20270101. A second slow game and a$o1$],
  ARRAY[$n0$  v_named record;
  v_finding uuid;
$n0$, $n1$    -- 14. A_MONEY_ALERT_PROVES_ITSELF_20270101.
    v_note := NULL;
    FOR v_named IN SELECT * FROM (VALUES
        ('stands', 5::numeric, '{"state": "stands", "amount": 5}'::jsonb, false, true),
        ('gone', 5, '{"state": "gone"}', false, false),
        ('zero', 5, '{"state": "stands", "amount": 0}', false, false),
        ('unread', 5, '{"state": "unreadable"}', false, true),
        ('large', 5000, '{"state": "gone"}', true, true)) AS t(name, amount, answer, at_once, sent)
    LOOP
      v_finding := gen_random_uuid();
      INSERT INTO public.ca_drift_incidents (id, classification, severity, layer, source, dedupe_key, discrepancy_amount, suspected_cause, metadata)
      VALUES (v_finding, 'unknown', 'critical', 'ledger', 'money-alert-drill', 'money-alert-drill:' || v_stamp || ':' || v_named.name, v_named.amount, 'Drill',
              jsonb_build_object('drill', true, 'second_reading', v_named.answer));
      PERFORM public.fn_ca_incident_notify(v_finding, 'notified', 'Drill', false);
      IF EXISTS (SELECT 1 FROM public.notifications n WHERE n.data ->> 'incident_id' = v_finding::text AND n.created_at >= now()) IS DISTINCT FROM v_named.at_once THEN
        v_note := concat_ws('; ', v_note, format('a money finding (%s) was%s sent at its first reading', v_named.name, CASE WHEN v_named.at_once THEN ' not' ELSE '' END));
      END IF;
      PERFORM smarter_private.ca_money_finding_decide(v_finding, false);
      IF EXISTS (SELECT 1 FROM public.notifications n WHERE n.data ->> 'incident_id' = v_finding::text AND n.created_at >= now()) IS DISTINCT FROM v_named.sent THEN
        v_note := concat_ws('; ', v_note, format('a money finding (%s) was%s sent after its second reading', v_named.name, CASE WHEN v_named.sent THEN ' not' ELSE '' END));
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.ca_drift_incidents d WHERE d.id = v_finding AND d.status <> 'resolved') THEN
        v_note := concat_ws('; ', v_note, format('a money finding (%s) is not open for the agents', v_named.name));
      END IF;
    END LOOP;
    v_ok := v_note IS NULL;
    v_results := v_results || jsonb_build_object('arm', 'a_money_alert_proves_itself', 'ok', v_ok,
      'note', COALESCE(v_note, 'a finding was sent after a second reading found it, one that was gone or had nothing missing was not, one that could not be read was, and a large one was sent at once'));
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'a_money_alert_proves_itself'); END IF;

    -- 13. A_SECOND_GAME_IS_NEVER_HIDDEN_20270101. A second slow game and a$n1$]);

DO $declare$
BEGIN
  PERFORM public.fn_ca_declare_guard_redefinition('fn_ca_raise_drift_incident', 'migration 20270101170500_a_money_alert_proves_itself_before_it_reaches_the_owner');
  PERFORM public.fn_ca_declare_guard_redefinition('fn_ca_incident_notify', 'migration 20270101170500_a_money_alert_proves_itself_before_it_reaches_the_owner');
END $declare$;

-- @probe-for: public.fn_ca_incident_notify
-- @probe-for: public.fn_ca_raise_drift_incident
-- @probe-for: public.fn_ca_alert_route_drill
-- @probe-for: smarter_private.ca_money_page_terms
-- @probe-for: smarter_private.ca_money_second_look_after
-- @probe-for: smarter_private.ca_money_rows_amount
-- @probe-for: smarter_private.ca_money_finding_is_test_only
-- @probe-for: smarter_private.ca_money_finding_read
-- @probe-for: smarter_private.ca_money_page_gate
-- @probe-for: smarter_private.ca_money_finding_decide
-- @probe-for: smarter_private.ca_money_findings_again
-- @probe-for: smarter_private.ca_money_finding_next
-- @probe-for: smarter_private.ca_money_findings_overdue
-- @probe-for: smarter_private.ca_owner_pages_overdue
-- @probe-for: smarter_private.ca_owner_pages_waiting_reason
-- @probe-exempt: smarter_private.ca_money_findings_round a procedure that commits cannot run inside a migration; the probe calls every function it calls
-- @probe-exempt: smarter_private.ca_ten_second_round a procedure that commits cannot run inside a migration; the probe calls every function it gains
DO $probe$
DECLARE
  v_run jsonb;
  v_bad text;
  v_inc public.ca_drift_incidents;
  v_read jsonb;
  v_n integer;
BEGIN
  v_run := public.fn_ca_alert_route_drill();
  SELECT string_agg(f, ', ') INTO v_bad FROM jsonb_array_elements_text(v_run->'failing') f
   WHERE f <> 'alertmanager_delivered_recently';
  IF jsonb_array_length(v_run->'results') < 15 THEN
    RAISE EXCEPTION 'the alert route drill did not run every arm: %', v_run->'results';
  END IF;
  -- A copy of the schema with nobody to tell has no route to prove.
  IF v_bad IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.ca_incident_recipients r
                  WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL)
     AND EXISTS (SELECT 1 FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') THEN
    RAISE EXCEPTION 'the alert route drill does not pass on the installed route: % (%)', v_bad, v_run->'results';
  END IF;
  -- The query of a real check is found in the installed sweep and runs.
  v_inc.source := 'fn_ca_conservation_sweep:fn_ca_jackpot_payout_check';
  v_inc.metadata := '{}'::jsonb;
  v_read := smarter_private.ca_money_finding_read(v_inc);
  IF v_read ->> 'state' NOT IN ('gone', 'stands') OR smarter_private.ca_money_finding_is_test_only(v_inc, NULL) THEN
    RAISE EXCEPTION 'a check of the sweep cannot be read again: %', v_read;
  END IF;
  IF smarter_private.ca_money_rows_amount('[{"owed": 2, "found": 0.5}]') <> 1.5
     OR smarter_private.ca_money_second_look_after('fn_ca_supply_snapshot', '{}') IS NOT NULL
     OR (SELECT t.large_amount FROM smarter_private.ca_money_page_terms() t) <> 1000 THEN
    RAISE EXCEPTION 'the terms of a money page are not the ones written here';
  END IF;
  v_n := smarter_private.ca_money_findings_again() + smarter_private.ca_money_findings_overdue();
  PERFORM smarter_private.ca_money_finding_next('{}');
  v_bad := concat_ws('; ', smarter_private.ca_owner_pages_overdue(), smarter_private.ca_owner_pages_waiting_reason());
  PERFORM smarter_private.ca_money_page_gate(NULL, NULL, NULL, NULL);
  PERFORM smarter_private.ca_money_finding_decide(gen_random_uuid(), true);
  PERFORM public.fn_ca_raise_drift_incident('money-alert-drill', 'unknown', 'info', 'probe-money-alert', 1);
  PERFORM public.fn_ca_incident_notify(gen_random_uuid(), 'notified', 'probe', false);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_incident_notify(uuid,text,text,boolean)', '8b236477e18c7d206a87ba12693a47de'),
    ('public.fn_ca_raise_drift_incident(text,text,text,text,numeric,numeric,numeric,text,text,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid[],uuid[],text,boolean,jsonb)', '9af78a29adc7912fa203448af0348212'),
    ('public.fn_ca_alert_route_drill()', 'cdcd78aff7f1b07e8cfeb7e46985cf3e'),
    ('smarter_private.ca_ten_second_round()', '736bfa0a8f6a8ea78c0c9e62b150bd81'),
    ('smarter_private.ca_owner_pages_overdue()', '19f83c9e8aa67e99b3a9cd37684257ee'),
    ('smarter_private.ca_owner_pages_waiting_reason()', 'bcab6b074fc1798e02e78fd43a7520fc')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'A_MONEY_ALERT_PROVES_ITSELF_20270101: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
