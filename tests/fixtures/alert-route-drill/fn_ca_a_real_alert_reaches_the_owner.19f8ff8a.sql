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

  -- A_FROZEN_TOURNAMENT_REACHES_THE_OWNER_20261230 (owner order 2026-12-30:
  -- a tournament frozen even five minutes is not acceptable). One tournament
  -- frozen is one issue: its restart loop, its starved database lane and its
  -- unrecorded busts are the same event seen three ways, so the same
  -- tournament is sent again after 30 minutes at the earliest. Another
  -- tournament is another issue and is sent at once. The anti-flap rule above
  -- still holds.
  IF v_kind = 'tournament_frozen' THEN
    v_tournament_id := COALESCE(
      NULLIF(btrim(NEW.payload->'alert'->'labels'->>'tournament_id'), ''),
      NULLIF(btrim(NEW.payload->'original_event'->'context'->>'tournament_id'), ''));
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
$function$

