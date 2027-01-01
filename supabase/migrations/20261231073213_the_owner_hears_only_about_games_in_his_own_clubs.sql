-- 20261231073213_the_owner_hears_only_about_games_in_his_own_clubs.sql
--
-- THE OWNER IS ALERTED ABOUT GAMES IN HIS OWN CLUBS (owner order, Dan,
-- 2026-12-30 21:53 Chicago: "do not give me random notification's from random
-- clubs I am not a part of").
--
-- WHAT HE SAW: "Tournament Did Not Start / Quickshop Bounty Run (POW poker)".
-- POW poker is another person's club. Its event had one of the three players it
-- needed. The same club's QUICKSHOP POKER 2027 reached him that afternoon.
--
-- WHY: these alerts count every club on the platform, and the owner page sent
-- each one to the platform recipient without asking whose game it was.
--
-- THE FIX: ca_club_is_the_owners answers whose club a game is in: one a senior
-- platform recipient owns or is an active member of, or one in a union he owns.
-- ca_owner_alert_subject lists only those games and says when an alert has none,
-- and the page then stops. An alert that mixes both names only his. A game whose
-- club cannot be read still pages. Engine-wide, money and release alerts are
-- unchanged, and every alert row is still recorded for the agents.
--
-- Installs after 20261231035435 and 20261231060107 and carries their rules
-- (frozen tournaments, blocked settlements, knockout backlogs) word for word.
-- The one line of theirs that moved: the tournament id is now read once, above.
--
-- No chips, seats, rosters, clubs or tournament rows are written, and nothing is
-- sent at install: the page's fn_send_message_once runs only for a new alert row
-- and is keyed by that row, so no earlier public.messenger_send_requests row can
-- hold its request id.
--
-- @replaces-md5: public.fn_ca_a_real_alert_reaches_the_owner()=19f8ff8aa34308ecc8776a6cba8be7ca
-- @replaces-md5: smarter_private.ca_owner_alert_subject(text, uuid, uuid)=e386c87ce95bc79b4574cac8731219f6
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'OWNER_ALERTS_ARE_HIS_CLUBS_20261230') > 0
-- @live-proof: strpos(pg_get_functiondef('smarter_private.ca_owner_alert_subject(text,uuid,uuid)'::regprocedure), 'outside_owners_clubs') > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) IS DISTINCT FROM '19f8ff8aa34308ecc8776a6cba8be7ca'
     OR md5(pg_get_functiondef('smarter_private.ca_owner_alert_subject(text,uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'e386c87ce95bc79b4574cac8731219f6' THEN
    RAISE EXCEPTION 'OWNER_ALERTS_ARE_HIS_CLUBS: owner page pre-image drift';
  END IF;
END
$pre$;

-- Whose club a game is in. Unknown is his: a page is never lost to a missing row.
CREATE OR REPLACE FUNCTION smarter_private.ca_club_is_the_owners(p_club_id uuid, p_union_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id)
    OR EXISTS (
      SELECT 1
        FROM public.ca_incident_recipients r
        JOIN public.clubs c ON c.id = p_club_id
       WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
         AND (c.owner_id = r.user_id
              OR EXISTS (SELECT 1 FROM public.club_members m
                          WHERE m.club_id = c.id AND m.user_id = r.user_id
                            AND m.status = 'active' AND m.departed_at IS NULL)
              OR EXISTS (SELECT 1 FROM public.unions u
                          WHERE u.owner_id = r.user_id AND u.id IN (c.union_id, p_union_id))));
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_club_is_the_owners(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.ca_owner_alert_subject(p_alertname text, p_table_id uuid, p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_shown CONSTANT integer := 5;
  v_now timestamptz := statement_timestamp();
  v_headline text;
  v_lines text[] := ARRAY[]::text[];
  v_ids uuid[] := ARRAY[]::uuid[];
  v_total integer := 0;
  v_outside integer := 0;
  v_table uuid;
  v_ready jsonb;
  v_why text;
  v_entered integer;
  v_people integer;
  v_cash integer;
  v_events integer;
  v_last_hand timestamptz;
  r record;
BEGIN
  IF p_alertname = 'TournamentNeverStarted' THEN
    -- The same population fn_tournament_metrics counts as overdue_start (10 minutes).
    FOR r IN
      SELECT t.*, c.name AS club_name, smarter_private.ca_club_is_the_owners(t.club_id, t.union_id) AS is_his
        FROM public.tournaments t LEFT JOIN public.clubs c ON c.id = t.club_id
       WHERE t.status IN ('REGISTERING', 'ANNOUNCED') AND t.tournament_type = 'MTT'
         AND t.start_time < v_now - interval '10 minutes'
         AND public.fn_ca_tournament_demand_start(t.id, t.start_time) < v_now - interval '10 minutes'
         AND NOT public.fn_ca_operator_floor_park_holds(t.club_id, t.union_id)
         AND NOT public.fn_ca_new_tournament_starts_blocked()
         AND NOT EXISTS (SELECT 1 FROM public.ca_diamond_arena_owner_closure o WHERE o.closed AND o.club_id = t.club_id)
         AND (EXISTS (SELECT 1 FROM public.tournament_players p
                       WHERE p.tournament_id = t.id AND p.status IN ('registered', 'playing'))
              OR COALESCE(t.current_players, 0) <> 0
              OR t.start_time < v_now - interval '40 minutes')
       ORDER BY is_his DESC, t.start_time, t.id
       LIMIT 50
    LOOP
      IF NOT r.is_his THEN v_outside := v_outside + 1; CONTINUE; END IF;
      v_total := v_total + 1;
      v_ids := v_ids || r.id;
      CONTINUE WHEN v_total > c_shown;
      SELECT count(*), count(*) FILTER (WHERE NOT COALESCE(pr.is_horse, false))
        INTO v_entered, v_people
        FROM public.tournament_players p LEFT JOIN public.profiles pr ON pr.id = p.user_id
       WHERE p.tournament_id = r.id AND p.status IN ('registered', 'playing');
      SELECT public.fn_tournament_management_readiness_for_row(to_jsonb(t)) INTO v_ready
        FROM public.tournaments t WHERE t.id = r.id;
      v_why := CASE
        WHEN v_entered < COALESCE(r.min_players, 0)
          THEN format('it has %s of the %s players it needs', v_entered, r.min_players)
        WHEN v_ready ->> 'state' = 'incomplete'
          THEN 'its setup is incomplete (blinds, payouts, player limits or satellite target)'
        WHEN v_ready ->> 'state' = 'funding_blocked'
          THEN format('the bank is %s chips short of covering its guarantee', v_ready ->> 'short_by')
        ELSE 'its setup and funding check out, so the engine is refusing or not trying the launch'
      END;
      IF COALESCE((v_ready ->> 'overlay_required')::numeric, 0) > 0 THEN
        v_why := v_why || format('. Its prize pool is %s against %s promised',
          v_ready ->> 'current_place_pool',
          CASE WHEN COALESCE((v_ready ->> 'satellite_seat_guarantee')::numeric, 0) > 0
               THEN format('%s (%s seats)', v_ready ->> 'satellite_seat_guarantee', r.satellite_seats)
               ELSE v_ready ->> 'effective_guarantee' END);
      END IF;
      v_lines := v_lines || format('%s (%s) was due at %s and has not started, %s late. Registered: %s players, %s of them real. Why: %s.',
        r.name, COALESCE(r.club_name, 'unknown club'),
        to_char(r.start_time AT TIME ZONE 'America/Chicago', 'Mon FMDD, FMHH12:MI AM'),
        smarter_private.ca_plain_duration(v_now - r.start_time), v_entered, v_people, v_why);
    END LOOP;
    v_headline := CASE WHEN v_total > 1 THEN format('%s Tournaments Did Not Start', v_total)
                       ELSE 'Tournament Did Not Start' END;

  ELSIF p_alertname IN ('MttPlayStopped', 'MttFleetNotDealing') THEN
    -- The same population fn_tournament_progress_metrics counts as stalled_running (15 minutes).
    FOR r IN
      SELECT t.id, t.name, c.name AS club_name, t.current_players,
             COALESCE(t.started_at, t.start_time, t.created_at) AS began,
             smarter_private.ca_club_is_the_owners(t.club_id, t.union_id) AS is_his
        FROM public.tournaments t LEFT JOIN public.clubs c ON c.id = t.club_id
       WHERE t.status = 'RUNNING' AND t.format_contract IN ('mtt-v1', 'mtt-v2')
         AND NOT COALESCE(t.on_break, false)
         AND COALESCE(t.addon_period_ends_at, '-infinity'::timestamptz) < v_now - interval '15 minutes'
         AND COALESCE(t.started_at, t.start_time, t.created_at) < v_now - interval '15 minutes'
         AND NOT EXISTS (SELECT 1 FROM public.hand_history h
                          WHERE h.tournament_id = t.id AND h.created_at > v_now - interval '15 minutes')
         AND NOT EXISTS (SELECT 1 FROM public.ca_diamond_arena_owner_closure o WHERE o.closed AND o.club_id = t.club_id)
         AND NOT EXISTS (SELECT 1 FROM smarter_private.tournament_abort_targets a
                          WHERE a.tournament_id = t.id AND a.settled_at IS NULL)
       ORDER BY is_his DESC, t.start_time, t.id
       LIMIT 50
    LOOP
      IF NOT r.is_his THEN v_outside := v_outside + 1; CONTINUE; END IF;
      v_total := v_total + 1;
      v_ids := v_ids || r.id;
      CONTINUE WHEN v_total > c_shown;
      -- One index read (tournament_id, created_at DESC) per event shown, five at most.
      SELECT h.created_at INTO v_last_hand FROM public.hand_history h
       WHERE h.tournament_id = r.id ORDER BY h.created_at DESC LIMIT 1;
      v_lines := v_lines || format('%s (%s) is running with %s players left and has dealt %s.',
        r.name, COALESCE(r.club_name, 'unknown club'), COALESCE(r.current_players, 0),
        CASE WHEN v_last_hand IS NULL
             THEN 'no hand since it started ' || smarter_private.ca_plain_duration(v_now - r.began) || ' ago'
             ELSE 'no hand for ' || smarter_private.ca_plain_duration(v_now - v_last_hand) END);
    END LOOP;
    v_headline := CASE WHEN v_total > 1 THEN format('%s Tournaments Stopped Dealing', v_total)
                       ELSE 'Tournament Stopped Dealing' END;

  ELSIF p_alertname IN ('SLOTableHasStalled', 'PokerTournamentTableNeverStarted', 'TableStoppedDealing') THEN
    FOR r IN
      SELECT tb.id, tb.name, c.name AS club_name, tb.tournament_id, w.first_seen_at, w.ms_since_progress, w.people_waiting,
             smarter_private.ca_club_is_the_owners(tb.club_id, NULL) AS is_his
        FROM public.tables tb
        LEFT JOIN public.clubs c ON c.id = tb.club_id
        LEFT JOIN smarter_private.ca_table_stall_watch w ON w.table_id = tb.id
       -- By id, never a scan of every table ever opened: this is read for each alert now.
       WHERE tb.id = ANY (CASE WHEN p_table_id IS NOT NULL THEN ARRAY[p_table_id]
                               ELSE ARRAY(SELECT s.table_id FROM smarter_private.ca_table_stall_watch s
                                           WHERE s.intended_reason IS NULL) END)
       ORDER BY is_his DESC, w.people_waiting DESC NULLS LAST, w.ms_since_progress DESC NULLS LAST, tb.id
       LIMIT 50
    LOOP
      IF NOT r.is_his THEN v_outside := v_outside + 1; CONTINUE; END IF;
      v_total := v_total + 1;
      v_ids := v_ids || r.id;
      IF v_total = 1 THEN v_table := r.id; END IF;
      CONTINUE WHEN v_total > c_shown;
      v_lines := v_lines || format('%s (%s) has stopped%s%s.',
        r.name, COALESCE(r.club_name, 'unknown club'),
        CASE WHEN r.ms_since_progress IS NULL THEN ''
             ELSE ' for ' || smarter_private.ca_plain_duration(make_interval(secs => r.ms_since_progress / 1000.0)) END,
        CASE WHEN r.people_waiting THEN ' with a real player waiting' ELSE '' END);
    END LOOP;
    v_headline := CASE
      WHEN p_alertname = 'PokerTournamentTableNeverStarted' THEN 'Tournament Table Never Started'
      WHEN v_total > 1 THEN format('%s Tables Stopped Dealing', v_total)
      ELSE 'Table Stopped Dealing' END;

  ELSIF p_alertname IN ('EngineDown', 'EngineLivenessDead', 'EngineScrapeDown', 'EngineHandsStopped',
                        'SLOHandsAreNotBeingDealt', 'EngineDiscoveryStalled', 'EngineFleetThroughputCollapsed',
                        'TournamentFleetUnserved') THEN
    SELECT count(*) INTO v_cash FROM public.tables tb WHERE tb.status = 'running' AND tb.tournament_id IS NULL;
    SELECT count(*) INTO v_events FROM public.tournaments t WHERE t.status = 'RUNNING';
    v_headline := CASE
      WHEN p_alertname IN ('EngineDown', 'EngineLivenessDead', 'EngineScrapeDown') THEN 'Game Engine Is Not Answering'
      WHEN p_alertname = 'TournamentFleetUnserved' THEN 'No Tournament Is Being Run'
      ELSE 'Dealing Has Stopped Or Slowed Everywhere' END;
    RETURN jsonb_build_object('headline', v_headline, 'whole_floor', true,
      'detail', CASE WHEN p_alertname = 'TournamentFleetUnserved'
        THEN format('This affects every running tournament: %s right now.', v_events)
        ELSE format('This affects the whole floor, not one table: %s cash tables and %s tournaments are open right now.', v_cash, v_events) END);

  ELSE
    -- Any other owner alert that carries an id: the name, never eight characters of a uuid.
    IF p_table_id IS NOT NULL THEN
      SELECT tb.id, tb.name, c.name AS club_name, smarter_private.ca_club_is_the_owners(tb.club_id, NULL) AS is_his INTO r
        FROM public.tables tb LEFT JOIN public.clubs c ON c.id = tb.club_id WHERE tb.id = p_table_id;
    ELSIF p_tournament_id IS NOT NULL THEN
      SELECT t.id, t.name, c.name AS club_name, smarter_private.ca_club_is_the_owners(t.club_id, t.union_id) AS is_his INTO r
        FROM public.tournaments t LEFT JOIN public.clubs c ON c.id = t.club_id WHERE t.id = p_tournament_id;
    ELSE
      RETURN NULL;
    END IF;
    IF r.id IS NULL THEN RETURN NULL; END IF;
    RETURN CASE WHEN r.is_his THEN '{}'::jsonb ELSE jsonb_build_object('outside_owners_clubs', 1) END || jsonb_build_object('name', r.name,
      'detail', format('%s: %s (%s).', CASE WHEN p_table_id IS NOT NULL THEN 'Table' ELSE 'Tournament' END,
                       r.name, COALESCE(r.club_name, 'unknown club')));
  END IF;

  -- Every game behind this alert belongs to somebody else's club.
  IF v_total = 0 AND v_outside > 0 THEN
    RETURN jsonb_build_object('outside_owners_clubs', v_outside);
  END IF;
  -- A named table that is no longer there: the page keeps its own summary and id.
  IF v_total = 0 AND p_table_id IS NOT NULL THEN RETURN NULL; END IF;
  IF v_total = 0 THEN
    RETURN jsonb_build_object('headline', v_headline, 'cleared', true,
      'detail', 'It was already clear when this message was written, so no table or tournament is affected now.');
  END IF;
  IF v_total > c_shown THEN
    v_lines := v_lines || format('And %s more.', v_total - c_shown);
  END IF;
  RETURN jsonb_build_object('headline', v_headline,
    'detail', array_to_string(v_lines, E'\n'),
    'count', v_total,
    'tournament_id', CASE WHEN v_total = 1 AND v_table IS NULL THEN v_ids[1] END,
    'table_id', CASE WHEN v_total = 1 THEN v_table END,
    'key', p_alertname || ':' || array_to_string(ARRAY(SELECT i FROM unnest(v_ids) AS u(i) ORDER BY i), ','));
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_alert_subject(text, uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_new_episode CONSTANT interval := interval '3 hours';
  c_reminder CONSTANT interval := interval '12 hours';
  c_flap_window CONSTANT interval := interval '24 hours';
  c_flap_threshold CONSTANT integer := 3;
  c_flap_cooldown CONSTANT interval := interval '6 hours';
  v_table_id text;
  v_tournament_id text;
  v_entity_tag text;
  v_action_url text;
  v_raw_delay_kind text;
  v_raw_delay_shape text;
  v_delay_kind_label text;
  v_delay_shape_label text;
  v_next_window_start timestamptz;
  v_next_pages_in_window integer;
  v_kind text;
  v_state public.ca_owner_page_state%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_page boolean;
  v_dampened boolean := false;
  v_same_subject boolean := false;
  v_title text;
  v_summary text;
  v_held_suffix text;
  v_subject jsonb;
  v_subject_key text;
  v_headline text;
  v_rec uuid;
BEGIN
  v_kind := public.fn_ca_owner_page_kind(NEW.source, NEW.alertname, NEW.severity);
  IF v_kind IS NULL THEN RETURN NULL; END IF;

  IF v_kind = 'dealing' AND NEW.source = 'alertmanager'
     AND NEW.alertname IN ('SLOTableHasStalled', 'MttPlayStopped', 'MttFleetNotDealing')
     AND NOT public.fn_ca_stall_watch_confirms_people_stuck() THEN
    RETURN NULL;
  END IF;

  v_table_id := COALESCE(
    NULLIF(btrim(NEW.payload->'original_event'->'context'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'original_event'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'alert'->'labels'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'original_notification'->'data'->>'table_id'), ''));
  v_tournament_id := COALESCE(
    NULLIF(btrim(NEW.payload->'original_event'->'context'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'original_event'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'alert'->'labels'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'original_notification'->'data'->>'tournament_id'), ''));
  -- OWNER_ALERTS_ARE_HIS_CLUBS_20261230 (owner order 2026-12-30: "do not give me
  -- random notification's from random clubs I am not a part of"). A game alert
  -- whose every game belongs to a club the owner neither owns nor belongs to
  -- stops here, before the page state, so it cannot delay one that is his. The
  -- alert row itself stays recorded. Whole-floor and money alerts are not games.
  IF v_kind IN ('dealing', 'stage_held') THEN
    BEGIN
      v_subject := smarter_private.ca_owner_alert_subject(NEW.alertname, v_table_id::uuid, v_tournament_id::uuid);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_subject := NULL;
    END;
    IF v_subject ? 'outside_owners_clubs' THEN RETURN NULL; END IF;
  END IF;

  SELECT * INTO v_state FROM public.ca_owner_page_state WHERE kind = v_kind FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  v_page := v_state.last_firing_at IS NULL
         OR v_now - v_state.last_firing_at >= c_new_episode
         OR v_state.last_paged_at IS NULL
         OR v_now - v_state.last_paged_at >= c_reminder;

  -- Anti-flap dampening (2026-11-21): after 3 pages in 24h, enforce a 6h
  -- minimum cooldown from last_paged_at even if quiet gaps exceed 3h.
  v_dampened := v_state.last_paged_at IS NOT NULL
     AND v_state.window_started_at IS NOT NULL
     AND v_now - v_state.window_started_at < c_flap_window
     AND v_state.pages_in_window >= c_flap_threshold
     AND v_now - v_state.last_paged_at < c_flap_cooldown;
  IF v_dampened THEN
    v_page := false;
  END IF;

  -- THE SAME TOURNAMENT NOT STARTING IS ONE ISSUE (OWNER_ALERT_NAMES_ITS_GAME_20261225).
  -- Every engine cutover cleared and re-raised this alert, so one stuck event
  -- reached the owner again after each one. The same set of events is held to
  -- the 12 hour reminder; a different event is a different issue.
  IF NEW.alertname = 'TournamentNeverStarted' THEN
    v_subject_key := v_subject ->> 'key';
    -- Already told: every event stuck now was in the last message about this alert.
    v_same_subject := v_subject_key IS NOT NULL AND v_state.last_subject_key IS NOT NULL
      AND split_part(v_state.last_subject_key, ':', 1) = NEW.alertname
      AND string_to_array(split_part(v_subject_key, ':', 2), ',') <@ string_to_array(split_part(v_state.last_subject_key, ':', 2), ',');
    IF v_same_subject THEN
      v_page := v_page AND (v_state.last_paged_at IS NULL OR v_now - v_state.last_paged_at >= c_reminder);
    ELSIF v_subject_key IS NOT NULL AND v_state.last_subject_key IS NOT NULL AND NOT v_dampened THEN
      -- Another event is stuck: a new issue, however recent the last message.
      v_page := true;
    END IF;
  END IF;

  -- A_FROZEN_TOURNAMENT_REACHES_THE_OWNER_20261230 (owner order 2026-12-30:
  -- a tournament frozen even five minutes is not acceptable). One tournament
  -- frozen is one issue: its restart loop, its starved database lane and its
  -- unrecorded busts are the same event seen three ways, so the same
  -- tournament is sent again after 30 minutes at the earliest. Another
  -- tournament is another issue and is sent at once. The anti-flap rule above
  -- still holds.
  IF v_kind = 'tournament_frozen' THEN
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
    -- A repeat of what he was already told does not restart the three hour
    -- quiet period: a different outage right after it must still reach him.
    UPDATE public.ca_owner_page_state
       SET last_firing_at = CASE WHEN v_same_subject THEN last_firing_at ELSE v_now END,
           held_since_page = held_since_page + 1
     WHERE kind = v_kind;
    RETURN NULL;
  END IF;

  v_title := CASE v_kind
               WHEN 'dealing' THEN 'Tables Have Stopped Dealing'
               WHEN 'restarts' THEN 'Engine Restart Storm'
               WHEN 'releases' THEN 'Engine Update Missed At 4 AM'
               WHEN 'daily_window' THEN '3 AM Lobby Close Keeps Failing'
               WHEN 'migrations' THEN 'Merged Migration Not Installed'
               WHEN 'cutover_readiness' THEN '4 AM Engine Update At Risk'
               WHEN 'hand_delay' THEN 'Unintended Delay Between Hands'
               WHEN 'domain_renewal' THEN 'Domain Renewal Due'
               WHEN 'certificate_expiry' THEN 'Certificate Renewal Failed'
               WHEN 'hetzner_blocked' THEN 'Hetzner Blocked Our Servers'
               WHEN 'engine_unreachable' THEN 'Engine Unreachable From Outside'
               WHEN 'stage_held' THEN 'Tournament Day Is Held'
               WHEN 'tournament_frozen' THEN 'Tournament Is Frozen'
               WHEN 'settlement_blocked' THEN 'Tables Are Stuck After A Hand'
               ELSE 'Money Check Failed'
             END;

  IF v_kind = 'hand_delay' THEN
    v_raw_delay_kind := btrim(COALESCE(NEW.payload->'original_event'->'context'->>'kind', ''));
    v_raw_delay_shape := btrim(COALESCE(NEW.payload->'original_event'->'context'->>'shape', ''));
    v_delay_kind_label := CASE lower(v_raw_delay_kind)
      WHEN 'tournament' THEN 'Tournament'
      WHEN 'cash' THEN 'Cash'
      ELSE initcap(replace(v_raw_delay_kind, '_', ' '))
    END;
    v_delay_shape_label := CASE lower(v_raw_delay_shape)
      WHEN 'all_in_showdown' THEN 'All-In Showdown'
      WHEN 'showdown_river_chips' THEN 'Showdown River Chips'
      WHEN 'showdown_checked_river' THEN 'Showdown Checked River'
      WHEN 'cash_bust' THEN 'Cash Bust'
      WHEN 'rit' THEN 'Run-It-Twice'
      WHEN 'fold' THEN 'Fold'
      ELSE regexp_replace(initcap(replace(v_raw_delay_shape, '_', ' ')), '^All In(\M|\s)', 'All-In\1')
    END;
  END IF;

  -- OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000).
  v_summary := btrim(COALESCE(
      NULLIF(CASE WHEN v_kind = 'hand_delay' THEN format(
        '%s %s hands have been delayed for %s minutes (p95 +%s ms over the %s ms budget).%s',
        v_delay_kind_label, v_delay_shape_label,
        NEW.payload->'original_event'->'context'->>'sustained_minutes',
        NEW.payload->'original_event'->'context'->>'unintended_p95_ms',
        NEW.payload->'original_event'->'context'->>'budget_ms',
        COALESCE(' ' || NULLIF(NEW.payload->'original_event'->'context'->>'attribution', ''), '')) END, ''),
      -- A_KNOCKOUT_BACKLOG_REACHES_THE_OWNER_20261230: the knockout watch
      -- writes for an engineer, so its count, tournament and wait are said
      -- here in the owner's words.
      NULLIF(CASE WHEN v_kind = 'tournament_frozen' AND NEW.alertname = 'fn_ca_bust_backlog_page' THEN format(
        '%s knocked out of %s %s waited %s minutes to be recorded out. They still show at their tables with no chips, the player count and the payouts are behind, and tables cannot be combined until each one is recorded.',
        CASE WHEN NEW.payload->'original_event'->'context'->>'backlog' = '1' THEN '1 player'
             ELSE COALESCE(NEW.payload->'original_event'->'context'->>'backlog', 'Some') || ' players' END,
        COALESCE(NULLIF(btrim(NEW.payload->'original_event'->'context'->>'tournament_name'), ''), 'a tournament'),
        CASE WHEN NEW.payload->'original_event'->'context'->>'backlog' = '1' THEN 'has' ELSE 'have' END,
        COALESCE(NEW.payload->'original_event'->'context'->>'oldest_minutes', 'several')) END, ''),
      NULLIF(CASE WHEN v_kind IN ('releases', 'daily_window', 'migrations', 'cutover_readiness') THEN NEW.payload->>'summary' END, ''),
      NULLIF(NEW.payload->'alert'->'annotations'->>'summary', ''),
      NULLIF(NEW.payload->'original_event'->>'summary', ''),
      NULLIF(NEW.payload->>'summary', ''),
      NULLIF(btrim(NEW.payload->'original_notification'->>'message'), ''),
      NULLIF(NEW.payload->'original_notification'->>'title', ''),
      NEW.alertname));
  IF length(v_summary) > 500 THEN
    v_summary := regexp_replace(left(v_summary, 497), '\s+\S*$', '') || '...';
  END IF;

  IF v_state.window_started_at IS NULL OR v_now - v_state.window_started_at >= c_flap_window THEN
    v_next_window_start := v_now;
    v_next_pages_in_window := 1;
  ELSE
    v_next_window_start := v_state.window_started_at;
    v_next_pages_in_window := COALESCE(v_state.pages_in_window, 0) + 1;
  END IF;

  -- OWNER_ALERT_NAMES_ITS_GAME_20261225 (owner order 2026-12-25: "TELL ME WHAT
  -- THE ISSUE IS, WHAT TABLE OR TOURNAMENT IS EFFECTED IN THE MESSAGE"). The
  -- metric behind an alert carries a count and no name, so the name, the facts
  -- and the reason are read here. If that read fails the page still goes out
  -- with its original summary and id tags.
  BEGIN
    IF v_subject IS NULL THEN
      v_subject := smarter_private.ca_owner_alert_subject(NEW.alertname, v_table_id::uuid, v_tournament_id::uuid);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    v_subject := NULL;
    RAISE WARNING 'owner page % could not name its game: %', NEW.id, SQLERRM;
  END;
  IF v_subject ? 'headline' THEN
    v_headline := v_subject ->> 'headline';
    v_summary := CASE
      WHEN COALESCE((v_subject ->> 'whole_floor')::boolean, false) OR COALESCE((v_subject ->> 'cleared')::boolean, false)
        THEN rtrim(v_summary, '. ') || '. ' || (v_subject ->> 'detail')
      ELSE v_subject ->> 'detail' END;
    v_tournament_id := COALESCE(v_tournament_id, v_subject ->> 'tournament_id');
    v_table_id := COALESCE(v_table_id, v_subject ->> 'table_id');
  ELSIF v_subject ? 'name' THEN
    IF position((v_subject ->> 'name') in v_summary) = 0 THEN
      v_summary := rtrim(v_summary, '. ') || '. ' || (v_subject ->> 'detail');
    END IF;
  ELSE
    v_entity_tag := concat_ws(' ',
      CASE WHEN v_table_id IS NOT NULL AND position(left(v_table_id, 8) in v_summary) = 0
           THEN format('[table %s]', left(v_table_id, 8)) END,
      CASE WHEN v_tournament_id IS NOT NULL AND position(left(v_tournament_id, 8) in v_summary) = 0
           THEN format('[tournament %s]', left(v_tournament_id, 8)) END);
    IF v_entity_tag <> '' THEN
      v_summary := left(v_summary || ' ' || v_entity_tag, 540);
    END IF;
  END IF;
  -- The bell keeps v_title: the push guard and the World Hub route by it.
  v_headline := COALESCE(v_headline, v_title);
  v_held_suffix := CASE
    WHEN v_state.held_since_page > 0 THEN
      CASE WHEN v_summary ~ '[.!?]$' THEN '' ELSE '.' END
      || format(' This kind of alert also fired %s more %s since the last message.', v_state.held_since_page,
                CASE WHEN v_state.held_since_page = 1 THEN 'time' ELSE 'times' END)
    ELSE '' END;

  v_action_url := CASE
    WHEN v_kind = 'money' THEN '/hub/club-arena/financial-incidents'
    WHEN v_tournament_id IS NOT NULL THEN '/hub/club-arena/tournaments/' || v_tournament_id
    WHEN v_table_id IS NOT NULL THEN '/hub/club-arena/table/' || v_table_id
    ELSE '/hub/club-arena'
  END;

  FOR v_rec IN
    SELECT DISTINCT r.user_id FROM public.ca_incident_recipients r
     WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
  LOOP
    PERFORM public.fn_raise_notification(
      v_rec, 'system', v_title,
      CASE WHEN v_headline = v_title THEN '' ELSE v_headline || E'\n' END || v_summary || v_held_suffix,
      v_action_url,
      jsonb_build_object(
        'source', 'owner-real-alert',
        'alert_source', NEW.source,
        'kind', v_kind,
        'alert', NEW.alertname,
        'inbox_id', NEW.id,
        'held_since_last_page', v_state.held_since_page,
        'pages_in_24h', v_next_pages_in_window,
        'table_id', v_table_id,
        'tournament_id', v_tournament_id,
        'action_url', v_action_url
      ));
  END LOOP;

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
      left(upper(v_headline) || E'\n' || left(v_summary, 1600)
           || v_held_suffix
           || E'\nOpen: https://smarter.poker' || v_action_url, 2000),
      'text',
      jsonb_build_object('kind', 'owner_critical_alert', 'alert_kind', v_kind, 'alert', NEW.alertname,
                         'inbox_id', NEW.id, 'action_url', v_action_url,
                         'table_id', v_table_id, 'tournament_id', v_tournament_id));
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % did not reach Messenger: %', NEW.id, SQLERRM;
  END;

  UPDATE public.ca_owner_page_state
     SET last_firing_at = v_now, last_paged_at = v_now, held_since_page = 0, last_subject_key = COALESCE(v_subject_key, v_state.last_subject_key),
         pages_sent = pages_sent + 1,
         window_started_at = v_next_window_start,
         pages_in_window = v_next_pages_in_window
   WHERE kind = v_kind;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
    RAISE;
  END IF;
  RAISE WARNING 'fn_ca_a_real_alert_reaches_the_owner failed for %: %', NEW.id, SQLERRM;
  RETURN NULL;
END;
$function$;

-- Already closed in production; stated here so this file can never reopen it.
REVOKE EXECUTE ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.ca_club_is_the_owners
DO $probe$
BEGIN
  IF smarter_private.ca_club_is_the_owners(NULL, NULL) IS NOT TRUE
     OR smarter_private.ca_club_is_the_owners(gen_random_uuid(), NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'a game whose club cannot be read no longer pages';
  END IF;
END $probe$;

-- @probe-for: smarter_private.ca_owner_alert_subject
-- Every alert of the dealing kind either says what is affected or says none of it is his.
DO $probe$
DECLARE
  v_name text;
  v_got jsonb;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['TournamentNeverStarted', 'MttPlayStopped', 'SLOTableHasStalled', 'EngineDown'] LOOP
    v_got := smarter_private.ca_owner_alert_subject(v_name, NULL, NULL);
    IF NOT COALESCE(v_got ? 'outside_owners_clubs', false)
       AND (COALESCE(v_got ->> 'headline', '') = '' OR COALESCE(v_got ->> 'detail', '') = '') THEN
      RAISE EXCEPTION '% reaches the owner without saying what is affected: %', v_name, v_got;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_a_real_alert_reaches_the_owner
-- On a temporary inbox, with a message just sent so nothing is sent here: an engine
-- outage is counted, and a stopped table in somebody else's club is not.
DO $probe$
DECLARE
  v_foreign uuid;
  v_before integer;
  v_after integer;
BEGIN
  CREATE TEMP TABLE probe_alert_inbox (id bigint, source text, alertname text, severity text, payload jsonb) ON COMMIT DROP;
  CREATE TRIGGER probe_page AFTER INSERT ON probe_alert_inbox
    FOR EACH ROW EXECUTE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner();
  UPDATE public.ca_owner_page_state SET last_firing_at = clock_timestamp(), last_paged_at = clock_timestamp()
   WHERE kind = 'dealing' RETURNING held_since_page INTO v_before;
  INSERT INTO probe_alert_inbox VALUES (-1, 'alertmanager', 'EngineDown', 'critical', '{}');
  SELECT held_since_page INTO v_after FROM public.ca_owner_page_state WHERE kind = 'dealing';
  IF v_after IS DISTINCT FROM v_before + 1 THEN
    RAISE EXCEPTION 'an engine outage no longer reaches the owner page';
  END IF;
  SELECT tb.id INTO v_foreign FROM public.clubs c JOIN public.tables tb ON tb.club_id = c.id
   WHERE NOT smarter_private.ca_club_is_the_owners(c.id, NULL) LIMIT 1;
  IF v_foreign IS NOT NULL THEN
    INSERT INTO probe_alert_inbox VALUES (-2, 'ca-stall-watch', 'TableStoppedDealing', 'critical', jsonb_build_object('table_id', v_foreign));
    SELECT held_since_page INTO v_after FROM public.ca_owner_page_state WHERE kind = 'dealing';
    IF v_after IS DISTINCT FROM v_before + 1 THEN
      RAISE EXCEPTION 'a table in another club still reaches the owner page';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_a_real_alert_reaches_the_owner()', '19f8ff8aa34308ecc8776a6cba8be7ca', 'aa519e5a99f3a5a31ecaffe3905e5385'),
    ('smarter_private.ca_owner_alert_subject(text,uuid,uuid)', 'e386c87ce95bc79b4574cac8731219f6', 'f754531c5700b7b5870325404de9baf9')
  ) AS installed(signature, pre, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'OWNER_ALERTS_ARE_HIS_CLUBS: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
