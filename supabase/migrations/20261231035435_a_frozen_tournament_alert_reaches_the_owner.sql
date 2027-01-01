-- 20261231035435_a_frozen_tournament_alert_reaches_the_owner.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A FROZEN TOURNAMENT REACHES THE OWNER'S MESSENGER (owner order, Dan,
-- 2026-12-30 21:26 Chicago: "THIS CAN NEVER EVER EVER HAPPEN AGAIN").
--
-- WHAT WAS TRUE. 20:45 to 21:25 Chicago on 2026-12-30 the Nightly 35K
-- (8dc7e413, 83 tables, 669 players) was restarted by the engine's own stall
-- watchdog about nine times in 40 minutes. Tables froze for up to ten minutes
-- each and busted players waited up to 25 minutes to be recorded out. A player
-- told the owner after 15 minutes. Two critical alerts did reach
-- operational_alert_events in that window (PokerSettlementBlocked from
-- 20:46:47, fn_ca_bust_backlog_page at 21:23) and neither reached him,
-- because the owner page route pages only the alert names
-- public.fn_ca_owner_page_kind lists, and it listed nothing that means "one
-- running tournament is frozen".
--
-- The engine and rule half (pull request #15303) raises three critical alerts
-- that name the tournament in a tournament_id label: TournamentRestartLoop,
-- TournamentDatabaseLaneStarved and TournamentBustsNotRecorded. Without this
-- file they stop at the inbox like the two above.
--
-- WHAT THIS CHANGES (one transaction, cold tables only):
--   1. fn_ca_owner_page_kind maps those three names, from Alertmanager, at
--      critical only, to a new kind 'tournament_frozen'. The warning twin
--      (TournamentDatabaseLaneStarvedDatabaseSilent) stays unmapped.
--   2. ca_owner_page_state gains the kind's row, so a frozen tournament has
--      its own clock: a tournament that never started an hour earlier (kind
--      'dealing') cannot hold this page back for three hours.
--   3. The route titles it "Tournament Is Frozen" and treats one tournament as
--      one issue: the same tournament pages again after 30 minutes at the
--      earliest, another tournament pages at once. The route's existing
--      anti-flap rule (three pages in 24 hours, then six hours) still applies.
--      The message is the alert's own plain summary, the tournament's name
--      and club from ca_owner_alert_subject, and a link to the tournament.
--   4. Only tournaments in the owner's own clubs page him (owner order
--      2026-12-30 21:53 Chicago): a club he owns or is an active member of,
--      or a club in a union he owns. This is the same test pull request
--      #15319 states as smarter_private.ca_club_is_the_owners, written here
--      in place because that function is not installed yet.
--
-- No chips, seats, rosters or tournament rows are written. No new delivery
-- channel: the bell and the Messenger conversation the route already uses.
--
-- @replaces-md5: public.fn_ca_owner_page_kind(text,text,text)=c1f8b5fb8b2bfb0f58b3a2ec507047ac
-- @replaces-md5: public.fn_ca_a_real_alert_reaches_the_owner()=6060d98617ec7564d7136f0f893d9373
-- @live-proof: public.fn_ca_owner_page_kind('alertmanager', 'TournamentRestartLoop', 'critical') = 'tournament_frozen'
-- @live-proof: public.fn_ca_owner_page_kind('alertmanager', 'TournamentDatabaseLaneStarved', 'critical') = 'tournament_frozen'
-- @live-proof: public.fn_ca_owner_page_kind('alertmanager', 'TournamentBustsNotRecorded', 'critical') = 'tournament_frozen'
-- @live-proof: (SELECT count(*) FROM public.ca_owner_page_state WHERE kind = 'tournament_frozen') = 1
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'A_FROZEN_TOURNAMENT_REACHES_THE_OWNER_20261230') > 0
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'A_FROZEN_TOURNAMENT_IS_IN_HIS_OWN_CLUBS_20261230') > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_owner_page_kind(text,text,text)'::regprocedure)) IS DISTINCT FROM 'c1f8b5fb8b2bfb0f58b3a2ec507047ac' THEN
    RAISE EXCEPTION 'FROZEN_TOURNAMENT_20261230: fn_ca_owner_page_kind pre-image drift';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) IS DISTINCT FROM '6060d98617ec7564d7136f0f893d9373' THEN
    RAISE EXCEPTION 'FROZEN_TOURNAMENT_20261230: fn_ca_a_real_alert_reaches_the_owner pre-image drift';
  END IF;
END
$pre$;

