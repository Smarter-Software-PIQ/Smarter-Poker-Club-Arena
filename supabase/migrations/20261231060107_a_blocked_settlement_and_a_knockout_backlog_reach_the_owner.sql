-- 20261231060107_a_blocked_settlement_and_a_knockout_backlog_reach_the_owner.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A BLOCKED SETTLEMENT AND A KNOCKOUT BACKLOG REACH THE OWNER'S MESSENGER
-- (owner order, Dan, 2026-12-30 21:26 Chicago: "THIS CAN NEVER EVER EVER
-- HAPPEN AGAIN"). STACKED ON 20261231035435 (pull request #15307): this file
-- patches the bodies that one leaves installed and must install after it.
--
-- WHAT WAS TRUE. While the Nightly 35K (8dc7e413) froze on 2026-12-30, two
-- critical alerts reached operational_alert_events and neither reached the
-- owner, because public.fn_ca_owner_page_kind listed neither name:
--   PokerSettlementBlocked (Alertmanager), first at 20:46:47 Chicago and
--     five more times by 21:22: "37 table settlement(s) remain blocked";
--   fn_ca_bust_backlog_page (the database's own knockout watch), at 21:23.
-- Both are written for an engineer: one counts "table settlements" and names
-- no game, the other names smarter_private.f06_movement_prior.
--
-- WHAT THIS CHANGES (one transaction, cold tables only):
--   1. fn_ca_owner_page_kind maps the knockout watch's critical alert to the
--      existing kind 'tournament_frozen' (the same tournament seen a fourth
--      way: one tournament is one issue, sent again after 30 minutes at the
--      earliest) and PokerSettlementBlocked at critical to a new kind
--      'settlement_blocked' with its own clock.
--   2. The knockout message is written for the owner: how many knocked-out
--      players of which tournament have waited how long, and what players
--      see. The tournament is read from the alert's own context, and the
--      own-clubs test of 20261231035435 covers it.
--   3. smarter_private.ca_owner_settlement_blocked_subject() names the
--      owner's own games behind a blocked settlement: his tournaments and
--      cash tables that the table watch shows stopped, or, when the watch
--      shows nothing stopped anywhere, his games that are open. When tables
--      are stopped and none is his, or he has no game open, nothing is sent.
--      The message says what players see; the count Alertmanager sent is not
--      repeated as "settlements".
--   4. A blocked settlement is sent again after 30 minutes at the earliest
--      (the alert cleared and fired again six times in 36 minutes that
--      night). The route's anti-flap rule (three pages in 24 hours, then six
--      hours) still applies.
--
-- No chips, seats, rosters or tournament rows are written. No new delivery
-- channel: the bell and the Messenger conversation the route already uses.
--
-- @replaces-md5: public.fn_ca_owner_page_kind(text,text,text)=d50c56a905616b8525cc1201fba1903c
-- @replaces-md5: public.fn_ca_a_real_alert_reaches_the_owner()=b26b723a5fcb3eec2eb0a3bcf005990b
-- @live-proof: public.fn_ca_owner_page_kind('alertmanager', 'PokerSettlementBlocked', 'critical') = 'settlement_blocked'
-- @live-proof: public.fn_ca_owner_page_kind('financial-alerts-backfill', 'fn_ca_bust_backlog_page', 'critical') = 'tournament_frozen'
-- @live-proof: (SELECT count(*) FROM public.ca_owner_page_state WHERE kind = 'settlement_blocked') = 1
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'A_BLOCKED_SETTLEMENT_REACHES_THE_OWNER_20261230') > 0
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'A_KNOCKOUT_BACKLOG_REACHES_THE_OWNER_20261230') > 0
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.ca_owner_settlement_blocked_subject()', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_owner_page_kind(text,text,text)'::regprocedure)) IS DISTINCT FROM 'd50c56a905616b8525cc1201fba1903c' THEN
    RAISE EXCEPTION 'BLOCKED_SETTLEMENT_20261230: fn_ca_owner_page_kind pre-image drift';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) IS DISTINCT FROM 'b26b723a5fcb3eec2eb0a3bcf005990b' THEN
    RAISE EXCEPTION 'BLOCKED_SETTLEMENT_20261230: fn_ca_a_real_alert_reaches_the_owner pre-image drift';
  END IF;
END
$pre$;

