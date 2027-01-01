-- 20270101062111_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql
--
-- A RESOLVE NEVER WAITS, AND A SECOND GAME IS NEVER HIDDEN (owner order, Dan,
-- 2026-12-31 22:49 Chicago: finish everything and harden it). Installs after
-- 20270101051111_an_alert_never_holds_up_the_write_that_raised_it.
--
-- WHAT WAS TRUE.
--   1. Money and game writes also RESOLVE alerts. The statement trigger of
--      public.financial_alerts then took the lock of the cause group and the
--      incident's row without a limit, inside the write. A payout that closed
--      an alert waited for any open transaction that held the same incident.
--      When it lost a deadlock instead, the incident stayed open: the error was
--      written down and nothing tried again.
--   2. The held day trigger passed a lock error on to the stage write itself.
--   3. Hand delay was limited per kind. On 2026-12-31 the Nightly used the limit
--      at 8:44 PM, and the delays at PLO4 0.25/0.50 Classic and PLO5 1/2 Madness
--      were not sent. The watch behind it also keeps one open alert per kind and
--      shape of hand, so a second slow game of the same shape was never raised.
--   4. Money was limited per kind too: a second, different problem within three
--      hours was not sent. And two findings that differ only by their tournament
--      or table were one finding to the page ledger, so the second was filed as
--      already reported while the first was open.
--
-- WHAT THIS CHANGES (one transaction; no chips, seats, rosters or tournaments):
--   The roll-up keeps its text in smarter_private.ca_alert_resolution_roll_up.
--     The trigger runs it with a 50 ms limit, so nothing changes for a resolve
--     that meets no lock. One that does queues the resolved alerts, and the ten
--     second job closes the incident after the commit.
--   The held day trigger has the same limit and queue, and never fails the
--     stage write.
--   Hand delay pages once per game in three hours, and money once per problem by
--     the rules it had. Both join the storm summary. A delay at a table that is
--     not his is still sent without its name; all of those share one limit.
--   The watch opens an alert for each game that is proven slow: the slowest one,
--     as before, and any other that holds two of the five slowest hands.
--   A finding about one tournament or table is paged for that game.
--
-- Messenger: this file sends nothing.
--
-- @replaces-md5: public.fn_ca_alert_resolution_reaches_the_incident()=e19410d31e3746dc7a6045deff2817ca
-- @replaces-md5: smarter_private.ca_tournament_day_held_trigger()=8fe7e9c43bb51cfc405fbae2dd713871
-- @replaces-md5: smarter_private.ca_incident_raise_file(bigint)=4caf3b7d085c4d02548c13d220e3d6c4
-- @replaces-md5: public.fn_ca_a_real_alert_reaches_the_owner()=91c50c3508f6fc698b2373d2f6244153
-- @replaces-md5: public.fn_ca_incident_notify(uuid,text,text,boolean)=2d3c99b038cac9c18db5842c5832e0be
-- @replaces-md5: public.fn_ca_hand_gap_watch(timestamp with time zone)=2a12d24edd75c871f9ce783ea8e9c24b
-- @replaces-md5: public.fn_ca_alert_route_drill()=100744b9efdc0e330a4f9ca2b738b500
-- @replaces-md5: smarter_private.ca_owner_storm_text(text,text[])=cb954b5973a641dd033666382d8ea6b4
-- @replaces-md5: smarter_private.ca_owner_summary_adds(bigint,text[])=0daa3de633d61aa5797e7d22c12c0021
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_alert_resolution_reaches_the_incident()'::regprocedure)) = '41d146b4e25db515b928270ab0ae04fb'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_tournament_day_held_trigger()'::regprocedure)) = 'b1d61bee67dca43f71534a6391894914'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_incident_raise_file(bigint)'::regprocedure)) = 'd01ba42280d563d5873c94321b2cdfe5'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) = '2f6776ee965aa6c3c2756093c2035e7d'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_incident_notify(uuid,text,text,boolean)'::regprocedure)) = '163fe1a18fb36232f1919d72804148f4'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_hand_gap_watch(timestamp with time zone)'::regprocedure)) = 'b5df6144dd9730f0860eab6e6ed4d818'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_alert_route_drill()'::regprocedure)) = 'd825a3f8b57a130cbb1745445782ee5c'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_storm_text(text,text[])'::regprocedure)) = '828945e1a11a82a248c6ffbfa580df47'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_summary_adds(bigint,text[])'::regprocedure)) = '3b8ae529099ad20d6d21dc08d189d458'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_alert_resolution_roll_up(jsonb)'::regprocedure)) = 'bdd509be7111770539126067edf6050c'
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.ca_alert_resolution_roll_up(jsonb)', 'EXECUTE')
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.ca_owner_problem_keys(text,text,jsonb,jsonb,text,text)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_alert_resolution_reaches_the_incident()', 'e19410d31e3746dc7a6045deff2817ca'),
    ('smarter_private.ca_tournament_day_held_trigger()', '8fe7e9c43bb51cfc405fbae2dd713871'),
    ('smarter_private.ca_incident_raise_file(bigint)', '4caf3b7d085c4d02548c13d220e3d6c4'),
    ('public.fn_ca_a_real_alert_reaches_the_owner()', '91c50c3508f6fc698b2373d2f6244153'),
    ('public.fn_ca_incident_notify(uuid,text,text,boolean)', '2d3c99b038cac9c18db5842c5832e0be'),
    ('public.fn_ca_hand_gap_watch(timestamp with time zone)', '2a12d24edd75c871f9ce783ea8e9c24b'),
    ('public.fn_ca_alert_route_drill()', '100744b9efdc0e330a4f9ca2b738b500'),
    ('smarter_private.ca_owner_storm_text(text,text[])', 'cb954b5973a641dd033666382d8ea6b4'),
    ('smarter_private.ca_owner_summary_adds(bigint,text[])', '0daa3de633d61aa5797e7d22c12c0021')
  ) AS installed(signature, pre) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pre THEN
      RAISE EXCEPTION 'A_RESOLVE_NEVER_WAITS_20270101: pre-image drift on %', r.signature;
    END IF;
  END LOOP;