-- 2. The kind's own episode clock.
ALTER TABLE public.ca_owner_page_state DROP CONSTRAINT ca_owner_page_state_kind_check;
ALTER TABLE public.ca_owner_page_state ADD CONSTRAINT ca_owner_page_state_kind_check
  CHECK (kind IN ('dealing', 'restarts', 'money', 'releases', 'daily_window', 'migrations',
                  'cutover_readiness', 'hand_delay', 'domain_renewal', 'certificate_expiry',
                  'hetzner_blocked', 'engine_unreachable', 'stage_held', 'tournament_frozen')) NOT VALID;
ALTER TABLE public.ca_owner_page_state VALIDATE CONSTRAINT ca_owner_page_state_kind_check;
INSERT INTO public.ca_owner_page_state (kind) VALUES ('tournament_frozen') ON CONFLICT (kind) DO NOTHING;

-- 1 and 3. The mapping, the title and the one-tournament-one-issue rule,
-- patched into the installed bodies at anchors that must each match once.
DO $patch$
DECLARE
  v_kind text := pg_get_functiondef('public.fn_ca_owner_page_kind(text,text,text)'::regprocedure);
  v_page text := pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure);
  c_kind_old constant text := E'THEN ''stage_held''\n  END;';
  c_title_old constant text := E'               WHEN ''stage_held'' THEN ''Tournament Day Is Held''\n';
  c_page_old constant text := E'    END IF;\n  END IF;\n\n  IF NOT v_page THEN\n';
  c_once constant text := 'anchor did not match exactly once';