-- 1. The new kind's own clock.
ALTER TABLE public.ca_owner_page_state DROP CONSTRAINT ca_owner_page_state_kind_check;
ALTER TABLE public.ca_owner_page_state ADD CONSTRAINT ca_owner_page_state_kind_check
  CHECK (kind IN ('dealing', 'restarts', 'money', 'releases', 'daily_window', 'migrations',
                  'cutover_readiness', 'hand_delay', 'domain_renewal', 'certificate_expiry',
                  'hetzner_blocked', 'engine_unreachable', 'stage_held', 'tournament_frozen',
                  'settlement_blocked')) NOT VALID;
ALTER TABLE public.ca_owner_page_state VALIDATE CONSTRAINT ca_owner_page_state_kind_check;
INSERT INTO public.ca_owner_page_state (kind) VALUES ('settlement_blocked') ON CONFLICT (kind) DO NOTHING;

-- 3. Whose games a blocked settlement is about, in words for the owner.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_settlement_blocked_subject()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_shown CONSTANT integer := 5;
  c_what CONSTANT text := 'Hands are finishing but their results are not being saved, so those tables cannot deal the next hand. Players there see their table frozen after a hand ends.';
  v_lines text[] := ARRAY[]::text[];
  v_open text[] := ARRAY[]::text[];
  v_stopped_anywhere integer := 0;
  v_his_stopped integer := 0;
  v_his_games integer := 0;
  v_his_cash integer := 0;
  v_one_event uuid;
  v_events_stopped integer := 0;
  r record;
