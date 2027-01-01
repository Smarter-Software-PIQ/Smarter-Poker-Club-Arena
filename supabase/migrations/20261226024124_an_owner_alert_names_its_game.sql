-- 20261226024124_an_owner_alert_names_its_game.sql
--
-- AN OWNER ALERT NAMES THE GAME IT IS ABOUT (owner order, Dan, 2026-12-25 20:03
-- Chicago: "YOU NEED TO TELL ME WHAT THE ISSUE IS, WHAT TABLE OR TOURNAMENT IS
-- EFFECTED IN THE MESSAGE").
--
-- WHAT HE SAW, three times on December 25: "TABLES HAVE STOPPED DEALING / 1
-- MTT(s) past their start time and never started", with a link to the lobby. It
-- was one event, Satellite Into Sunday 200 Deep Stack (4522f699), due 11:15 AM
-- Chicago (its start refusal is fixed by #14513).
--
-- 1. WHY IT SAID NOTHING. The owner page repeated the metric's own summary. A
-- metric carries a count and no name, and the title blamed tables for every
-- alert of the kind. ca_owner_alert_subject reads the same population as the
-- metric and gives the name, club, due time, lateness, entries and reason. The
-- page uses it for every alert of the 'dealing' kind, and turns the "[table
-- 472b5757]" tag of every other kind into the table's name. If the name cannot
-- be read the page still goes out with its old summary.
--
-- 2. ONE STUCK EVENT, ONE MESSAGE. Each three-hour engine cutover cleared and
-- re-raised the alert, so the same event was sent again. The same set of events
-- now waits for the existing 12 hour reminder. A different event is a new issue.
--
-- The bell keeps its title: the push guard and the World Hub route by it.
-- No chips, seats, rosters or tournament rows are written.
--
-- @replaces-md5: public.fn_ca_a_real_alert_reaches_the_owner()=81ff25ad9fdfe8ea86e5374859fe50c9
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'OWNER_ALERT_NAMES_ITS_GAME_20261225') > 0
-- @live-proof: smarter_private.ca_owner_alert_subject('TournamentNeverStarted', NULL, NULL) ? 'headline'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) IS DISTINCT FROM '81ff25ad9fdfe8ea86e5374859fe50c9' THEN
    RAISE EXCEPTION 'OWNER_ALERT_NAMES_ITS_GAME: fn_ca_a_real_alert_reaches_the_owner pre-image drift';
  END IF;
END
$pre$;

-- 1. What an owner alert is about, in plain words.
CREATE OR REPLACE FUNCTION smarter_private.ca_plain_duration(p_span interval)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE
    WHEN s.n < 120 THEN s.n || CASE WHEN s.n = 1 THEN ' second' ELSE ' seconds' END
    WHEN s.n < 7200 THEN (s.n / 60) || ' minutes'
    ELSE (s.n / 3600) || ' hours ' || ((s.n % 3600) / 60) || ' minutes' END
    FROM (SELECT greatest(0, floor(extract(epoch FROM p_span)))::bigint AS n) AS s;
$function$;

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
      SELECT t.*, c.name AS club_name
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
       ORDER BY t.start_time, t.id
       LIMIT 50
    LOOP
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
             COALESCE(t.started_at, t.start_time, t.created_at) AS began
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
       ORDER BY t.start_time, t.id
       LIMIT 50
    LOOP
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
      SELECT tb.id, tb.name, c.name AS club_name, tb.tournament_id, w.first_seen_at, w.ms_since_progress, w.people_waiting
        FROM public.tables tb
        LEFT JOIN public.clubs c ON c.id = tb.club_id
        LEFT JOIN smarter_private.ca_table_stall_watch w ON w.table_id = tb.id
       WHERE CASE WHEN p_table_id IS NOT NULL THEN tb.id = p_table_id
                  ELSE tb.id IN (SELECT s.table_id FROM smarter_private.ca_table_stall_watch s
                                  WHERE s.intended_reason IS NULL) END
       ORDER BY w.people_waiting DESC NULLS LAST, w.ms_since_progress DESC NULLS LAST, tb.id
       LIMIT 50
    LOOP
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
      SELECT tb.id, tb.name, c.name AS club_name INTO r
        FROM public.tables tb LEFT JOIN public.clubs c ON c.id = tb.club_id WHERE tb.id = p_table_id;
    ELSIF p_tournament_id IS NOT NULL THEN
      SELECT t.id, t.name, c.name AS club_name INTO r
        FROM public.tournaments t LEFT JOIN public.clubs c ON c.id = t.club_id WHERE t.id = p_tournament_id;
    ELSE
      RETURN NULL;
    END IF;
    IF r.id IS NULL THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('name', r.name,
      'detail', format('%s: %s (%s).', CASE WHEN p_table_id IS NOT NULL THEN 'Table' ELSE 'Tournament' END,
                       r.name, COALESCE(r.club_name, 'unknown club')));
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

REVOKE ALL ON FUNCTION smarter_private.ca_plain_duration(interval) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_alert_subject(text, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- 2. The owner page uses it.
ALTER TABLE public.ca_owner_page_state ADD COLUMN IF NOT EXISTS last_subject_key text;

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
    BEGIN
      v_subject := smarter_private.ca_owner_alert_subject(NEW.alertname, NULL, NULL);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_subject := NULL;
    END;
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

-- @probe-for: smarter_private.ca_plain_duration
DO $probe$
BEGIN
  IF smarter_private.ca_plain_duration(interval '69 seconds') <> '69 seconds'
     OR smarter_private.ca_plain_duration(interval '45 minutes') <> '45 minutes'
     OR smarter_private.ca_plain_duration(interval '7 hours 52 minutes') <> '7 hours 52 minutes' THEN
    RAISE EXCEPTION 'ca_plain_duration does not read as plain words';
  END IF;
END $probe$;

-- @probe-for: smarter_private.ca_owner_alert_subject
-- Every alert of the dealing kind has a headline, and an unknown one stays unknown.
DO $probe$
DECLARE
  v_name text;
  v_got jsonb;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['TournamentNeverStarted', 'MttPlayStopped', 'MttFleetNotDealing', 'SLOTableHasStalled',
      'PokerTournamentTableNeverStarted', 'SLOHandsAreNotBeingDealt', 'EngineHandsStopped', 'EngineLivenessDead',
      'EngineDown', 'EngineScrapeDown', 'EngineDiscoveryStalled', 'EngineFleetThroughputCollapsed', 'TournamentFleetUnserved'] LOOP
    IF public.fn_ca_owner_page_kind('alertmanager', v_name, 'critical') IS DISTINCT FROM 'dealing' THEN
      RAISE EXCEPTION '% no longer pages as dealing', v_name;
    END IF;
    v_got := smarter_private.ca_owner_alert_subject(v_name, NULL, NULL);
    IF COALESCE(v_got ->> 'headline', '') = '' OR COALESCE(v_got ->> 'detail', '') = '' THEN
      RAISE EXCEPTION '% reaches the owner without saying what is affected: %', v_name, v_got;
    END IF;
  END LOOP;
  IF smarter_private.ca_owner_alert_subject('SomethingElse', NULL, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'an alert with no known subject invented one';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_a_real_alert_reaches_the_owner()', '81ff25ad9fdfe8ea86e5374859fe50c9', '6060d98617ec7564d7136f0f893d9373')
  ) AS installed(signature, pre, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'OWNER_ALERT_NAMES_ITS_GAME: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