BEGIN
  IF (length(v_kind) - length(replace(v_kind, c_kind_old, ''))) / length(c_kind_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_owner_page_kind %', c_once;
  END IF;
  IF (length(v_page) - length(replace(v_page, c_title_old, ''))) / length(c_title_old) <> 1
     OR (length(v_page) - length(replace(v_page, c_page_old, ''))) / length(c_page_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_a_real_alert_reaches_the_owner %', c_once;
  END IF;
  EXECUTE replace(v_kind, c_kind_old,
    E'THEN ''stage_held''\n'
    || E'    WHEN p_source = ''alertmanager'' AND p_alertname IN (''TournamentRestartLoop'', ''TournamentDatabaseLaneStarved'', ''TournamentBustsNotRecorded'') AND p_severity = ''critical'' THEN ''tournament_frozen''\n'
    || E'  END;');
  v_page := replace(v_page, c_title_old,
    c_title_old || E'               WHEN ''tournament_frozen'' THEN ''Tournament Is Frozen''\n');
  v_page := replace(v_page, c_page_old, $rule$    END IF;
  END IF;

  -- A_FROZEN_TOURNAMENT_REACHES_THE_OWNER_20261230 (owner order 2026-12-30:
  -- a tournament frozen even five minutes is not acceptable). One tournament
  -- frozen is one issue: its restart loop, its starved database lane and its
  -- unrecorded busts are the same event seen three ways, so the same
  -- tournament is sent again after 30 minutes at the earliest. Another
  -- tournament is another issue and is sent at once. The anti-flap rule above
  -- still holds.
  IF v_kind = 'tournament_frozen' THEN
    v_tournament_id := NULLIF(btrim(NEW.payload->'alert'->'labels'->>'tournament_id'), '');
    -- A_FROZEN_TOURNAMENT_IS_IN_HIS_OWN_CLUBS_20261230 (owner order 2026-12-30
    -- 21:53 Chicago: "do not give me random notification's from random clubs
    -- I am not a part of"). A tournament whose club the owner neither owns nor
    -- belongs to, and that is in no union he owns, stops here: no bell, no
    -- Messenger, and the page state is untouched, so it cannot hold back a
    -- tournament that is his. A tournament or club that cannot be read is
    -- treated as his: a page is never lost to a missing row. The alert row
    -- itself stays recorded for the agents.
    IF v_tournament_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      IF EXISTS (
        SELECT 1
          FROM public.tournaments t
          JOIN public.clubs c ON c.id = t.club_id
         WHERE t.id = v_tournament_id::uuid
           AND NOT EXISTS (
             SELECT 1
               FROM public.ca_incident_recipients r
              WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
                AND (c.owner_id = r.user_id
                     OR EXISTS (SELECT 1 FROM public.club_members m
                                 WHERE m.club_id = c.id AND m.user_id = r.user_id
                                   AND m.status = 'active' AND m.departed_at IS NULL)
                     OR EXISTS (SELECT 1 FROM public.unions u
                                 WHERE u.owner_id = r.user_id AND u.id IN (c.union_id, t.union_id))))
      ) THEN
        RETURN NULL;
      END IF;
    END IF;
    v_subject_key := 'tournament_frozen:' || COALESCE(v_tournament_id, 'unknown');
    v_same_subject := v_state.last_subject_key IS NOT DISTINCT FROM v_subject_key;
    IF NOT v_dampened THEN
      v_page := NOT v_same_subject
             OR v_state.last_paged_at IS NULL
             OR v_now - v_state.last_paged_at >= interval '30 minutes';
    END IF;
  END IF;

  IF NOT v_page THEN
$rule$);
  EXECUTE v_page;
END
$patch$;

-- @probe-for: public.fn_ca_owner_page_kind
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function on operational_alert_events, not callable directly; the probe below drives it with three synthetic Alertmanager alerts and checks the page state, the bell and Messenger it writes
-- A frozen tournament, replayed on two synthetic events: the first critical
-- alert pages the owner on the bell and in Messenger with the title, the
-- summary and the tournament link; a second alert about the same tournament is
-- held; an alert about another tournament pages at once. Everything unwinds.
DO $probe$
DECLARE
  c_t1 constant uuid := '00000000-0000-4000-8000-0000000f4071';
  c_t2 constant uuid := '00000000-0000-4000-8000-0000000f4072';
  c_summary constant text := 'A tournament is stuck in a restart loop: the engine restarted it 2 times in 10 minutes and its tables freeze each time';
  v_id bigint;
  v_owner uuid;
  v_conv uuid;
  v_state public.ca_owner_page_state%ROWTYPE;
  v_sent bigint;
  v_foreign uuid;
BEGIN
  IF public.fn_ca_owner_page_kind('alertmanager', 'TournamentRestartLoop', 'critical') IS DISTINCT FROM 'tournament_frozen'
     OR public.fn_ca_owner_page_kind('alertmanager', 'TournamentDatabaseLaneStarved', 'critical') IS DISTINCT FROM 'tournament_frozen'
     OR public.fn_ca_owner_page_kind('alertmanager', 'TournamentBustsNotRecorded', 'critical') IS DISTINCT FROM 'tournament_frozen'
     OR public.fn_ca_owner_page_kind('alertmanager', 'TournamentRestartLoop', 'warning') IS NOT NULL
     OR public.fn_ca_owner_page_kind('alertmanager', 'TournamentDatabaseLaneStarvedDatabaseSilent', 'warning') IS NOT NULL
     OR public.fn_ca_owner_page_kind('engine-alerts-backfill', 'TournamentRestartLoop', 'critical') IS NOT NULL
     OR public.fn_ca_owner_page_kind('ca-stall-watch', 'TournamentDayHeld', 'critical') IS DISTINCT FROM 'stage_held'
     OR public.fn_ca_owner_page_kind('alertmanager', 'TournamentNeverStarted', 'critical') IS DISTINCT FROM 'dealing' THEN
    RAISE EXCEPTION 'fn_ca_owner_page_kind does not map the frozen tournament alerts alone';
  END IF;

  UPDATE public.ca_owner_page_state
     SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0,
         held_since_page = 0, last_subject_key = NULL
   WHERE kind = 'tournament_frozen';
  SELECT pages_sent INTO v_sent FROM public.ca_owner_page_state WHERE kind = 'tournament_frozen';
  SELECT r.user_id INTO v_owner FROM public.ca_incident_recipients r
   WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL LIMIT 1;
  SELECT rs.conversation_id INTO v_conv FROM smarter_private.reliability_settings rs WHERE rs.id;

  v_id := public.fn_record_operational_alert(
    'alertmanager', 'probe-frozen-20261230:1', 'TournamentRestartLoop', 'firing', 'critical',
    jsonb_build_object('alert', jsonb_build_object(
      'labels', jsonb_build_object('alertname', 'TournamentRestartLoop', 'severity', 'critical',
                                   'component', 'tournament', 'tournament_id', c_t1),
      'annotations', jsonb_build_object('summary', c_summary))));
  SELECT * INTO v_state FROM public.ca_owner_page_state WHERE kind = 'tournament_frozen';
  IF v_state.pages_sent IS DISTINCT FROM v_sent + 1
     OR v_state.last_subject_key IS DISTINCT FROM 'tournament_frozen:' || c_t1::text THEN
    RAISE EXCEPTION 'a frozen tournament did not page: pages_sent %, subject %', v_state.pages_sent, v_state.last_subject_key;
  END IF;
  IF v_owner IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.notifications n
                    WHERE n.user_id = v_owner AND n.created_at >= now() AND n.title = 'Tournament Is Frozen'
                      AND strpos(n.message, c_summary) > 0) THEN
      RAISE EXCEPTION 'a frozen tournament did not reach the owner''s bell with its summary';
    END IF;
    IF v_conv IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.social_messages m
          WHERE m.request_id = md5('owner-real-alert:' || v_id::text)::uuid
            AND strpos(m.content, 'TOURNAMENT IS FROZEN') = 1
            AND strpos(m.content, c_summary) > 0
            AND strpos(m.content, 'Open: https://smarter.poker/hub/club-arena/tournaments/' || c_t1::text) > 0) THEN
      RAISE EXCEPTION 'a frozen tournament did not reach the owner''s Messenger';
    END IF;
  END IF;

  PERFORM public.fn_record_operational_alert(
    'alertmanager', 'probe-frozen-20261230:2', 'TournamentBustsNotRecorded', 'firing', 'critical',
    jsonb_build_object('alert', jsonb_build_object(
      'labels', jsonb_build_object('alertname', 'TournamentBustsNotRecorded', 'severity', 'critical',
                                   'component', 'tournament', 'tournament_id', c_t1),
      'annotations', jsonb_build_object('summary', 'A tournament has had busted players waiting 5m 0s to be recorded out'))));
  SELECT * INTO v_state FROM public.ca_owner_page_state WHERE kind = 'tournament_frozen';
  IF v_state.pages_sent IS DISTINCT FROM v_sent + 1 OR v_state.held_since_page IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'a second alert about the same tournament paged again: pages_sent %, held %', v_state.pages_sent, v_state.held_since_page;
  END IF;

  PERFORM public.fn_record_operational_alert(
    'alertmanager', 'probe-frozen-20261230:3', 'TournamentDatabaseLaneStarved', 'firing', 'critical',
    jsonb_build_object('alert', jsonb_build_object(
      'labels', jsonb_build_object('alertname', 'TournamentDatabaseLaneStarved', 'severity', 'critical',
                                   'component', 'tournament', 'tournament_id', c_t2),
      'annotations', jsonb_build_object('summary', 'A tournament''s database calls have been waiting in the engine''s own queue for 3m 0s'))));
  SELECT * INTO v_state FROM public.ca_owner_page_state WHERE kind = 'tournament_frozen';
  IF v_state.pages_sent IS DISTINCT FROM v_sent + 2
     OR v_state.last_subject_key IS DISTINCT FROM 'tournament_frozen:' || c_t2::text THEN
    RAISE EXCEPTION 'another frozen tournament did not page at once: pages_sent %, subject %', v_state.pages_sent, v_state.last_subject_key;
  END IF;

  -- A tournament in a club that is not the owner's: nothing is sent and the
  -- page state does not move. Skipped where no such tournament exists.
  SELECT t.id INTO v_foreign
    FROM public.clubs c
   CROSS JOIN LATERAL (
     SELECT t.id FROM public.tournaments t
      WHERE t.club_id = c.id
        AND NOT EXISTS (SELECT 1 FROM public.unions u
                         JOIN public.ca_incident_recipients r ON r.user_id = u.owner_id
                        WHERE u.id = t.union_id AND r.scope = 'platform' AND r.active AND r.senior)
      LIMIT 1) t
   WHERE NOT EXISTS (
           SELECT 1 FROM public.ca_incident_recipients r
            WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
              AND (c.owner_id = r.user_id
                   OR EXISTS (SELECT 1 FROM public.club_members m
                               WHERE m.club_id = c.id AND m.user_id = r.user_id
                                 AND m.status = 'active' AND m.departed_at IS NULL)
                   OR EXISTS (SELECT 1 FROM public.unions u
                               WHERE u.owner_id = r.user_id AND u.id = c.union_id)))
   LIMIT 1;
  IF v_foreign IS NOT NULL THEN
    PERFORM public.fn_record_operational_alert(
      'alertmanager', 'probe-frozen-20261230:4', 'TournamentRestartLoop', 'firing', 'critical',
      jsonb_build_object('alert', jsonb_build_object(
        'labels', jsonb_build_object('alertname', 'TournamentRestartLoop', 'severity', 'critical',
                                     'component', 'tournament', 'tournament_id', v_foreign),
        'annotations', jsonb_build_object('summary', c_summary))));
    IF (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen')
       IS DISTINCT FROM to_jsonb(v_state) THEN
      RAISE EXCEPTION 'a frozen tournament in somebody else''s club reached the owner page';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The images this change leaves installed (computed read-only from the
-- installed bodies on production with the same replacements, 2026-12-30).
DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_owner_page_kind(text,text,text)', 'c1f8b5fb8b2bfb0f58b3a2ec507047ac', 'd50c56a905616b8525cc1201fba1903c'),
    ('public.fn_ca_a_real_alert_reaches_the_owner()', '6060d98617ec7564d7136f0f893d9373', 'b26b723a5fcb3eec2eb0a3bcf005990b')
  ) AS installed(signature, pre, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'FROZEN_TOURNAMENT_20261230: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