BEGIN
  -- A_BLOCKED_SETTLEMENT_IS_IN_HIS_OWN_CLUBS_20261230. His own: a club a
  -- senior platform recipient owns or is an active member of, or one in a
  -- union he owns (the test pull request #15319 states as
  -- ca_club_is_the_owners). A game whose club cannot be read is his.
  SELECT count(*) INTO v_stopped_anywhere
    FROM smarter_private.ca_table_stall_watch w WHERE w.intended_reason IS NULL;

  FOR r IN
    WITH his AS (
      SELECT c.id
        FROM public.clubs c
       WHERE EXISTS (
         SELECT 1 FROM public.ca_incident_recipients rc
          WHERE rc.scope = 'platform' AND rc.active AND rc.senior AND rc.user_id IS NOT NULL
            AND (c.owner_id = rc.user_id
                 OR EXISTS (SELECT 1 FROM public.club_members m
                             WHERE m.club_id = c.id AND m.user_id = rc.user_id
                               AND m.status = 'active' AND m.departed_at IS NULL)
                 OR EXISTS (SELECT 1 FROM public.unions u
                             WHERE u.owner_id = rc.user_id AND u.id = c.union_id)))
    ), his_unions AS (
      SELECT u.id FROM public.unions u
        JOIN public.ca_incident_recipients rc ON rc.user_id = u.owner_id
       WHERE rc.scope = 'platform' AND rc.active AND rc.senior
    )
    SELECT 'event'::text AS game, t.id, t.name, c.name AS club_name, COALESCE(t.current_players, 0) AS people,
           s.stopped, s.worst_ms
      FROM public.tournaments t
      LEFT JOIN public.clubs c ON c.id = t.club_id
     CROSS JOIN LATERAL (
       SELECT count(*)::integer AS stopped, max(w.ms_since_progress) AS worst_ms
         FROM smarter_private.ca_table_stall_watch w
         JOIN public.tables tb ON tb.id = w.table_id
        WHERE w.intended_reason IS NULL AND COALESCE(w.tournament_id, tb.tournament_id) = t.id) s
     WHERE t.status = 'RUNNING'
       AND (c.id IS NULL OR c.id IN (SELECT h.id FROM his h) OR t.union_id IN (SELECT hu.id FROM his_unions hu))
    UNION ALL
    SELECT 'cash', tb.id, tb.name, c.name, 0,
           CASE WHEN w.table_id IS NULL THEN 0 ELSE 1 END, w.ms_since_progress
      FROM public.tables tb
      LEFT JOIN public.clubs c ON c.id = tb.club_id
      LEFT JOIN smarter_private.ca_table_stall_watch w ON w.table_id = tb.id AND w.intended_reason IS NULL
     WHERE tb.status = 'running' AND tb.tournament_id IS NULL
       AND (c.id IS NULL OR c.id IN (SELECT h.id FROM his h))
     ORDER BY 6 DESC, 7 DESC NULLS LAST, 5 DESC, 3
     LIMIT 400
  LOOP
    v_his_games := v_his_games + 1;
    IF r.game = 'cash' THEN v_his_cash := v_his_cash + 1; END IF;
    IF r.stopped > 0 THEN
      v_his_stopped := v_his_stopped + r.stopped;
      IF r.game = 'event' THEN
        v_events_stopped := v_events_stopped + 1;
        v_one_event := r.id;
      END IF;
      IF COALESCE(array_length(v_lines, 1), 0) < c_shown THEN
        v_lines := v_lines || CASE WHEN r.game = 'event'
          THEN format('%s (%s): %s stopped%s.', r.name, COALESCE(r.club_name, 'unknown club'),
                      CASE WHEN r.stopped = 1 THEN '1 table' ELSE r.stopped || ' tables' END,
                      CASE WHEN r.worst_ms IS NULL THEN ''
                           ELSE ', the longest for ' || smarter_private.ca_plain_duration(make_interval(secs => r.worst_ms / 1000.0)) END)
          ELSE format('Cash table %s (%s) has stopped%s.', r.name, COALESCE(r.club_name, 'unknown club'),
                      CASE WHEN r.worst_ms IS NULL THEN ''
                           ELSE ' for ' || smarter_private.ca_plain_duration(make_interval(secs => r.worst_ms / 1000.0)) END) END;
      END IF;
    ELSIF r.game = 'event' AND COALESCE(array_length(v_open, 1), 0) < c_shown THEN
      v_open := v_open || format('%s (%s), %s players', r.name, COALESCE(r.club_name, 'unknown club'), r.people);
    END IF;
  END LOOP;

  -- He has no game open, or tables are stopped and none of them is his.
  IF v_his_games = 0 OR (v_stopped_anywhere > 0 AND v_his_stopped = 0) THEN
    RETURN jsonb_build_object('outside_owners_clubs', GREATEST(v_stopped_anywhere, 1));
  END IF;

  IF v_his_stopped > 0 THEN
    RETURN jsonb_build_object(
      'headline', 'Tables Are Stuck After A Hand',
      'detail', c_what || E'\nStopped right now:\n' || array_to_string(v_lines, E'\n'),
      'count', v_his_stopped,
      'tournament_id', CASE WHEN v_events_stopped = 1 THEN v_one_event END);
  END IF;
  -- The table watch shows nothing stopped at this second, so the games are
  -- named as the ones that are open and could be the ones affected.
  RETURN jsonb_build_object(
    'headline', 'Tables Are Stuck After A Hand',
    'detail', c_what || ' The alert does not say which tables. Your games open now: '
      || CASE WHEN COALESCE(array_length(v_open, 1), 0) > 0 THEN array_to_string(v_open, '; ') ELSE 'no tournament' END
      || CASE WHEN v_his_cash > 0 THEN format('; %s cash %s', v_his_cash, CASE WHEN v_his_cash = 1 THEN 'table' ELSE 'tables' END) ELSE '' END
      || '.',
    'count', 0);
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_settlement_blocked_subject() FROM PUBLIC, anon, authenticated;

-- 1, 2 and 4. The mappings, the title, the plain knockout message and the
-- blocked settlement rule, patched into the installed bodies at anchors that
-- must each match exactly once.
DO $patch$
DECLARE
  v_kind text := pg_get_functiondef('public.fn_ca_owner_page_kind(text,text,text)'::regprocedure);
  v_page text := pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure);
  c_kind_old constant text := $a$ THEN 'tournament_frozen'
  END;$a$;
  c_title_old constant text := $a$               WHEN 'tournament_frozen' THEN 'Tournament Is Frozen'
$a$;
  c_id_old constant text := $a$    v_tournament_id := NULLIF(btrim(NEW.payload->'alert'->'labels'->>'tournament_id'), '');
    -- A_FROZEN_TOURNAMENT_IS_IN_HIS_OWN_CLUBS_20261230$a$;
  c_summary_old constant text := $a$      NULLIF(CASE WHEN v_kind IN ('releases', 'daily_window', 'migrations', 'cutover_readiness') THEN NEW.payload->>'summary' END, ''),
$a$;
  c_page_old constant text := $a$    END IF;
  END IF;

  IF NOT v_page THEN
$a$;
  c_once constant text := 'anchor did not match exactly once';
  a text;
