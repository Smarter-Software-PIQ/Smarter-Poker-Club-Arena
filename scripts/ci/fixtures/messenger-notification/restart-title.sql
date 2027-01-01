-- The two functions 20270101213734 changes, as 20270101213000 leaves them (md5
-- 186efc1b91136f8d0baafec1d3373459 and 0d39501508fe6031984d9edf2dc5cb84). This chain does not
-- install their migrations.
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
  -- A record, not the table's row type: a type that cannot be read stops the
  -- function before its handler, and the alert itself would not be recorded.
  v_state record;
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
  v_keys text[];
  v_may_page boolean;
  v_told_before boolean;
  v_game_pages integer;
  v_issue text;
  v_storm jsonb;
  v_games text[];
  v_held boolean := false;
  v_reached boolean := false;
  v_messaged boolean := false;
  v_error text;
  v_plain jsonb := '[]'::jsonb;
  v_locked boolean := false;
  v_lock_timeout_before text := current_setting('lock_timeout');
  v_lock_timeout text;
BEGIN
  -- A_BROKEN_READER_NEVER_COSTS_A_PAGE_20261231. Every function this route
  -- calls is called in a block of its own. One that fails is a warning and the
  -- page goes out without what it would have said. Only an error that a retry
  -- can cure is raised again, for the writer of the alert to retry.
  BEGIN
    v_kind := public.fn_ca_owner_page_kind(NEW.source, NEW.alertname, NEW.severity);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % could not read its kind: %', NEW.id, SQLERRM;
    -- The names that have already reached him are on record with their kind.
    IF NEW.severity = 'critical' THEN
      SELECT x.kind INTO v_kind FROM smarter_private.ca_owner_alert_trials x
       WHERE x.source = NEW.source AND x.graduated_at IS NOT NULL
         AND (x.alertname = NEW.alertname OR (right(x.alertname, 1) = '%' AND starts_with(NEW.alertname, left(x.alertname, -1))))
       ORDER BY length(x.alertname) DESC LIMIT 1;
    END IF;
  END;
  IF v_kind IS NULL THEN RETURN NULL; END IF;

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
               WHEN 'locked_out' THEN 'People May Not Be Able To Get In'
               ELSE 'Money Check Failed'
             END;

  BEGIN
    IF v_kind = 'dealing' AND NEW.source = 'alertmanager'
       AND NEW.alertname IN ('SLOTableHasStalled', 'MttPlayStopped', 'MttFleetNotDealing')
       AND NOT public.fn_ca_stall_watch_confirms_people_stuck() THEN
      RETURN NULL;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % could not ask the table watch who is stuck: %', NEW.id, SQLERRM;
  END;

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
  -- A_NEW_ALERT_IS_TRIED_IN_SILENCE_20261231 (owner list, 2026-12-31: the
  -- frozen alert reached his phone the same night it shipped and was wrong
  -- twice). An alert name reaches him only after 24 hours recorded for the
  -- agents alone with no false alarm. A mapped name with no trial record
  -- starts its trial here. The alert row stays recorded and says it is on
  -- trial. A trial that cannot be read never costs him a page.
  BEGIN
    IF NOT smarter_private.ca_owner_alert_trial_passed(NEW.source, NEW.alertname, v_kind, NEW.id, v_table_id, v_tournament_id) THEN
      RETURN NULL;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % could not read its trial: %', NEW.id, SQLERRM;
  END;

  -- A_GAME_WITH_NOTHING_TO_FREEZE_IS_NOT_PAGED_20261231. An alert that names a
  -- game which is over, or which is still waiting for its players and has dealt
  -- no hand, is about nothing that can be stuck. A game that cannot be read is
  -- paged as before.
  BEGIN
    IF v_kind IN ('dealing', 'stage_held', 'tournament_frozen')
       AND smarter_private.ca_owner_alert_game_at_rest(v_table_id, v_tournament_id) IS NOT NULL THEN
      RETURN NULL;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % could not read whether its game is at rest: %', NEW.id, SQLERRM;
  END;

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
    -- AN_ALERT_ALREADY_CLEAR_IS_NOT_PAGED_20261231. These three count
    -- tournaments in this database and name none. When the same count, read
    -- now, finds nobody late or stopped (the event finished, was cancelled,
    -- went on its break or started), there is nothing to tell him.
    IF NEW.alertname IN ('TournamentNeverStarted', 'MttPlayStopped', 'MttFleetNotDealing')
       AND COALESCE((v_subject ->> 'cleared')::boolean, false) THEN
      RETURN NULL;
    END IF;
    IF v_subject ? 'outside_owners_clubs' THEN RETURN NULL; END IF;
  END IF;

  SELECT * INTO v_state FROM public.ca_owner_page_state WHERE kind = v_kind FOR UPDATE;
  IF NOT FOUND THEN
    -- A kind that has never paged has no state yet. That is no reason to be silent.
    INSERT INTO public.ca_owner_page_state (kind) VALUES (v_kind) ON CONFLICT DO NOTHING;
    SELECT * INTO v_state FROM public.ca_owner_page_state WHERE kind = v_kind FOR UPDATE;
  END IF;
  -- Read after the lock: an alert that waited here for another page must not
  -- be judged at a time before that page was sent.
  v_now := clock_timestamp();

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

  -- A_STOPPED_GAME_IS_LIMITED_ON_ITS_OWN_20261231. A stopped table or a held
  -- day is limited per game, like a frozen tournament: another table or
  -- tournament pages at once, whatever was said about the rest. The same game
  -- is a new episode after three quiet hours and is said again after twelve,
  -- as before, and three pages about it in 24 hours put the next six hours
  -- off. All alerts about the whole floor are one subject.
  -- THE SAME TOURNAMENT NOT STARTING IS ONE ISSUE (OWNER_ALERT_NAMES_ITS_GAME_20261225).
  -- Every engine cutover cleared and re-raised that alert, so one stuck event
  -- waits for the 12 hour reminder; a different event is a different issue.
  IF v_kind IN ('dealing', 'stage_held') THEN
    v_subject_key := CASE WHEN NEW.alertname = 'TournamentNeverStarted' THEN v_subject ->> 'key' END;
    BEGIN
      v_keys := smarter_private.ca_owner_dealing_game_keys(v_kind, NEW.alertname, v_subject, v_table_id, v_tournament_id);
      SELECT m.may_page, m.told_before, m.pages INTO v_may_page, v_told_before, v_game_pages
        FROM smarter_private.ca_owner_games_may_page(v_kind, v_keys, v_now, c_reminder,
               CASE WHEN NEW.alertname = 'TournamentNeverStarted' THEN NULL ELSE c_new_episode END) m;
      v_page := v_may_page;
      v_same_subject := v_told_before;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_page := true;
      RAISE WARNING 'owner page % could not read the limit of its game: %', NEW.id, SQLERRM;
    END;
    BEGIN
      PERFORM smarter_private.ca_owner_games_fired(v_kind, v_keys, v_now);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      RAISE WARNING 'owner page % could not remember that its game fired: %', NEW.id, SQLERRM;
    END;
    IF NEW.alertname = 'TableStoppedDealing' THEN
      BEGIN
        v_subject := COALESCE(smarter_private.ca_owner_tournament_tables_subject(split_part(v_keys[1], ':', 2), NEW.payload -> 'facts'), v_subject);
      EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
          RAISE;
        END IF;
        RAISE WARNING 'owner page % could not count the tables of its tournament: %', NEW.id, SQLERRM;
      END;
    END IF;
  END IF;

  -- A_SECOND_GAME_IS_NEVER_HIDDEN_20270101 (2026-12-31: the Nightly used the
  -- limit of hand delay, and two slow cash tables were not sent). One slow game
  -- is sent once in three hours, whatever its hands are. A money problem keeps
  -- the three quiet hours and the twelve hour reminder, each problem its own.
  IF v_kind IN ('hand_delay', 'money', 'locked_out') THEN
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
               CASE WHEN v_kind <> 'hand_delay' THEN c_new_episode END) m;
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

  -- A_FROZEN_TOURNAMENT_REACHES_THE_OWNER_20261230 (owner order 2026-12-30:
  -- a tournament frozen even five minutes is not acceptable). One tournament
  -- frozen is one issue: its restart loop, its starved database lane and its
  -- unrecorded busts are the same event seen three ways, so the same
  -- tournament is sent again after 30 minutes at the earliest. Another
  -- tournament is another issue and is sent at once.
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
      -- A_FINISHED_TOURNAMENT_IS_NOT_FROZEN_20261231 (owner, 2026-12-31 01:59
      -- Chicago, paged "frozen" for PLO4 Heads-Up 2, which had completed and
      -- paid six minutes earlier). A tournament that has COMPLETED or been
      -- CANCELLED has no table left to freeze, whatever a signal still says
      -- about it: nothing is sent and the page state is untouched. A
      -- tournament that is running, or that cannot be read, is paged as before.
      IF EXISTS (
        SELECT 1
          FROM public.tournaments t
         WHERE t.id = v_tournament_id::uuid
           AND t.status IN ('COMPLETED', 'CANCELLED')
      ) THEN
        RETURN NULL;
      END IF;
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
    -- THE_LIMIT_IS_PER_GAME_20261231. The anti-flap limit counts this
    -- tournament's own pages, not the kind's: three pages about others can no
    -- longer hold the first page about this one for six hours. A page whose
    -- tournament was already over when it was sent counts toward nothing.
    v_keys := ARRAY[v_subject_key];
    BEGIN
      SELECT m.may_page, m.told_before, m.pages INTO v_may_page, v_told_before, v_game_pages
        FROM smarter_private.ca_owner_games_may_page(v_kind, v_keys, v_now) m;
      v_page := v_may_page;
      v_same_subject := v_told_before;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_page := true;
      RAISE WARNING 'owner page % could not read the limit of its tournament: %', NEW.id, SQLERRM;
    END;
  END IF;

  -- A_BLOCKED_SETTLEMENT_REACHES_THE_OWNER_20261230 (owner order 2026-12-30:
  -- a tournament frozen even five minutes is not acceptable; and 21:53 the
  -- same night: only games in his own clubs). Hands whose results cannot be
  -- saved stop their tables. The games are read here, before the page state,
  -- so an alert that is about nobody of his writes nothing and cannot hold
  -- back one that is. It cleared and fired again six times in 36 minutes on
  -- 2026-12-30, so it is sent again after 30 minutes at the earliest.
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
    -- THE_LIMIT_IS_PER_GAME_20261231: each stopped tournament has its own 30
    -- minutes and its own limit, and his cash tables share one. When the table
    -- watch shows nothing stopped, every page of this kind counts.
    BEGIN
      v_keys := smarter_private.ca_owner_stopped_game_keys();
      SELECT m.may_page, m.told_before, m.pages INTO v_may_page, v_told_before, v_game_pages
        FROM smarter_private.ca_owner_games_may_page(v_kind, v_keys, v_now) m;
      v_page := v_may_page;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_page := true;
      RAISE WARNING 'owner page % could not read the limit of the stopped games: %', NEW.id, SQLERRM;
    END;
  END IF;

  -- A_STORM_IS_ONE_SUMMARY_20261231. Forty tables that stop together were
  -- forty messages. After five pages of one kind in ten minutes he gets one
  -- summary with the count and the names. For the next ten minutes another
  -- game is added to that message; after them it pages like any other. When
  -- the summary cannot be read or changed the page goes out by itself.
  v_page := COALESCE(v_page, true);
  IF v_page AND v_kind IN ('tournament_frozen', 'settlement_blocked', 'dealing', 'stage_held', 'money') THEN
    v_games := COALESCE(NULLIF(v_keys, '{}'), ARRAY[v_kind || ':' || COALESCE(v_tournament_id, v_table_id, 'unknown')]);
    BEGIN
      v_storm := smarter_private.ca_owner_page_storm(v_kind, v_games, v_now);
      IF v_storm ? 'held_in' THEN
        v_page := NOT smarter_private.ca_owner_summary_adds((v_storm ->> 'held_in')::bigint, v_games);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_page := true;
      v_storm := NULL;
      RAISE WARNING 'owner page % could not be put in a summary: %', NEW.id, SQLERRM;
    END;
  END IF;

  -- SLOW_HANDS_ARE_TWO_MESSAGES_AN_HOUR_20270101. After two messages about
  -- slow hands in an hour the next slow game makes one summary of them all.
  -- While that summary is in front of him no other message about slow hands
  -- goes out: smarter_private.ca_owner_slow_hands_update names the later games.
  IF v_page AND v_kind = 'hand_delay' THEN
    BEGIN
      v_storm := smarter_private.ca_owner_slow_hands_cap(v_keys, v_now);
      v_page := NOT COALESCE(v_storm ? 'held', false);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_page := true;
      v_storm := NULL;
      RAISE WARNING 'owner page % could not be put in the summary of slow hands: %', NEW.id, SQLERRM;
    END;
  END IF;

  IF NOT v_page THEN
    v_held := true;
    -- A repeat of what he was already told does not restart the three hour
    -- quiet period: a different outage right after it must still reach him.
    UPDATE public.ca_owner_page_state
       SET last_firing_at = CASE WHEN v_same_subject THEN last_firing_at ELSE v_now END,
           held_since_page = held_since_page + 1
     WHERE kind = v_kind;
    RETURN NULL;
  END IF;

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

  v_next_pages_in_window := COALESCE(v_game_pages + 1, v_next_pages_in_window);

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
    -- A slow hand's table is named only when it is known to be his.
    v_subject := CASE WHEN v_kind = 'hand_delay' THEN '{"outside_owners_clubs": 1}'::jsonb END;
    RAISE WARNING 'owner page % could not name its game: %', NEW.id, SQLERRM;
  END;
  -- A_SLOW_HAND_NAMES_ONLY_HIS_TABLES_20261231: the delay is about the whole
  -- floor and is still sent. The slowest table is named only when it is his.
  IF v_kind = 'hand_delay' AND v_subject ? 'outside_owners_clubs' THEN
    v_summary := regexp_replace(v_summary, ' +?Top (table|tournament): .*?(?= Slowest phase:|$)', '');
    v_table_id := NULL;
    v_tournament_id := NULL;
    v_subject := NULL;
  END IF;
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
  IF v_storm ? 'headline' THEN
    v_headline := v_storm ->> 'headline';
    v_summary := v_storm ->> 'detail';
    v_keys := ARRAY(SELECT jsonb_array_elements_text(v_storm -> 'told'));
    v_tournament_id := NULL;
    v_table_id := NULL;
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

  BEGIN
    FOR v_rec IN
      SELECT DISTINCT r.user_id FROM public.ca_incident_recipients r
       WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
    LOOP
      BEGIN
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
        v_reached := true;
      EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
          RAISE;
        END IF;
        RAISE WARNING 'owner page % did not reach the bell: %', NEW.id, SQLERRM;
      END;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % could not read who to tell: %', NEW.id, SQLERRM;
  END;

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
    v_reached := true;
    v_messaged := true;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % did not reach Messenger: %', NEW.id, SQLERRM;
  END;

  -- Neither the bell nor Messenger took it: nothing was said, so nothing may
  -- be written down as said, and the plain page below is tried.
  IF NOT v_reached THEN
    RAISE EXCEPTION 'neither the bell nor Messenger took the page';
  END IF;

  -- EVERY_PAGE_IS_ON_THE_LEDGER_20261231: what he was told, about which game
  -- and when. The per game limit reads it.
  BEGIN
    v_issue := v_kind;
    BEGIN
      v_issue := smarter_private.ca_owner_alert_issue(v_kind, NEW.source, NEW.alertname, NEW.payload);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      RAISE WARNING 'owner page % could not say what it is about: %', NEW.id, SQLERRM;
    END;
    INSERT INTO smarter_private.ca_owner_pages
      (inbox_id, kind, alert_source, alertname, issue, subject_keys, tournament_id, table_id, headline, games, in_messenger, paged_at)
    VALUES (NEW.id, v_kind, NEW.source, NEW.alertname, v_issue, COALESCE(v_keys, '{}'),
            CASE WHEN pg_input_is_valid(COALESCE(v_tournament_id, ''), 'uuid') THEN v_tournament_id::uuid END,
            CASE WHEN pg_input_is_valid(COALESCE(v_table_id, ''), 'uuid') THEN v_table_id::uuid END,
            v_headline, CASE WHEN v_storm ? 'games' THEN ARRAY(SELECT jsonb_array_elements_text(v_storm -> 'games')) END, v_messaged, v_now);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % is not on the ledger: %', NEW.id, SQLERRM;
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
  v_error := SQLSTATE || ' ' || SQLERRM;
  RAISE WARNING 'fn_ca_a_real_alert_reaches_the_owner failed for %: %', NEW.id, v_error;
  -- A_BROKEN_ROUTE_NEVER_WAITS_LONG_20261231. One broken alert at a time, so
  -- each sees the plain pages before it, but another transaction that holds
  -- the lock may be long: after a second this alert goes on without it. From
  -- here on a lock that cannot be had is a warning and never an error, because
  -- an error would take the alert row with it.
  FOR i IN 1..20 LOOP
    v_locked := pg_try_advisory_xact_lock(hashtextextended('owner-plain-page', 0));
    EXIT WHEN v_locked;
    PERFORM pg_sleep(0.05);
  END LOOP;
  v_lock_timeout := CASE WHEN v_lock_timeout_before::interval > interval '0' AND v_lock_timeout_before::interval < interval '900 milliseconds'
                         THEN v_lock_timeout_before ELSE '900ms' END;

  -- The agents hear that the route is broken: one open alert, from a source
  -- that maps to no owner page kind. The next drill that passes resolves it.
  -- Only the holder of the lock writes it, and only when none is open, so no
  -- alert ever waits for another one's copy of this row.
  IF v_locked AND NEW.source <> 'alert-route-drill' THEN
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM public.operational_alert_events e
                      WHERE e.source = 'alert-route-drill' AND e.event_key = 'owner-alert-route-broken' AND e.status = 'firing') THEN
        PERFORM set_config('lock_timeout', v_lock_timeout, true);
        PERFORM public.fn_record_operational_alert(
          'alert-route-drill', 'owner-alert-route-broken', 'OwnerAlertRouteBroken', 'firing', 'critical',
          jsonb_build_object(
            'summary', format('The owner alert route failed on alert %s (%s) with "%s". Until it is fixed the owner gets plain pages with no game, no reason and no per game limit.', NEW.id, NEW.alertname, left(v_error, 300)),
            'inbox_id', NEW.id, 'error', left(v_error, 1000), 'runbook', 'docs/runbooks/alert-route-drill.md')
            || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
        PERFORM set_config('lock_timeout', v_lock_timeout_before, true);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40001', '57014', '53300') THEN
        RAISE;
      END IF;
      RAISE WARNING 'the agents were not told that the owner alert route is broken: %', SQLERRM;
    END;
  END IF;

  -- A_BROKEN_ROUTE_SENDS_A_PLAIN_PAGE_20261231. What the route wrote is undone,
  -- so nothing has been sent. Unless it had decided to hold this alert, the
  -- owner gets its title and its own summary. An alert about no game of his
  -- stays out. Every read has a block of its own: an error that left this
  -- handler would take the alert row with it.
  IF v_kind IS NULL OR v_held THEN RETURN NULL; END IF;
  BEGIN
    IF v_kind IN ('dealing', 'stage_held', 'tournament_frozen') AND EXISTS (
         SELECT 1 FROM public.tournaments t WHERE t.id = CASE WHEN pg_input_is_valid(COALESCE(v_tournament_id, ''), 'uuid') THEN v_tournament_id::uuid END
            AND NOT smarter_private.ca_club_is_the_owners(t.club_id, t.union_id)
         UNION ALL
         SELECT 1 FROM public.tables tb WHERE v_tournament_id IS NULL AND tb.id = CASE WHEN pg_input_is_valid(COALESCE(v_table_id, ''), 'uuid') THEN v_table_id::uuid END
            AND NOT smarter_private.ca_club_is_the_owners(tb.club_id, NULL)) THEN
      RETURN NULL;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'plain owner page % could not read its club: %', NEW.id, SQLERRM;
  END;
  BEGIN
    v_subject := CASE WHEN v_kind = 'settlement_blocked' THEN smarter_private.ca_owner_settlement_blocked_subject()
                      WHEN v_kind IN ('dealing', 'stage_held', 'hand_delay')
                        THEN smarter_private.ca_owner_alert_subject(NEW.alertname, v_table_id::uuid, v_tournament_id::uuid) END;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001', '57014', '53300') THEN
      RAISE;
    END IF;
    v_subject := CASE WHEN v_kind = 'hand_delay' THEN '{"outside_owners_clubs": 1}'::jsonb END;
    RAISE WARNING 'plain owner page % could not read whose games it is about: %', NEW.id, SQLERRM;
  END;
  IF v_subject ? 'outside_owners_clubs' THEN
    -- A slow hand is about the whole floor: it is sent, with no table in it.
    IF v_kind <> 'hand_delay' THEN RETURN NULL; END IF;
    v_table_id := NULL;
    v_tournament_id := NULL;
  END IF;

  -- The bell and Messenger are both counted, each alone, because either may be
  -- what broke.
  -- One alert: at least 30 minutes apart and three in 24 hours. All of them:
  -- five in ten minutes.
  BEGIN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', n.data ->> 'inbox_id', 'at', n.created_at, 'same',
             n.data ->> 'alert' = NEW.alertname AND n.data ->> 'table_id' IS NOT DISTINCT FROM v_table_id
             AND n.data ->> 'tournament_id' IS NOT DISTINCT FROM v_tournament_id)), '[]'::jsonb) INTO v_plain
      FROM public.notifications n
     WHERE n.user_id IN (SELECT r.user_id FROM public.ca_incident_recipients r
                          WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL)
       AND n.created_at > clock_timestamp() - interval '24 hours'
       AND n.data ->> 'source' = 'owner-real-alert' AND n.data ->> 'plain' = 'true';
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'plain owner page % could not count the bell: %', NEW.id, SQLERRM;
  END;
  BEGIN
    SELECT v_plain || COALESCE(jsonb_agg(jsonb_build_object('id', m.media_metadata ->> 'inbox_id', 'at', m.created_at, 'same',
             m.media_metadata ->> 'alert' = NEW.alertname AND m.media_metadata ->> 'table_id' IS NOT DISTINCT FROM v_table_id
             AND m.media_metadata ->> 'tournament_id' IS NOT DISTINCT FROM v_tournament_id)), '[]'::jsonb) INTO v_plain
      FROM public.social_messages m
     WHERE m.conversation_id = smarter_private.reliability_owner_conversation()
       AND m.sender_id = (SELECT rs.system_sender_id FROM smarter_private.reliability_settings rs WHERE rs.id)
       AND m.created_at > clock_timestamp() - interval '24 hours'
       AND m.media_metadata ->> 'plain' = 'true';
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'plain owner page % could not count Messenger: %', NEW.id, SQLERRM;
  END;
  IF (SELECT count(DISTINCT x.id) FILTER (WHERE x.at > clock_timestamp() - interval '10 minutes') >= 5
             OR count(DISTINCT x.id) FILTER (WHERE x.same) >= 3
             OR COALESCE(bool_or(x.same AND x.at > clock_timestamp() - interval '30 minutes'), false)
        FROM jsonb_to_recordset(v_plain) AS x(id text, at timestamptz, same boolean)) THEN
    RETURN NULL;
  END IF;

  v_headline := COALESCE(v_title, 'Critical Alert');
  v_summary := btrim(COALESCE(
      NULLIF(NEW.payload #>> '{alert,annotations,summary}', ''), NULLIF(NEW.payload #>> '{original_event,summary}', ''),
      NULLIF(NEW.payload ->> 'summary', ''), NULLIF(btrim(NEW.payload #>> '{original_notification,message}'), ''), NEW.alertname));
  IF v_kind = 'hand_delay' AND v_subject ? 'outside_owners_clubs' THEN
    v_summary := regexp_replace(v_summary, ' +?Top (table|tournament): .*?(?= Slowest phase:|$)', '');
  END IF;
  v_summary := left(v_summary, 500)
    || concat_ws(' ', '', '[table ' || left(v_table_id, 8) || ']', '[tournament ' || left(v_tournament_id, 8) || ']');
  BEGIN
    FOR v_rec IN
      SELECT DISTINCT r.user_id FROM public.ca_incident_recipients r
       WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
    LOOP
      BEGIN
        PERFORM public.fn_raise_notification(v_rec, 'system', v_headline, v_summary, '/hub/club-arena',
          jsonb_build_object('source', 'owner-real-alert', 'alert_source', NEW.source, 'kind', v_kind, 'alert', NEW.alertname,
                             'inbox_id', NEW.id, 'plain', true, 'table_id', v_table_id, 'tournament_id', v_tournament_id,
                             'action_url', '/hub/club-arena'));
      EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE IN ('40001', '57014', '53300') THEN
          RAISE;
        END IF;
        RAISE WARNING 'plain owner page % did not reach the bell: %', NEW.id, SQLERRM;
      END;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'plain owner page % could not read who to tell: %', NEW.id, SQLERRM;
  END;
  BEGIN
    -- Every message to him updates his one conversation row, and a long
    -- transaction that sent one still holds it. The bell has this page too.
    PERFORM set_config('lock_timeout', v_lock_timeout, true);
    PERFORM public.fn_send_message_once(
      smarter_private.reliability_owner_conversation(),
      (SELECT rs.system_sender_id FROM smarter_private.reliability_settings rs WHERE rs.id),
      md5('owner-real-alert:' || NEW.id::text)::uuid,
      upper(v_headline) || E'\n' || v_summary || E'\nOpen: https://smarter.poker/hub/club-arena',
      'text',
      jsonb_build_object('kind', 'owner_critical_alert', 'alert_kind', v_kind, 'alert', NEW.alertname, 'inbox_id', NEW.id,
                         'plain', true, 'table_id', v_table_id, 'tournament_id', v_tournament_id, 'action_url', '/hub/club-arena'));
    PERFORM set_config('lock_timeout', v_lock_timeout_before, true);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'plain owner page % did not reach Messenger: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_is_platform_operational_alert(p_type text, p_title text, p_data jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 SELECT COALESCE(p_type='platform_admin_alert' OR p_data->>'audience'='platform_admin' OR p_type IN ('financial_incident','financial_incident_resolved','financial_attestation',
 'engine_break_failed','engine_break_recovered','guarantee_bank_short','guarantee_bank_recovered','estate_digest')
 OR ((p_type='system' OR p_type IS NULL) AND (p_title IN ('Push Health Alert','Notifications May Not Be Reaching This Device',
 'Push Notifications Are Off','Money Check Failed','Engine Restart Storm','Tables Have Stopped Dealing',
 'Production Alerts Has Stopped Reading','Tournament Schedule Active') OR p_title ~ '^Horse Fleet (Alert|Recovered): '
 OR (p_data->>'component'='club-arena-engine' AND jsonb_typeof(p_data->'alertname')='string'
 AND NULLIF(p_data->>'alertname','') IS NOT NULL))),false);
$function$
;