END
$pre$;

-- The installed texts are changed at their anchors and pinned on both sides.
CREATE FUNCTION pg_temp.ca_resolve_subst(p_signature regprocedure, p_old text[], p_new text[], p_times integer[] DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $h$
DECLARE
  v_def text := pg_get_functiondef(p_signature);
BEGIN
  FOR i IN 1..array_length(p_old, 1) LOOP
    IF (length(v_def) - length(replace(v_def, p_old[i], ''))) / length(p_old[i]) <> COALESCE(p_times[i], 1) THEN
      RAISE EXCEPTION 'A_RESOLVE_NEVER_WAITS_20270101: anchor % of % is not there as often as expected', i, p_signature;
    END IF;
    v_def := replace(v_def, p_old[i], p_new[i]);
  END LOOP;
  EXECUTE v_def;
END $h$;

-- The roll-up as it was, reading the resolved alerts from its argument. A lock
-- error leaves it, for the caller to queue; every other error is written down
-- as before.
DO $rollup$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_alert_resolution_reaches_the_incident()'::regprocedure);
  v_from integer := strpos(v_def, E'  IF TG_LEVEL <> ''STATEMENT''');
  v_mark constant text := E'  IF v_n = 0 THEN RETURN NULL; END IF;\n';
  v_to integer := strpos(v_def, v_mark) + length(v_mark);
  v_cancel constant text := 'WHEN query_canceled THEN RAISE;';
BEGIN
  IF v_from = 0 OR v_to <= v_from
     OR (length(v_def) - length(replace(v_def, v_cancel, ''))) / length(v_cancel) <> 4 THEN
    RAISE EXCEPTION 'A_RESOLVE_NEVER_WAITS_20270101: the roll-up does not have the expected text';
  END IF;
  v_def := left(v_def, v_from - 1) || $n$  SELECT count(*), min(r.key),
         jsonb_object_agg('financial_alerts:' || (r.value ->> 's') || c_sep || 'fa:' || (r.value ->> 's') || ':' || (r.value ->> 'h'), true),
         array_agg(DISTINCT 'financial_alerts:' || (r.value ->> 's'))
    INTO v_n, v_first, v_pairs, v_isources
    FROM jsonb_each(p_resolved) r;
  IF v_n = 0 THEN RETURN; END IF;
  v_set := p_resolved;
$n$ || substr(v_def, v_to);
  v_def := replace(v_def, v_cancel, 'WHEN query_canceled OR lock_not_available OR deadlock_detected THEN RAISE;');
  v_def := replace(v_def, E'  RETURN NULL;\n', E'  RETURN;\n');
  v_def := replace(v_def, E'FUNCTION public.fn_ca_alert_resolution_reaches_the_incident()\n RETURNS trigger',
                          E'FUNCTION smarter_private.ca_alert_resolution_roll_up(p_resolved jsonb)\n RETURNS void');
  EXECUTE v_def;
END $rollup$;
REVOKE ALL ON FUNCTION smarter_private.ca_alert_resolution_roll_up(jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_ca_alert_resolution_reaches_the_incident()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET lock_timeout TO '50ms'
AS $function$
/* A RESOLVE NEVER WAITS (2027-01-01). The statement that resolves an alert can
   be a payout or a hand. It reads what it resolved once, as before, and rolls it
   up into the incidents. Another open transaction may own one of them: then the
   resolved alerts are queued in this same transaction and the ten second job
   rolls them up after the commit. */
DECLARE
  v_resolved jsonb; v_state text; v_msg text;
BEGIN
  IF TG_LEVEL <> 'STATEMENT' OR TG_OP <> 'UPDATE' OR TG_WHEN <> 'AFTER'
     OR TG_TABLE_SCHEMA <> 'public' OR TG_TABLE_NAME <> 'financial_alerts' THEN
    RAISE EXCEPTION 'fn_ca_alert_resolution_reaches_the_incident must be bound AFTER UPDATE FOR EACH STATEMENT on public.financial_alerts';
  END IF;

  SELECT jsonb_object_agg(n.id::text, jsonb_build_object('s', n.source,
           'h', md5(public.fn_ca_normalize_alert_text(left(n.message,200)) || '|' ||
                    public.fn_ca_normalize_alert_text(left(COALESCE(n.context->>'error',''),200))),
           'ra', n.resolved_at, 'rn', n.resolution))
    INTO v_resolved
    FROM ca_alert_resolution_new n JOIN ca_alert_resolution_old o ON o.id = n.id
   WHERE COALESCE(n.resolved,false) AND NOT COALESCE(o.resolved,false);
  IF v_resolved IS NULL THEN RETURN NULL; END IF;

  BEGIN
    PERFORM smarter_private.ca_alert_resolution_roll_up(v_resolved);
  EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
    INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES (jsonb_build_object('resolved_alerts', v_resolved));
  END;
  RETURN NULL;
EXCEPTION
  WHEN query_canceled THEN RAISE;
  WHEN OTHERS THEN
  -- Never roll back the resolve that triggered us, and never disappear either.
  GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
  BEGIN
    INSERT INTO public.ca_incident_file_failures
      (source, dedupe_key, classification, severity, discrepancy, sqlstate, message)
    VALUES ('fn_ca_alert_resolution_reaches_the_incident', 'propagate:alert->incident:statement',
            'unknown', 'warning', 0, v_state,
            'a resolved alert did not close the incident mirroring it: ' || v_msg);
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  RAISE WARNING 'fn_ca_alert_resolution_reaches_the_incident failed: %', v_msg;
  RETURN NULL;
END $function$;
REVOKE EXECUTE ON FUNCTION public.fn_ca_alert_resolution_reaches_the_incident() FROM PUBLIC, anon, authenticated;

-- A held or reopened tournament day. The stage write never waits for its alert
-- and never fails with it.
CREATE OR REPLACE FUNCTION smarter_private.ca_tournament_day_held_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
 SET lock_timeout TO '50ms'
AS $function$
BEGIN
  BEGIN
    PERFORM smarter_private.ca_tournament_day_held_signal(NEW.kind, NEW.id, NEW.tournament_id, NEW.stage_no, NEW.facts);
  EXCEPTION
    WHEN lock_not_available OR deadlock_detected OR serialization_failure THEN
      -- The receipt is the truth; the ten second job says it after the commit.
      INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES (jsonb_build_object('day_held', NEW.id));
    WHEN OTHERS THEN
      RAISE WARNING 'ca_tournament_day_held_trigger failed for %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ca_tournament_day_held_trigger could not queue %: %', NEW.id, SQLERRM;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_tournament_day_held_trigger() FROM PUBLIC, anon, authenticated;

-- The same queue files both.
SELECT pg_temp.ca_resolve_subst('smarter_private.ca_incident_raise_file(bigint)'::regprocedure,
  ARRAY[$o1$  v_failing boolean;
BEGIN
$o1$, $o2$    -- An incident closes when its alert does.$o2$],
  ARRAY[$n1$  v_failing boolean;
  v_rolled jsonb;
  v_day record;
  v_later record;
BEGIN
$n1$, $n2$    -- Alerts that were resolved while their incident was locked. One that is
    -- open again closes nothing.
    IF q.args ? 'resolved_alerts' THEN
      SELECT jsonb_object_agg(r.key, r.value) INTO v_rolled
        FROM jsonb_each(q.args -> 'resolved_alerts') r JOIN public.financial_alerts a ON a.id = r.key::uuid
       WHERE a.resolved;
      IF v_rolled IS NOT NULL THEN PERFORM smarter_private.ca_alert_resolution_roll_up(v_rolled); END IF;
      RETURN NULL;
    END IF;

    -- A tournament day: what its receipts say now.
    IF q.args ? 'day_held' THEN
      SELECT t.* INTO v_day FROM public.tournament_stage_transitions t WHERE t.id = (q.args ->> 'day_held')::uuid;
      IF NOT FOUND THEN RETURN NULL; END IF;
      SELECT t.* INTO v_later FROM public.tournament_stage_transitions t
       WHERE t.tournament_id = v_day.tournament_id AND t.stage_no = v_day.stage_no AND t.kind IN ('blocked', 'unblocked')
         AND t.created_at > v_day.created_at ORDER BY t.created_at DESC LIMIT 1;
      IF v_later.kind = 'unblocked' THEN RETURN NULL; END IF;
      PERFORM smarter_private.ca_tournament_day_held_signal(v_day.kind, v_day.id, v_day.tournament_id, v_day.stage_no, v_day.facts);
      IF v_later.kind = 'blocked' AND v_day.kind = 'unblocked' THEN
        -- Reopening closed every hold of this day; the newer one still stands.
        PERFORM smarter_private.ca_tournament_day_held_signal(v_later.kind, v_later.id, v_later.tournament_id, v_later.stage_no, v_later.facts);
      END IF;
      RETURN NULL;
    END IF;

    -- An incident closes when its alert does.$n2$]);

-- What a slow hand or a money alert is about: the game it names, else the
-- finding, else the alert. A slow table that is not his has one name for all.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_problem_keys(
  p_kind text, p_alertname text, p_payload jsonb, p_subject jsonb, p_table_id text, p_tournament_id text)
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT ARRAY[p_kind || ':' || CASE
      WHEN p_kind = 'hand_delay' AND p_subject ? 'outside_owners_clubs' THEN 'elsewhere'
      ELSE COALESCE(
        NULLIF(btrim(p_tournament_id), ''),
        (SELECT tb.tournament_id::text FROM public.tables tb
          WHERE tb.id = CASE WHEN pg_input_is_valid(COALESCE(p_table_id, ''), 'uuid') THEN p_table_id::uuid END),
        NULLIF(btrim(p_table_id), ''),
        NULLIF(btrim(p_payload #>> '{original_notification,data,finding_key}'), ''),
        p_alertname) END];
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_problem_keys(text, text, jsonb, jsonb, text, text) FROM PUBLIC, anon, authenticated;

SELECT pg_temp.ca_resolve_subst('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure,
  ARRAY[$o1$  -- A_FROZEN_TOURNAMENT_REACHES_THE_OWNER_20261230 (owner order 2026-12-30:$o1$,
        $o2$  IF v_page AND v_kind IN ('tournament_frozen', 'settlement_blocked', 'dealing', 'stage_held') THEN$o2$],
  ARRAY[$n1$  -- A_SECOND_GAME_IS_NEVER_HIDDEN_20270101 (2026-12-31: the Nightly used the
  -- limit of hand delay, and two slow cash tables were not sent). One slow game
  -- is sent once in three hours, whatever its hands are. A money problem keeps
  -- the three quiet hours and the twelve hour reminder, each problem its own.
  IF v_kind IN ('hand_delay', 'money') THEN
    IF v_kind = 'hand_delay' THEN
      BEGIN
        v_subject := smarter_private.ca_owner_alert_subject(NEW.alertname, v_table_id::uuid, v_tournament_id::uuid);
      EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
          RAISE;
        END IF;
        v_subject := '{"outside_owners_clubs": 1}'::jsonb;
        RAISE WARNING 'owner page % could not read whose slow table it is: %', NEW.id, SQLERRM;
      END;
    END IF;
    BEGIN
      v_keys := smarter_private.ca_owner_problem_keys(v_kind, NEW.alertname, NEW.payload, v_subject, v_table_id, v_tournament_id);
      SELECT m.may_page, m.told_before, m.pages INTO v_may_page, v_told_before, v_game_pages
        FROM smarter_private.ca_owner_games_may_page(v_kind, v_keys, v_now,
               CASE WHEN v_kind = 'hand_delay' THEN c_new_episode ELSE c_reminder END,
               CASE WHEN v_kind = 'money' THEN c_new_episode END) m;
      v_page := v_may_page;
      v_same_subject := v_told_before;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_page := true;
      RAISE WARNING 'owner page % could not read the limit of its problem: %', NEW.id, SQLERRM;
    END;
    BEGIN
      PERFORM smarter_private.ca_owner_games_fired(v_kind, v_keys, v_now);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      RAISE WARNING 'owner page % could not remember that its problem fired: %', NEW.id, SQLERRM;
    END;
  END IF;

  -- A_FROZEN_TOURNAMENT_REACHES_THE_OWNER_20261230 (owner order 2026-12-30:$n1$,
        $n2$  IF v_page AND v_kind IN ('tournament_frozen', 'settlement_blocked', 'dealing', 'stage_held', 'hand_delay', 'money') THEN$n2$]);

-- The summary's words for the two.
SELECT pg_temp.ca_resolve_subst('smarter_private.ca_owner_storm_text(text,text[])'::regprocedure,
  ARRAY[$o1$           CASE WHEN i.id = 'cash' THEN 'Cash tables'
$o1$, $o2$                ELSE format('a game that could not be read (%s)', left(i.id, 8)) END$o2$,
        $o3$          ELSE CASE WHEN w.total = 1 THEN ' Game Has Stopped'$o3$],
  ARRAY[$n1$           CASE WHEN i.id = 'cash' THEN 'Cash tables'
                WHEN g.game = 'hand_delay:elsewhere' THEN 'Another table on the floor'
$n1$, $n2$                WHEN p_kind = 'money' AND NOT pg_input_is_valid(i.id, 'uuid') THEN left(initcap(btrim(regexp_replace(regexp_replace(
                       regexp_replace(substr(g.game, 7), '\|.*$', ''), '[0-9a-f]{8}-[0-9a-f-]{27}|\mfn_(ca_)?', '', 'gi'), '[\s_:.-]+', ' ', 'g'))), 80)
                ELSE format('a game that could not be read (%s)', left(i.id, 8)) END$n2$,
        $n3$          WHEN 'hand_delay' THEN CASE WHEN w.total = 1 THEN ' Game Has Slow Hands' ELSE ' Games Have Slow Hands' END
          WHEN 'money' THEN CASE WHEN w.total = 1 THEN ' Money Check Failed' ELSE ' Money Checks Failed' END
          ELSE CASE WHEN w.total = 1 THEN ' Game Has Stopped'$n3$]);
SELECT pg_temp.ca_resolve_subst('smarter_private.ca_owner_summary_adds(bigint,text[])'::regprocedure,
  ARRAY[$o1$E'\nOpen: https://smarter.poker/hub/club-arena',$o1$],
  ARRAY[$n1$E'\nOpen: https://smarter.poker/hub/club-arena' || CASE WHEN p.kind = 'money' THEN '/financial-incidents' ELSE '' END,$n1$]);

-- A finding about one tournament or table is its own finding.
SELECT pg_temp.ca_resolve_subst('public.fn_ca_incident_notify(uuid,text,text,boolean)'::regprocedure,
  ARRAY[$o1$                                        inc.club_id, inc.union_id);
$o1$],
  ARRAY[$n1$                                        inc.club_id, inc.union_id)
               /* A SECOND GAME IS NEVER HIDDEN (2027-01-01). The key drops the
                  ids of a finding, so the same fault in another tournament
                  was already reported. */
               || COALESCE('|' || COALESCE(inc.tournament_id, inc.table_id)::text, '');
$n1$]);

-- The watch: one open alert per slow game, not per shape of hand.
SELECT pg_temp.ca_resolve_subst('public.fn_ca_hand_gap_watch(timestamp with time zone)'::regprocedure,
  ARRAY[
$o1$  v_hands_15m int; v_slow_15m int;$o1$,
$o2$    CONTINUE WHEN EXISTS (SELECT 1 FROM public.financial_alerts fa
                           WHERE fa.source = c_source AND NOT fa.resolved
                             AND (fa.severity = 'critical' OR v_severity = 'warning')
                             AND fa.context->>'kind' = r.kind AND fa.context->>'shape' = r.shape);
$o2$,
$o3$     WHERE fa.source = c_source AND NOT fa.resolved
       AND fa.context->>'kind' = r.kind AND fa.context->>'shape' = r.shape;
$o3$,
$o4$      ELSE NULL
    END;
    v_top_hand_uuid := NULL;$o4$,
$o5$    RETURNING id INTO v_alert_id;
    v_new := v_new + 1;
$o5$],
  ARRAY[
$n1$  v_lead int; v_game text; v_all_worst jsonb; v_attr_base text; v_first boolean;
  v_hands_15m int; v_slow_15m int;$n1$,
$n2$    -- A SECOND GAME IS NEVER HIDDEN (2027-01-01). A warning is one per shape. A
    -- critical alert is one per game: the game of the slowest hand first, then
    -- every other game that holds two of the five slowest hands over the budget.
    CONTINUE WHEN v_severity = 'warning'
      AND EXISTS (SELECT 1 FROM public.financial_alerts fa
                   WHERE fa.source = c_source AND NOT fa.resolved
                     AND fa.context->>'kind' = r.kind AND fa.context->>'shape' = r.shape);
$n2$,
$n3$     WHERE fa.source = c_source AND NOT fa.resolved AND fa.severity <> 'critical'
       AND fa.context->>'kind' = r.kind AND fa.context->>'shape' = r.shape;
$n3$,
$n4$      ELSE NULL
    END;
    v_all_worst := v_worst_hands;
    v_attr_base := v_attr;
    v_first := NOT EXISTS (SELECT 1 FROM public.financial_alerts fa
                            WHERE fa.source = c_source AND NOT fa.resolved AND fa.severity = 'critical'
                              AND fa.context->>'kind' = r.kind AND fa.context->>'shape' = r.shape);
    FOR v_lead, v_game IN
      SELECT min(h.n)::int, h.game
        FROM (SELECT w.n, w.hand, COALESCE(tb.tournament_id::text, w.hand->>'table_id', 'unknown') AS game
                FROM jsonb_array_elements(CASE WHEN jsonb_array_length(v_all_worst) > 0 THEN v_all_worst ELSE '[{}]'::jsonb END)
                     WITH ORDINALITY AS w(hand, n)
                LEFT JOIN public.tables tb ON tb.id = CASE WHEN pg_input_is_valid(COALESCE(w.hand->>'table_id', ''), 'uuid') THEN (w.hand->>'table_id')::uuid END) h
       GROUP BY h.game
      HAVING (min(h.n) = 1 AND v_first)
          OR (v_severity = 'critical' AND count(*) FILTER (WHERE (h.hand->>'unintended_ms')::numeric > r.budget_ms) >= 2)
       ORDER BY 1
    LOOP
    -- The same game, or an alert that could name none.
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.financial_alerts fa
                           WHERE fa.source = c_source AND NOT fa.resolved AND fa.severity = 'critical'
                             AND fa.context->>'kind' = r.kind AND fa.context->>'shape' = r.shape
                             AND (v_game = 'unknown' OR COALESCE(fa.context->>'tournament_id', fa.context->>'table_id', v_game) = v_game));
    -- The hands of this game first: the lines below name the first one.
    SELECT jsonb_agg(w.hand ORDER BY w.n <> v_lead, w.n) INTO v_worst_hands
      FROM jsonb_array_elements(v_all_worst) WITH ORDINALITY AS w(hand, n);
    v_worst_hands := COALESCE(v_worst_hands, '[]'::jsonb);
    v_attr := v_attr_base;
    v_top_hand_uuid := NULL;$n4$,
$n5$    RETURNING id INTO v_alert_id;
    v_new := v_new + 1;
    END LOOP;
$n5$]);

-- The weekly drill: two games and two problems, and the first of each again.
SELECT pg_temp.ca_resolve_subst('public.fn_ca_alert_route_drill()'::regprocedure,
  ARRAY[$o1$    -- 9. A_STORM_IS_ONE_SUMMARY_20261231. Three tournaments$o1$],
  ARRAY[$n1$    -- 13. A_SECOND_GAME_IS_NEVER_HIDDEN_20270101. A second slow game and a
    --     second money problem page at once; the first one again is held.
    DELETE FROM smarter_private.ca_owner_pages WHERE kind IN ('hand_delay', 'money');
    DELETE FROM smarter_private.ca_owner_game_firings WHERE kind IN ('hand_delay', 'money');
    v_note := NULL;
    FOREACH v_status IN ARRAY ARRAY['hand_delay', 'money'] LOOP
      SELECT s.pages_sent INTO v_sent FROM public.ca_owner_page_state s WHERE s.kind = v_status;
      FOR g IN 1..3 LOOP
        PERFORM smarter_private.ca_owner_alert_drill_send(
          CASE v_status WHEN 'money' THEN 'owner-operational-notifications' ELSE 'financial-alerts-backfill' END,
          'alert-route-drill:' || v_stamp || ':second:' || v_status || ':' || g,
          CASE v_status WHEN 'money' THEN 'financial_incident:drill' ELSE 'fn_ca_hand_gap_watch' END, 'firing', 'critical',
          CASE v_status WHEN 'money' THEN jsonb_build_object('drill', true, 'original_notification', jsonb_build_object('message', 'Drill',
                 'data', jsonb_build_object('finding_key', CASE g WHEN 2 THEN 'drill-b' ELSE 'drill-a' END)))
               ELSE jsonb_build_object('drill', true, 'original_event', jsonb_build_object('context', jsonb_build_object('kind', 'tournament', 'shape', 'fold',
                 'tournament_id', CASE g WHEN 2 THEN v_event_4 ELSE v_event_3 END, 'sustained_minutes', 15, 'unintended_p95_ms', 900, 'budget_ms', 250))) END
            || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
      END LOOP;
      IF (SELECT s.pages_sent FROM public.ca_owner_page_state s WHERE s.kind = v_status) IS DISTINCT FROM COALESCE(v_sent, 0) + 2 THEN
        v_note := concat_ws('; ', v_note, format('two different alerts about %s and one repeat were not two messages', v_status));
      END IF;
    END LOOP;
    v_ok := v_note IS NULL;
    v_results := v_results || jsonb_build_object('arm', 'a_second_game_is_not_hidden', 'ok', v_ok,
      'note', COALESCE(v_note, 'a second slow game and a second money problem paged at once, and a repeat was held'));
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'a_second_game_is_not_hidden'); END IF;

    -- 9. A_STORM_IS_ONE_SUMMARY_20261231. Three tournaments$n1$]);

DO $declare$
BEGIN
  PERFORM public.fn_ca_declare_guard_redefinition('fn_ca_incident_notify', 'migration 20270101062111_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game');
END $declare$;

-- @probe-for: public.fn_ca_alert_route_drill
-- @probe-for: public.fn_ca_incident_notify
-- @probe-for: smarter_private.ca_incident_raise_file
-- @probe-for: smarter_private.ca_alert_resolution_roll_up
-- @probe-for: smarter_private.ca_owner_problem_keys
-- @probe-for: smarter_private.ca_owner_storm_text
-- @probe-for: smarter_private.ca_owner_summary_adds
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function; the drill sends real alerts through it
-- @probe-exempt: public.fn_ca_alert_resolution_reaches_the_incident trigger function of financial_alerts; the probe resolves an alert through it
-- @probe-exempt: smarter_private.ca_tournament_day_held_trigger trigger function of tournament_stage_transitions, a table only the stage functions may write; the signal it calls is unchanged
-- @probe-exempt: public.fn_ca_hand_gap_watch grades 15 minutes of hand_history and writes its history; verified by the md5 of its text on both sides and by the PostgreSQL test
DO $probe$
DECLARE
  v_run jsonb;
  v_bad text;
  v_alert uuid;
  v_queue bigint;
  v_said jsonb;
BEGIN
  v_run := public.fn_ca_alert_route_drill();
  SELECT string_agg(f, ', ') INTO v_bad FROM jsonb_array_elements_text(v_run->'failing') f
   WHERE f <> 'alertmanager_delivered_recently';
  IF jsonb_array_length(v_run->'results') < 14 THEN
    RAISE EXCEPTION 'the alert route drill did not run every arm: %', v_run->'results';
  END IF;
  -- A copy of the schema with nobody to tell has no route to prove.
  IF v_bad IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.ca_incident_recipients r
                  WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL)
     AND EXISTS (SELECT 1 FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') THEN
    RAISE EXCEPTION 'the alert route drill does not pass on the installed route: % (%)', v_bad, v_run->'results';
  END IF;
  -- A resolved alert closes its incident, at once and from the queue.
  INSERT INTO public.financial_alerts (severity, source, message, context)
  VALUES ('critical', 'probe-resolve-never-waits', 'probe', '{"amount": 1.5}'::jsonb) RETURNING id INTO v_alert;
  INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES (jsonb_build_object('resolved_alerts',
    jsonb_build_object(v_alert::text, jsonb_build_object('s', 'probe-resolve-never-waits', 'h', 'x')))) RETURNING id INTO v_queue;
  PERFORM smarter_private.ca_incident_raise_file(v_queue);
  IF NOT EXISTS (SELECT 1 FROM public.ca_drift_incidents d WHERE d.source = 'financial_alerts:probe-resolve-never-waits' AND d.status <> 'resolved') THEN
    RAISE EXCEPTION 'an alert that is still open did not keep its incident open';
  END IF;
  UPDATE public.financial_alerts SET resolved = true, resolved_at = now(), resolution = 'probe' WHERE id = v_alert;
  IF EXISTS (SELECT 1 FROM public.ca_drift_incidents d WHERE d.source = 'financial_alerts:probe-resolve-never-waits' AND d.status <> 'resolved') THEN
    RAISE EXCEPTION 'a resolved alert did not close its incident';
  END IF;
  PERFORM smarter_private.ca_alert_resolution_roll_up('{}'::jsonb);
  PERFORM public.fn_ca_incident_notify(v_alert, 'notified', 'probe', false);
  v_said := smarter_private.ca_owner_storm_text('hand_delay', smarter_private.ca_owner_problem_keys('hand_delay', 'probe', '{}'::jsonb, '{"outside_owners_clubs": 1}'::jsonb, NULL, NULL));
  IF v_said ->> 'headline' IS DISTINCT FROM '1 Game Has Slow Hands' OR smarter_private.ca_owner_summary_adds(-1, ARRAY['probe']) THEN
    RAISE EXCEPTION 'the summary of slow games does not read as installed: %', v_said;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_alert_resolution_reaches_the_incident()', '41d146b4e25db515b928270ab0ae04fb'),
    ('smarter_private.ca_tournament_day_held_trigger()', 'b1d61bee67dca43f71534a6391894914'),
    ('smarter_private.ca_incident_raise_file(bigint)', 'd01ba42280d563d5873c94321b2cdfe5'),
    ('public.fn_ca_a_real_alert_reaches_the_owner()', '2f6776ee965aa6c3c2756093c2035e7d'),
    ('public.fn_ca_incident_notify(uuid,text,text,boolean)', '163fe1a18fb36232f1919d72804148f4'),
    ('public.fn_ca_hand_gap_watch(timestamp with time zone)', 'b5df6144dd9730f0860eab6e6ed4d818'),
    ('public.fn_ca_alert_route_drill()', 'd825a3f8b57a130cbb1745445782ee5c'),
    ('smarter_private.ca_owner_storm_text(text,text[])', '828945e1a11a82a248c6ffbfa580df47'),
    ('smarter_private.ca_owner_summary_adds(bigint,text[])', '3b8ae529099ad20d6d21dc08d189d458'),
    ('smarter_private.ca_alert_resolution_roll_up(jsonb)', 'bdd509be7111770539126067edf6050c')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'A_RESOLVE_NEVER_WAITS_20270101: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