BEGIN
  IF (length(v_kind) - length(replace(v_kind, c_kind_old, ''))) / length(c_kind_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_owner_page_kind %', c_once;
  END IF;
  FOREACH a IN ARRAY ARRAY[c_title_old, c_id_old, c_summary_old, c_page_old] LOOP
    IF (length(v_page) - length(replace(v_page, a, ''))) / length(a) <> 1 THEN
      RAISE EXCEPTION 'fn_ca_a_real_alert_reaches_the_owner %: %', c_once, left(btrim(a), 60);
    END IF;
  END LOOP;

  EXECUTE replace(v_kind, c_kind_old, $n$ THEN 'tournament_frozen'
    WHEN p_source = 'financial-alerts-backfill' AND p_alertname = 'fn_ca_bust_backlog_page' AND p_severity = 'critical' THEN 'tournament_frozen'
    WHEN p_source = 'alertmanager' AND p_alertname = 'PokerSettlementBlocked' AND p_severity = 'critical' THEN 'settlement_blocked'
  END;$n$);

  v_page := replace(v_page, c_title_old, c_title_old || $n$               WHEN 'settlement_blocked' THEN 'Tables Are Stuck After A Hand'
$n$);
  -- The knockout watch carries its tournament in its own context.
  v_page := replace(v_page, c_id_old, $n$    v_tournament_id := COALESCE(
      NULLIF(btrim(NEW.payload->'alert'->'labels'->>'tournament_id'), ''),
      NULLIF(btrim(NEW.payload->'original_event'->'context'->>'tournament_id'), ''));
    -- A_FROZEN_TOURNAMENT_IS_IN_HIS_OWN_CLUBS_20261230$n$);
  v_page := replace(v_page, c_summary_old, $n$      -- A_KNOCKOUT_BACKLOG_REACHES_THE_OWNER_20261230: the knockout watch
      -- writes for an engineer, so its count, tournament and wait are said
      -- here in the owner's words.
      NULLIF(CASE WHEN v_kind = 'tournament_frozen' AND NEW.alertname = 'fn_ca_bust_backlog_page' THEN format(
        '%s knocked out of %s %s waited %s minutes to be recorded out. They still show at their tables with no chips, the player count and the payouts are behind, and tables cannot be combined until each one is recorded.',
        CASE WHEN NEW.payload->'original_event'->'context'->>'backlog' = '1' THEN '1 player'
             ELSE COALESCE(NEW.payload->'original_event'->'context'->>'backlog', 'Some') || ' players' END,
        COALESCE(NULLIF(btrim(NEW.payload->'original_event'->'context'->>'tournament_name'), ''), 'a tournament'),
        CASE WHEN NEW.payload->'original_event'->'context'->>'backlog' = '1' THEN 'has' ELSE 'have' END,
        COALESCE(NEW.payload->'original_event'->'context'->>'oldest_minutes', 'several')) END, ''),
$n$ || c_summary_old);
  v_page := replace(v_page, c_page_old, $n$    END IF;
  END IF;

  -- A_BLOCKED_SETTLEMENT_REACHES_THE_OWNER_20261230 (owner order 2026-12-30:
  -- a tournament frozen even five minutes is not acceptable; and 21:53 the
  -- same night: only games in his own clubs). Hands whose results cannot be
  -- saved stop their tables. The games are read here, before the page state,
  -- so an alert that is about nobody of his writes nothing and cannot hold
  -- back one that is. It cleared and fired again six times in 36 minutes on
  -- 2026-12-30, so it is sent again after 30 minutes at the earliest. The
  -- anti-flap rule above still holds.
  IF v_kind = 'settlement_blocked' THEN
    BEGIN
      v_subject := smarter_private.ca_owner_settlement_blocked_subject();
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_subject := NULL;
    END;
    IF v_subject ? 'outside_owners_clubs' THEN
      RETURN NULL;
    END IF;
    IF NOT v_dampened THEN
      v_page := v_state.last_paged_at IS NULL
             OR v_now - v_state.last_paged_at >= interval '30 minutes';
    END IF;
  END IF;

  IF NOT v_page THEN
$n$);
  EXECUTE v_page;
END
$patch$;

-- @probe-for: public.fn_ca_owner_page_kind
-- @probe-for: smarter_private.ca_owner_settlement_blocked_subject
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function on operational_alert_events, not callable directly; the probe below drives it with synthetic alerts and checks the page state and the bell it writes
-- The knockout watch's alert pages once in the owner's words and a repeat
-- about the same tournament is held; a blocked settlement either names the
-- owner's games and pages once, or is about nobody of his and writes
-- nothing. Everything unwinds.
DO $probe$
DECLARE
  c_t1 constant uuid := '00000000-0000-4000-8000-0000000f4081';
  c_said constant text := '6 players knocked out of Probe Event have waited 20.5 minutes to be recorded out.';
  v_owner uuid;
  v_frozen public.ca_owner_page_state%ROWTYPE;
  v_blocked public.ca_owner_page_state%ROWTYPE;
  v_subject jsonb;
  v_sent bigint;
  v_sent_blocked bigint;
  v_backlog jsonb := jsonb_build_object('original_event', jsonb_build_object(
    'source', 'fn_ca_bust_backlog_page',
    'message', '6 busted player(s) in "Probe Event" have been waiting to be recorded for more than 20.5 minute(s).',
    'context', jsonb_build_object('tournament_id', c_t1, 'tournament_name', 'Probe Event', 'backlog', 6,
                                  'oldest_minutes', 20.5, 'threshold_minutes', 4)));
BEGIN
  IF public.fn_ca_owner_page_kind('alertmanager', 'PokerSettlementBlocked', 'critical') IS DISTINCT FROM 'settlement_blocked'
     OR public.fn_ca_owner_page_kind('alertmanager', 'PokerSettlementBlocked', 'warning') IS NOT NULL
     OR public.fn_ca_owner_page_kind('financial-alerts-backfill', 'fn_ca_bust_backlog_page', 'critical') IS DISTINCT FROM 'tournament_frozen'
     OR public.fn_ca_owner_page_kind('financial-alerts-updates', 'fn_ca_bust_backlog_page', 'critical') IS NOT NULL
     OR public.fn_ca_owner_page_kind('drift-incidents-backfill', 'financial_alerts:fn_ca_bust_backlog_page', 'critical') IS NOT NULL
     OR public.fn_ca_owner_page_kind('financial-alerts-backfill', 'fn_ca_bust_backlog_page', 'warning') IS NOT NULL
     OR public.fn_ca_owner_page_kind('alertmanager', 'TournamentRestartLoop', 'critical') IS DISTINCT FROM 'tournament_frozen'
     OR public.fn_ca_owner_page_kind('financial-alerts-backfill', 'fn_ca_hand_gap_watch', 'critical') IS DISTINCT FROM 'hand_delay'
     OR public.fn_ca_owner_page_kind('ca-stall-watch', 'TournamentDayHeld', 'critical') IS DISTINCT FROM 'stage_held' THEN
    RAISE EXCEPTION 'fn_ca_owner_page_kind does not map the blocked settlement and the knockout backlog alone';
  END IF;

  v_subject := smarter_private.ca_owner_settlement_blocked_subject();
  IF v_subject IS NULL OR NOT (v_subject ? 'outside_owners_clubs' OR (v_subject ? 'headline' AND COALESCE(v_subject ->> 'detail', '') <> '')) THEN
    RAISE EXCEPTION 'a blocked settlement neither names the owner''s games nor says it has none: %', v_subject;
  END IF;

  UPDATE public.ca_owner_page_state
     SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0,
         held_since_page = 0, last_subject_key = NULL
   WHERE kind IN ('tournament_frozen', 'settlement_blocked');
  SELECT pages_sent INTO v_sent FROM public.ca_owner_page_state WHERE kind = 'tournament_frozen';
  SELECT pages_sent INTO v_sent_blocked FROM public.ca_owner_page_state WHERE kind = 'settlement_blocked';
  SELECT r.user_id INTO v_owner FROM public.ca_incident_recipients r
   WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL LIMIT 1;

  -- The knockout backlog, as the database's own watch records it.
  PERFORM public.fn_record_operational_alert(
    'financial-alerts-backfill', 'probe-blocked-20261230:1', 'fn_ca_bust_backlog_page', 'firing', 'critical', v_backlog);
  SELECT * INTO v_frozen FROM public.ca_owner_page_state WHERE kind = 'tournament_frozen';
  IF v_frozen.pages_sent IS DISTINCT FROM v_sent + 1
     OR v_frozen.last_subject_key IS DISTINCT FROM 'tournament_frozen:' || c_t1::text THEN
    RAISE EXCEPTION 'a knockout backlog did not page: pages_sent %, subject %', v_frozen.pages_sent, v_frozen.last_subject_key;
  END IF;
  IF v_owner IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.notifications n
        WHERE n.user_id = v_owner AND n.created_at >= now() AND n.title = 'Tournament Is Frozen'
          AND strpos(n.message, c_said) > 0
          AND strpos(n.message, 'f06_movement_prior') = 0 AND strpos(n.message, 'fn_ca_bust_backlog_page') = 0) THEN
    RAISE EXCEPTION 'a knockout backlog did not reach the owner''s bell in plain words';
  END IF;
  PERFORM public.fn_record_operational_alert(
    'financial-alerts-backfill', 'probe-blocked-20261230:2', 'fn_ca_bust_backlog_page', 'firing', 'critical', v_backlog);
  SELECT * INTO v_frozen FROM public.ca_owner_page_state WHERE kind = 'tournament_frozen';
  IF v_frozen.pages_sent IS DISTINCT FROM v_sent + 1 OR v_frozen.held_since_page IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'a second knockout backlog alert about the same tournament paged again: pages_sent %, held %', v_frozen.pages_sent, v_frozen.held_since_page;
  END IF;

  -- A blocked settlement: his games are named and it pages once, or it is
  -- about nobody of his and the page state does not move.
  SELECT * INTO v_blocked FROM public.ca_owner_page_state WHERE kind = 'settlement_blocked';
  PERFORM public.fn_record_operational_alert(
    'alertmanager', 'probe-blocked-20261230:3', 'PokerSettlementBlocked', 'firing', 'critical',
    jsonb_build_object('alert', jsonb_build_object(
      'labels', jsonb_build_object('alertname', 'PokerSettlementBlocked', 'severity', 'critical', 'component', 'engine'),
      'annotations', jsonb_build_object('summary', '37 table settlement(s) remain blocked'))));
  IF v_subject ? 'outside_owners_clubs' THEN
    IF (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'settlement_blocked') IS DISTINCT FROM to_jsonb(v_blocked) THEN
      RAISE EXCEPTION 'a blocked settlement that is about nobody of the owner''s moved the page state';
    END IF;
  ELSE
    SELECT * INTO v_blocked FROM public.ca_owner_page_state WHERE kind = 'settlement_blocked';
    IF v_blocked.pages_sent IS DISTINCT FROM v_sent_blocked + 1 THEN
      RAISE EXCEPTION 'a blocked settlement did not page: pages_sent %', v_blocked.pages_sent;
    END IF;
    IF v_owner IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.notifications n
          WHERE n.user_id = v_owner AND n.created_at >= now() AND n.title = 'Tables Are Stuck After A Hand'
            AND strpos(n.message, 'Players there see their table frozen after a hand ends.') > 0
            AND strpos(n.message, 'settlement(s) remain blocked') = 0) THEN
      RAISE EXCEPTION 'a blocked settlement did not reach the owner''s bell in plain words';
    END IF;
    PERFORM public.fn_record_operational_alert(
      'alertmanager', 'probe-blocked-20261230:4', 'PokerSettlementBlocked', 'firing', 'critical',
      jsonb_build_object('alert', jsonb_build_object(
        'labels', jsonb_build_object('alertname', 'PokerSettlementBlocked', 'severity', 'critical', 'component', 'engine'),
        'annotations', jsonb_build_object('summary', '5 table settlement(s) remain blocked'))));
    SELECT * INTO v_blocked FROM public.ca_owner_page_state WHERE kind = 'settlement_blocked';
    IF v_blocked.pages_sent IS DISTINCT FROM v_sent_blocked + 1 OR v_blocked.held_since_page IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'a blocked settlement that fired again at once paged again: pages_sent %, held %', v_blocked.pages_sent, v_blocked.held_since_page;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The images this change leaves installed (computed on PostgreSQL 17 from the
-- images 20261231035435 declares, with the same replacements, 2026-12-31).
DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_owner_page_kind(text,text,text)', 'd50c56a905616b8525cc1201fba1903c', '126a136b9764453b5a352d64c68515e1'),
    ('public.fn_ca_a_real_alert_reaches_the_owner()', 'b26b723a5fcb3eec2eb0a3bcf005990b', '19f8ff8aa34308ecc8776a6cba8be7ca')
  ) AS installed(signature, pre, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'BLOCKED_SETTLEMENT_20261230: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
