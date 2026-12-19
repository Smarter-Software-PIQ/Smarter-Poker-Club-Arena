-- @live-proof: to_regclass('public.cash_lightning_person_hand') IS NOT NULL AND to_regclass('public.cash_lightning_person_session') IS NOT NULL AND to_regclass('public.cash_lightning_game_minute') IS NOT NULL AND to_regclass('public.cash_lightning_experience_state') IS NOT NULL AND to_regprocedure('public.fn_cash_lightning_experience_rollup(integer)') IS NOT NULL AND to_regprocedure('public.fn_lightning_prime_time_evening_report(date)') IS NOT NULL AND to_regprocedure('public.fn_lightning_ops_notice(text,text,text,text)') IS NOT NULL AND position('docs/runbooks/lightning-prime-time.md#' IN pg_get_functiondef('public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)'::regprocedure)) > 0 AND md5(pg_get_functiondef('public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)'::regprocedure)) = '6f40b72a1f0ee0a87c2a2d1831e82335' AND position('person_experience' IN pg_get_functiondef('public.fn_cash_lightning_experience_rollup(integer)'::regprocedure)) > 0 AND regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_evening_report(date)'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND regexp_replace(pg_get_functiondef('public.fn_lightning_ops_notice(text,text,text,text)'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND NOT has_function_privilege('anon', 'public.fn_lightning_prime_time_evening_report(date)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_lightning_prime_time_evening_report(date)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_lightning_ops_notice(text,text,text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_lightning_ops_notice(text,text,text,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_cash_lightning_experience_rollup(integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_cash_lightning_experience_rollup(integer)', 'EXECUTE') AND EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = 'lightning-experience-rollup-5m' AND j.schedule = '3-58/5 * * * *' AND j.active)
-- 20261219003904_a_lightning_evening_is_measured_by_its_people.sql
--
-- OWNER RULINGS (Dan, Chicago):
--   2026-12-17 20:49 "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO BE RUNNING
--         WITH 15+ PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY"
--   2026-12-18 18:21 "YOU OWN THIS CODE BASE ... FULLY BUILD, FIX AND ENHANCE
--         ... FULLY WIRED IN AND TESTED ... figure out why it broke and how.
--         then harden"
--
-- WHAT WAS MISSING (production, read-only, 2026-12-18 18:30 Chicago):
--   * Every prime-time number was a seat count. fn_lightning_prime_time_check
--     counts chairs, and lightning_latency_window's legs (idle_to_match, ...)
--     are pooled over every player, Horses included. 1,552 Lightning hands
--     were dealt across both ruled games between 17:27 and 18:27; one person
--     played Lightning in the whole day (16 hands, 06:13-06:21 UTC). A
--     person who joined and sat 90 seconds without a hand, or left inside
--     five minutes, was invisible: no table held it and no alert could fire.
--   * Nothing summed an evening. The 23:15 nightly report had to rebuild it
--     from six tables by hand.
--   * The afternoon rehearsal and a Backup certification refusal had no way
--     to reach the alert inbox: the 7 PM engine cycle was lost on 2026-12-18
--     because a 16:58 refusal was found only after the fact.
--   * The Lightning alerts named no runbook.
--
-- WHAT THIS FILE ADDS (no hot table is altered, no money path, no lock on a
-- table anyone else writes):
--   1. cash_lightning_person_hand     one row per Lightning hand a PERSON
--                                     (profiles.is_horse IS DISTINCT FROM true,
--                                     the census's own test) was dealt in a
--                                     ruled game, with the wait before it.
--      cash_lightning_person_session  one row per person's Lightning pool
--                                     session: entered, first hand, left.
--      cash_lightning_game_minute     per ruled game per minute: hands, seats
--                                     dealt, person hands, wagered (pot), rake.
--      cash_lightning_experience_state how far each game has been read.
--      The first three keep 60 days and all four are written only by
--   2. fn_cash_lightning_experience_rollup(p_minutes)  every 5 minutes (cron
--      lightning-experience-rollup-5m, 3-58/5, two minutes after the
--      prime-time check), the last 15 minutes re-read, idempotent. Outside
--      the fn_lightning_ family on purpose: it reads the Horse flag, and
--      fn_lightning_rollout_readiness (law_10_5) refuses any fn_lightning_
--      function that does unless recognised by md5 (the reason
--      fn_cash_prime_time_census is named as it is, 20261218142726). Inside
--      a ruled game's window it raises ONE warning per game (check
--      person_experience) when a person waited over 60 s for a first hand,
--      when persons' p95 wait between hands is over 10 s (10+ hands), or when
--      two or more persons left within 5 minutes of joining in the last
--      hour (a game standing down, exit_reason lightning_off, is not a
--      person leaving); a healthy read, or the window's end, closes it.
--      Horse traffic never raises it.
--   3. fn_lightning_prime_time_evening_report(date)  the nightly report's
--      single entry point, service-role only. Reads only the three tables
--      above, cash_lightning_prime_time(_checks) and financial_alerts; it
--      reads no Horse flag.
--   4. fn_lightning_ops_notice(kind, ref, state, detail)  the door GitHub
--      Actions uses (service role) to put an afternoon-rehearsal failure or a
--      Backup certification refusal into the lightning alerts, and to close
--      it on the next pass. Two kinds, validated refs, 500-character detail.
--   5. fn_lightning_alert_raise attaches context.runbook
--      (docs/runbooks/lightning-prime-time.md#<check>) for the checks the
--      runbook covers. Patched in place from production's md5-pinned body.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)'::regprocedure))
       IS DISTINCT FROM 'd9de3a68c04f27156747d5750bedc23c' THEN
    RAISE EXCEPTION 'lightning_people_predecessor_changed:fn_lightning_alert_raise';
  END IF;
  IF to_regclass('public.cash_lightning_prime_time') IS NULL
     OR to_regclass('public.cash_lightning_prime_time_checks') IS NULL
     OR to_regprocedure('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)') IS NULL THEN
    RAISE EXCEPTION 'lightning_people_needs_prime_time_20261218142726';
  END IF;
END $preimage$;

-- ── 1. The three tables ───────────────────────────────────────────────────
CREATE TABLE public.cash_lightning_person_hand (
  hand_id    uuid NOT NULL,
  player_id  uuid NOT NULL,
  game_id    uuid NOT NULL,
  formed_at  timestamptz NOT NULL,
  waited_ms  integer,
  PRIMARY KEY (hand_id, player_id)
);
CREATE INDEX cash_lightning_person_hand_game_at
  ON public.cash_lightning_person_hand (game_id, formed_at);
CREATE INDEX cash_lightning_person_hand_player_at
  ON public.cash_lightning_person_hand (player_id, game_id, formed_at);
CREATE INDEX cash_lightning_person_hand_at
  ON public.cash_lightning_person_hand (formed_at);

CREATE TABLE public.cash_lightning_person_session (
  session_id    uuid PRIMARY KEY,
  game_id       uuid NOT NULL,
  player_id     uuid NOT NULL,
  entered_at    timestamptz NOT NULL,
  first_hand_at timestamptz,
  exited_at     timestamptz,
  exit_reason   text,
  hands         integer NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX cash_lightning_person_session_game_entered
  ON public.cash_lightning_person_session (game_id, entered_at);
CREATE INDEX cash_lightning_person_session_entered
  ON public.cash_lightning_person_session (entered_at);

CREATE TABLE public.cash_lightning_game_minute (
  game_id      uuid NOT NULL,
  minute       timestamptz NOT NULL,
  hands        integer NOT NULL,
  seats_dealt  integer NOT NULL,
  person_hands integer NOT NULL DEFAULT 0,
  wagered      numeric NOT NULL DEFAULT 0,
  rake         numeric NOT NULL DEFAULT 0,
  updated_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (game_id, minute)
);
CREATE INDEX cash_lightning_game_minute_at
  ON public.cash_lightning_game_minute (minute);

-- How far each game has been read, so a missed run (an outage, a long
-- statement) is caught up on the next one instead of leaving a gap.
CREATE TABLE public.cash_lightning_experience_state (
  game_id  uuid PRIMARY KEY,
  read_to  timestamptz NOT NULL,
  ran_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.cash_lightning_experience_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_lightning_person_hand ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_lightning_person_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_lightning_game_minute ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cash_lightning_person_hand, public.cash_lightning_person_session,
              public.cash_lightning_game_minute, public.cash_lightning_experience_state
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.cash_lightning_person_hand, public.cash_lightning_person_session,
                public.cash_lightning_game_minute, public.cash_lightning_experience_state TO service_role;

-- ── 2. The rollup and the person alert ────────────────────────────────────
CREATE FUNCTION public.fn_cash_lightning_experience_rollup(p_minutes integer DEFAULT 15)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- A LIGHTNING EVENING IS MEASURED BY ITS PEOPLE (20261219003904). Re-reads the
-- last p_minutes (1..360, and back to the previous run's end, at most six
-- hours) of each ruled game's Lightning hands and pool
-- sessions into cash_lightning_game_minute / _person_hand / _person_session,
-- idempotently, then judges what PEOPLE met inside the window. Every read is
-- bounded by an index: lightning_hand (formed_at, cluster_id), the hand's
-- own players by (hand_id, player_id), hand_history by id, pool sessions by
-- (cluster_id, entered_at) and the open-session index. A person is
-- profiles.is_horse IS DISTINCT FROM true, as fn_cash_prime_time_census
-- counts one.
DECLARE
  r record; v_state jsonb; v_from timestamptz; v_to timestamptz;
  v_minutes integer := least(greatest(coalesce(p_minutes, 15), 1), 360);
  v_out jsonb := '[]'::jsonb; v_key text; v_faults text[]; v_ctx jsonb;
  v_slow_first integer; v_slowest_first_s numeric; v_wait_n integer; v_wait_p95 numeric;
  v_early integer; v_rows integer;
BEGIN
  v_to := date_trunc('minute', clock_timestamp()) + interval '1 minute';

  FOR r IN SELECT p.* FROM public.cash_lightning_prime_time p WHERE p.enabled ORDER BY p.game_id LOOP
    -- The last p_minutes, reaching back to where the previous run stopped
    -- (never more than six hours), so a missed run leaves no gap.
    SELECT least(v_to - make_interval(mins => v_minutes + 1),
                 greatest(st.read_to - interval '2 minutes', v_to - interval '6 hours'))
      INTO v_from FROM public.cash_lightning_experience_state st WHERE st.game_id = r.game_id;
    v_from := coalesce(v_from, v_to - make_interval(mins => v_minutes + 1));
    -- (a) Every Lightning hand, per minute: hands, seats, pot, rake.
    INSERT INTO public.cash_lightning_game_minute AS m
           (game_id, minute, hands, seats_dealt, wagered, rake, updated_at)
    SELECT r.game_id, date_trunc('minute', h.formed_at), count(*)::integer,
           coalesce(sum(h.player_count), 0)::integer,
           coalesce(sum(hh.pot_size), 0), coalesce(sum(hh.rake_amount), 0), clock_timestamp()
      FROM public.lightning_hand h
      LEFT JOIN public.hand_history hh ON hh.id = h.hand_history_id
     WHERE h.formed_at >= v_from AND h.formed_at < v_to AND h.cluster_id = r.game_id
       AND h.voided_at IS NULL
     GROUP BY 2
    ON CONFLICT (game_id, minute) DO UPDATE
       SET hands = EXCLUDED.hands, seats_dealt = EXCLUDED.seats_dealt,
           wagered = EXCLUDED.wagered, rake = EXCLUDED.rake, updated_at = EXCLUDED.updated_at;

    -- (b) The hands a person was dealt, with the wait before each.
    INSERT INTO public.cash_lightning_person_hand (hand_id, player_id, game_id, formed_at, waited_ms)
    SELECT hp.hand_id, hp.player_id, r.game_id, h.formed_at, hp.waited_ms
      FROM public.lightning_hand h
      JOIN public.lightning_hand_player hp ON hp.hand_id = h.hand_id
      LEFT JOIN public.profiles pr ON pr.id = hp.player_id
     WHERE h.formed_at >= v_from AND h.formed_at < v_to AND h.cluster_id = r.game_id
       AND h.voided_at IS NULL AND pr.is_horse IS DISTINCT FROM true
    ON CONFLICT (hand_id, player_id) DO NOTHING;

    UPDATE public.cash_lightning_game_minute m
       SET person_hands = x.n
      FROM (SELECT date_trunc('minute', ph.formed_at) AS minute, count(*)::integer AS n
              FROM public.cash_lightning_person_hand ph
             WHERE ph.game_id = r.game_id AND ph.formed_at >= v_from AND ph.formed_at < v_to
             GROUP BY 1) x
     WHERE m.game_id = r.game_id AND m.minute = x.minute AND m.person_hands IS DISTINCT FROM x.n;

    -- (c) The persons' pool sessions: the open ones, and any that began or
    --     ended inside the re-read (bounded to a day by entered_at).
    INSERT INTO public.cash_lightning_person_session AS ps
           (session_id, game_id, player_id, entered_at, exited_at, exit_reason, hands, updated_at)
    SELECT s.id, s.cluster_id, s.player_id, s.entered_at, s.exited_at, s.exit_reason,
           coalesce(s.hands, 0), clock_timestamp()
      FROM (SELECT * FROM public.lightning_pool_session o
             WHERE o.cluster_id = r.game_id AND o.exited_at IS NULL
            UNION
            -- still open here, whatever production says now
            SELECT k.* FROM public.lightning_pool_session k
             WHERE k.id IN (SELECT mine.session_id FROM public.cash_lightning_person_session mine
                             WHERE mine.game_id = r.game_id AND mine.exited_at IS NULL)
            UNION
            SELECT * FROM public.lightning_pool_session d
             WHERE d.cluster_id = r.game_id
               AND d.entered_at >= clock_timestamp() - interval '24 hours'
               AND (d.entered_at >= v_from OR d.exited_at >= v_from)) s
      LEFT JOIN public.profiles pr ON pr.id = s.player_id
     WHERE pr.is_horse IS DISTINCT FROM true
    ON CONFLICT (session_id) DO UPDATE
       SET exited_at = EXCLUDED.exited_at, exit_reason = EXCLUDED.exit_reason,
           hands = EXCLUDED.hands, updated_at = EXCLUDED.updated_at
     WHERE (ps.exited_at, ps.exit_reason, ps.hands)
           IS DISTINCT FROM (EXCLUDED.exited_at, EXCLUDED.exit_reason, EXCLUDED.hands);

    UPDATE public.cash_lightning_person_session ps
       SET first_hand_at = f.first_at, updated_at = clock_timestamp()
      FROM (SELECT ps2.session_id,
                   (SELECT min(ph.formed_at) FROM public.cash_lightning_person_hand ph
                     WHERE ph.player_id = ps2.player_id AND ph.game_id = ps2.game_id
                       AND ph.formed_at >= ps2.entered_at
                       AND ph.formed_at < coalesce(ps2.exited_at, 'infinity'::timestamptz)) AS first_at
              FROM public.cash_lightning_person_session ps2
             WHERE ps2.game_id = r.game_id AND ps2.first_hand_at IS NULL
               AND ps2.entered_at >= clock_timestamp() - interval '24 hours') f
     WHERE ps.session_id = f.session_id AND f.first_at IS NOT NULL;

    INSERT INTO public.cash_lightning_experience_state AS st (game_id, read_to, ran_at)
    VALUES (r.game_id, v_to, clock_timestamp())
    ON CONFLICT (game_id) DO UPDATE SET read_to = EXCLUDED.read_to, ran_at = EXCLUDED.ran_at;

    -- (d) What people met, inside the window only.
    v_state := public.fn_lightning_prime_time_state(r.game_id);
    v_key := 'lightning_person_experience:' || r.game_id;
    IF coalesce((v_state ->> 'in_window')::boolean, false) THEN
      SELECT count(*) FILTER (WHERE coalesce(ps.first_hand_at, least(coalesce(ps.exited_at, clock_timestamp()), clock_timestamp()))
                                    - ps.entered_at > interval '60 seconds')::integer,
             max(extract(epoch FROM (coalesce(ps.first_hand_at, least(coalesce(ps.exited_at, clock_timestamp()), clock_timestamp()))
                                     - ps.entered_at)))::numeric(10,1),
             count(*) FILTER (WHERE ps.exited_at IS NOT NULL
                                AND ps.exited_at - ps.entered_at < interval '5 minutes'
                                AND ps.exit_reason IS DISTINCT FROM 'lightning_off')::integer
        INTO v_slow_first, v_slowest_first_s, v_early
        FROM public.cash_lightning_person_session ps
       WHERE ps.game_id = r.game_id AND ps.entered_at >= clock_timestamp() - interval '60 minutes';
      SELECT count(*)::integer,
             (percentile_cont(0.95) WITHIN GROUP (ORDER BY ph.waited_ms))::numeric(12,0)
        INTO v_wait_n, v_wait_p95
        FROM public.cash_lightning_person_hand ph
       WHERE ph.game_id = r.game_id AND ph.formed_at >= clock_timestamp() - interval '30 minutes'
         AND ph.waited_ms IS NOT NULL;
      v_faults := ARRAY[]::text[];
      IF coalesce(v_slow_first, 0) > 0 THEN
        v_faults := v_faults || format('%s person(s) waited over 60 s for a first hand (slowest %s s)',
                                       v_slow_first, v_slowest_first_s);
      END IF;
      IF coalesce(v_wait_n, 0) >= 10 AND v_wait_p95 > 10000 THEN
        v_faults := v_faults || format('persons'' p95 wait between hands is %s ms over %s hands (ceiling 10000)',
                                       v_wait_p95, v_wait_n);
      END IF;
      IF coalesce(v_early, 0) >= 2 THEN
        v_faults := v_faults || format('%s persons left within 5 minutes of joining in the last hour', v_early);
      END IF;
      v_ctx := jsonb_build_object('slow_first_hand', v_slow_first, 'slowest_first_hand_s', v_slowest_first_s,
                                  'person_wait_n', v_wait_n, 'person_wait_p95_ms', v_wait_p95,
                                  'early_leaves_1h', v_early);
      IF cardinality(v_faults) > 0 THEN
        PERFORM public.fn_lightning_alert_raise('person_experience', r.game_id, v_key, 'warning',
          format('%s: people are not getting Lightning: %s', r.label, array_to_string(v_faults, '; ')),
          v_ctx || jsonb_build_object('faults', to_jsonb(v_faults)));
      ELSE
        PERFORM public.fn_cash_lightning_person_alert_close(v_key);
      END IF;
    ELSE
      PERFORM public.fn_cash_lightning_person_alert_close(v_key);
      v_ctx := NULL;
    END IF;
    v_out := v_out || jsonb_build_object('game_id', r.game_id, 'in_window',
                                         coalesce((v_state ->> 'in_window')::boolean, false), 'people', v_ctx);
  END LOOP;

  -- (e) Sixty days, then gone.
  DELETE FROM public.cash_lightning_game_minute WHERE minute < clock_timestamp() - interval '60 days';
  DELETE FROM public.cash_lightning_person_hand WHERE formed_at < clock_timestamp() - interval '60 days';
  DELETE FROM public.cash_lightning_person_session WHERE entered_at < clock_timestamp() - interval '60 days';
  RETURN v_out;
END
$function$;

-- Closes only the person-experience key; any other key closes nothing.
CREATE FUNCTION public.fn_cash_lightning_person_alert_close(p_key text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- A LIGHTNING EVENING IS MEASURED BY ITS PEOPLE (20261219003904): the rollup's
-- own warning closes when people are served again or the window ends.
DECLARE n integer;
BEGIN
  IF p_key IS NULL OR p_key !~ '^lightning_person_experience:[0-9a-f-]{36}$' THEN
    RETURN 0;
  END IF;
  UPDATE public.financial_alerts fa
     SET resolved = true, resolved_at = clock_timestamp(),
         resolution = 'fn_cash_lightning_experience_rollup read people served again (or the window ended).'
   WHERE fa.source = 'lightning_alerts' AND fa.resolved IS NOT TRUE
     AND fa.context ->> 'dedupe_key' = p_key;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_lightning_experience_rollup(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_experience_rollup(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_cash_lightning_person_alert_close(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_person_alert_close(text) TO service_role;

-- ── 3. The nightly report ─────────────────────────────────────────────────
CREATE FUNCTION public.fn_lightning_prime_time_evening_report(p_date date DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- A LIGHTNING EVENING IS MEASURED BY ITS PEOPLE (20261219003904). One call per
-- evening (the 23:15 Chicago nightly report): per ruled game, the window's
-- floor minutes from cash_lightning_prime_time_checks, its hands, wagered
-- and hands per hour from cash_lightning_game_minute, what people met from
-- cash_lightning_person_session / _person_hand, and the lightning alerts
-- raised and closed. p_date is the game's local date (default: today there).
-- Reads no Horse flag: persons were decided when the rollup wrote them.
DECLARE
  r record; v_date date; v_from timestamptz; v_to timestamptz; v_upto timestamptz;
  v_hours numeric; v_games jsonb := '[]'::jsonb; v_checks jsonb; v_hands jsonb; v_people jsonb;
  v_alerts jsonb; v_hourly jsonb; v_ops jsonb; v_met boolean := true; v_game_met boolean;
BEGIN
  FOR r IN SELECT p.* FROM public.cash_lightning_prime_time p WHERE p.enabled ORDER BY p.label LOOP
    v_date := coalesce(p_date, (clock_timestamp() AT TIME ZONE r.tz)::date);
    v_from := (v_date + r.starts_local) AT TIME ZONE r.tz;
    v_to := (v_date + r.ends_local) AT TIME ZONE r.tz;
    v_upto := least(v_to, clock_timestamp());
    v_hours := greatest(extract(epoch FROM (v_upto - v_from)) / 3600.0, 0);

    SELECT jsonb_build_object(
             'checks', count(*),
             'minutes_covered', count(*) * 5,
             'minutes_at_floor', count(*) FILTER (WHERE c.players >= r.min_players AND c.live_tables >= 2) * 5,
             'minutes_below_floor', count(*) FILTER (WHERE NOT (c.players >= r.min_players AND c.live_tables >= 2)) * 5,
             'players_min', min(c.players), 'players_avg', round(avg(c.players), 1), 'players_max', max(c.players),
             'tables_min', min(c.live_tables), 'tables_avg', round(avg(c.live_tables), 1), 'tables_max', max(c.live_tables),
             'people_max', max(c.people),
             'first_below_floor', min(c.checked_at AT TIME ZONE r.tz)
                                    FILTER (WHERE NOT (c.players >= r.min_players AND c.live_tables >= 2))),
           count(*) > 0 AND bool_and(c.players >= r.min_players AND c.live_tables >= 2)
      INTO v_checks, v_game_met
      FROM public.cash_lightning_prime_time_checks c
     WHERE c.game_id = r.game_id AND c.in_window
       AND c.checked_at >= v_from AND c.checked_at < v_to;

    SELECT jsonb_build_object(
             'hands', coalesce(sum(m.hands), 0),
             'hands_per_hour', CASE WHEN v_hours > 0 THEN round(coalesce(sum(m.hands), 0) / v_hours, 1) END,
             'seats_dealt', coalesce(sum(m.seats_dealt), 0),
             'person_hands', coalesce(sum(m.person_hands), 0),
             'wagered', coalesce(sum(m.wagered), 0),
             'rake', coalesce(sum(m.rake), 0),
             'minutes_with_hands', count(*) FILTER (WHERE m.hands > 0),
             'measured_from', min(m.minute AT TIME ZONE r.tz))
      INTO v_hands
      FROM public.cash_lightning_game_minute m
     WHERE m.game_id = r.game_id AND m.minute >= v_from AND m.minute < v_to;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'hour', to_char(x.h AT TIME ZONE r.tz, 'HH24:MI'), 'hands', x.hands,
             'wagered', x.wagered, 'person_hands', x.person_hands,
             'players_avg', x.players_avg, 'tables_avg', x.tables_avg) ORDER BY x.h), '[]'::jsonb)
      INTO v_hourly
      FROM (SELECT gs.h,
                   (SELECT coalesce(sum(m.hands), 0) FROM public.cash_lightning_game_minute m
                     WHERE m.game_id = r.game_id AND m.minute >= gs.h AND m.minute < gs.h + interval '1 hour') AS hands,
                   (SELECT coalesce(sum(m.wagered), 0) FROM public.cash_lightning_game_minute m
                     WHERE m.game_id = r.game_id AND m.minute >= gs.h AND m.minute < gs.h + interval '1 hour') AS wagered,
                   (SELECT coalesce(sum(m.person_hands), 0) FROM public.cash_lightning_game_minute m
                     WHERE m.game_id = r.game_id AND m.minute >= gs.h AND m.minute < gs.h + interval '1 hour') AS person_hands,
                   (SELECT round(avg(c.players), 1) FROM public.cash_lightning_prime_time_checks c
                     WHERE c.game_id = r.game_id AND c.in_window AND c.checked_at >= gs.h AND c.checked_at < gs.h + interval '1 hour') AS players_avg,
                   (SELECT round(avg(c.live_tables), 1) FROM public.cash_lightning_prime_time_checks c
                     WHERE c.game_id = r.game_id AND c.in_window AND c.checked_at >= gs.h AND c.checked_at < gs.h + interval '1 hour') AS tables_avg
              FROM generate_series(v_from, v_to - interval '1 hour', interval '1 hour') gs(h)) x;

    SELECT jsonb_build_object(
             'persons', count(DISTINCT ps.player_id),
             'sessions', count(*),
             'dealt_in', count(*) FILTER (WHERE ps.first_hand_at IS NOT NULL),
             'never_dealt', count(*) FILTER (WHERE ps.first_hand_at IS NULL AND ps.exited_at IS NOT NULL),
             'join_to_first_hand_s_p50', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (ps.first_hand_at - ps.entered_at))))::numeric, 1),
             'join_to_first_hand_s_p95', round((percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM (ps.first_hand_at - ps.entered_at))))::numeric, 1),
             'join_to_first_hand_s_max', round(max(extract(epoch FROM (ps.first_hand_at - ps.entered_at)))::numeric, 1),
             'early_leaves', count(*) FILTER (WHERE ps.exited_at IS NOT NULL AND ps.exited_at - ps.entered_at < interval '5 minutes'
                                                AND ps.exit_reason IS DISTINCT FROM 'lightning_off'),
             'session_hands', coalesce(sum(ps.hands), 0))
      INTO v_people
      FROM public.cash_lightning_person_session ps
     WHERE ps.game_id = r.game_id AND ps.entered_at < v_to
       AND ps.entered_at >= v_from - interval '24 hours'
       AND coalesce(ps.exited_at, 'infinity'::timestamptz) > v_from;

    v_people := v_people || (
      SELECT jsonb_build_object(
               'wait_ms_p50', (percentile_cont(0.5) WITHIN GROUP (ORDER BY ph.waited_ms))::numeric(12,0),
               'wait_ms_p95', (percentile_cont(0.95) WITHIN GROUP (ORDER BY ph.waited_ms))::numeric(12,0),
               'wait_ms_max', max(ph.waited_ms),
               'waits_measured', count(ph.waited_ms))
        FROM public.cash_lightning_person_hand ph
       WHERE ph.game_id = r.game_id AND ph.formed_at >= v_from AND ph.formed_at < v_to);

    WITH a AS (
      SELECT fa.severity, fa.message, fa.created_at, fa.resolved, fa.resolved_at, fa.context ->> 'check' AS chk
        FROM public.financial_alerts fa
       WHERE fa.source = 'lightning_alerts'
         AND fa.created_at >= v_from - make_interval(mins => r.ramp_minutes) AND fa.created_at < v_to
         AND fa.context ->> 'cluster_id' = r.game_id::text)
    SELECT jsonb_build_object(
             'raised', (SELECT count(*) FROM a),
             'closed', (SELECT count(*) FROM a WHERE a.resolved),
             'open', (SELECT count(*) FROM a WHERE a.resolved IS NOT TRUE),
             'by_check', (SELECT coalesce(jsonb_object_agg(z.chk, z.n), '{}'::jsonb)
                            FROM (SELECT a.chk, count(*) AS n FROM a WHERE a.chk IS NOT NULL GROUP BY a.chk) z),
             'list', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'check', a.chk, 'severity', a.severity,
                        'raised', to_char(a.created_at AT TIME ZONE r.tz, 'HH24:MI'),
                        'closed', to_char(a.resolved_at AT TIME ZONE r.tz, 'HH24:MI'),
                        'message', left(a.message, 300)) ORDER BY a.created_at), '[]'::jsonb) FROM a))
      INTO v_alerts;

    v_game_met := coalesce(v_game_met, false);
    v_met := v_met AND v_game_met;
    v_games := v_games || jsonb_build_object(
      'game_id', r.game_id, 'label', r.label, 'date', v_date,
      'window', format('%s-%s %s', to_char(r.starts_local, 'HH24:MI'), to_char(r.ends_local, 'HH24:MI'), r.tz),
      'window_complete', clock_timestamp() >= v_to,
      'min_players', r.min_players, 'target_players', r.target_players,
      'floor_met_every_check', v_game_met,
      'floor', v_checks, 'play', v_hands, 'hourly', v_hourly, 'people', v_people, 'alerts', v_alerts);
  END LOOP;

  -- The day's operations notices (afternoon rehearsal, Backup certification).
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'check', fa.context ->> 'check', 'severity', fa.severity,
           'raised', to_char(fa.created_at AT TIME ZONE 'America/Chicago', 'HH24:MI'),
           'closed', to_char(fa.resolved_at AT TIME ZONE 'America/Chicago', 'HH24:MI'),
           'message', left(fa.message, 300)) ORDER BY fa.created_at), '[]'::jsonb)
    INTO v_ops
    FROM public.financial_alerts fa
   WHERE fa.source = 'lightning_alerts'
     AND fa.context ->> 'check' IN ('evening_rehearsal', 'backup_certification')
     AND fa.created_at >= (coalesce(p_date, (clock_timestamp() AT TIME ZONE 'America/Chicago')::date)
                           + time '00:00') AT TIME ZONE 'America/Chicago'
     AND fa.created_at < (coalesce(p_date, (clock_timestamp() AT TIME ZONE 'America/Chicago')::date)
                          + 1 + time '00:00') AT TIME ZONE 'America/Chicago';

  RETURN jsonb_build_object(
    'generated_at', to_char(clock_timestamp() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD HH24:MI') || ' Chicago',
    'date', coalesce(p_date, (clock_timestamp() AT TIME ZONE 'America/Chicago')::date),
    'all_games_met_floor', v_met AND jsonb_array_length(v_games) > 0,
    'games', v_games, 'ops_notices', v_ops,
    'runbook', 'docs/runbooks/lightning-prime-time.md');
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_evening_report(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_evening_report(date) TO service_role;

-- ── 4. The door for CI's operations notices ───────────────────────────────
CREATE FUNCTION public.fn_lightning_ops_notice(p_kind text, p_ref text, p_state text, p_detail text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- A LIGHTNING EVENING IS MEASURED BY ITS PEOPLE (20261219003904). GitHub
-- Actions (service role) reports here:
--   evening_rehearsal     ref = the Chicago date (YYYY-MM-DD); the 15:00
--                         rehearsal of tonight's build. failed raises one
--                         critical alert; passed closes it.
--   backup_certification  ref = the 40-hex candidate commit; a refusal
--                         (backup-engine/certified failure or error) raises
--                         one critical alert per candidate; passed (a later
--                         candidate certified) closes every open refusal.
-- Nothing else is accepted; detail is one line of at most 500 characters.
DECLARE
  v_detail text := left(btrim(regexp_replace(coalesce(p_detail, ''), '[[:cntrl:]]+', ' ', 'g')), 500);
  v_key text; v_n integer := 0; v_res text;
BEGIN
  IF p_kind = 'evening_rehearsal' THEN
    IF p_ref IS NULL OR p_ref !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'evening_rehearsal ref must be YYYY-MM-DD';
    END IF;
    v_key := 'lightning_ops:evening_rehearsal';
  ELSIF p_kind = 'backup_certification' THEN
    IF p_ref IS NULL OR p_ref !~ '^[0-9a-f]{40}$' THEN
      RAISE EXCEPTION 'backup_certification ref must be a 40-hex commit';
    END IF;
    v_key := 'lightning_ops:backup_certification:' || p_ref;
  ELSE
    RAISE EXCEPTION 'unknown notice kind';
  END IF;
  IF p_state NOT IN ('failed', 'passed') THEN
    RAISE EXCEPTION 'state must be failed or passed';
  END IF;

  IF p_state = 'failed' THEN
    v_res := public.fn_lightning_alert_raise(p_kind, NULL, v_key, 'critical',
      CASE p_kind
        WHEN 'evening_rehearsal' THEN
          format('The %s afternoon Lightning prime-time rehearsal FAILED on tonight''s build; fix it before the 17:00 window. %s',
                 p_ref, v_detail)
        ELSE
          format('Backup certification REFUSED candidate %s: %s. That candidate cannot serve the next engine cycle.',
                 left(p_ref, 12), coalesce(nullif(v_detail, ''), 'no reason given'))
      END,
      jsonb_build_object('ref', p_ref, 'detail', v_detail));
    RETURN jsonb_build_object('kind', p_kind, 'ref', p_ref, 'state', p_state, 'alert', v_res);
  END IF;

  UPDATE public.financial_alerts fa
     SET resolved = true, resolved_at = clock_timestamp(),
         resolution = format('fn_lightning_ops_notice: %s passed (%s).', p_kind, p_ref)
   WHERE fa.source = 'lightning_alerts' AND fa.resolved IS NOT TRUE
     AND CASE p_kind
           WHEN 'evening_rehearsal' THEN fa.context ->> 'dedupe_key' = v_key
           ELSE fa.context ->> 'dedupe_key' LIKE 'lightning_ops:backup_certification:%'
         END;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('kind', p_kind, 'ref', p_ref, 'state', p_state, 'closed', v_n);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_ops_notice(text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_ops_notice(text, text, text, text) TO service_role;

-- ── 5. Every Lightning alert the runbook covers names its section ─────────
-- Patched in place, never retyped (production's body is md5-pinned above).
DO $raise$
DECLARE
  s text := pg_get_functiondef('public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)'::regprocedure);
  a constant text := $a$    coalesce(p_context, '{}'::jsonb) || jsonb_build_object($a$;
  b constant text := $b$    -- A LIGHTNING EVENING IS MEASURED BY ITS PEOPLE (20261219003904): the alert
    -- names its runbook section; a caller's own context.runbook wins.
    CASE WHEN p_check IN ('prime_time_config', 'prime_time_ramp', 'prime_time_floor',
                          'bomb_pot', 'latency_regression', 'stranded_anchor_seat',
                          'person_experience', 'evening_rehearsal', 'backup_certification')
         THEN jsonb_build_object('runbook', 'docs/runbooks/lightning-prime-time.md#' || p_check)
         ELSE '{}'::jsonb END
    || coalesce(p_context, '{}'::jsonb) || jsonb_build_object($b$;
BEGIN
  IF (length(s) - length(replace(s, a, ''))) / length(a) <> 1 THEN
    RAISE EXCEPTION 'fn_lightning_alert_raise: the patch anchor was not found exactly once';
  END IF;
  EXECUTE replace(s, a, b);
END $raise$;

-- ── 6. Tonight's first hour, then every five minutes ──────────────────────
SELECT public.fn_cash_lightning_experience_rollup(60);

-- periodic-work: the owner ruled a daily 17:00-23:00 Chicago Lightning floor (Dan 2026-12-17); this job records what PEOPLE met there (first hand, waits, early leaves) and the evening's hands and wagered for the nightly report, and warns when people are not served. It repairs nothing, moves no money and writes only its own three tables and its own alert key.
SELECT cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = 'lightning-experience-rollup-5m';
SELECT cron.schedule('lightning-experience-rollup-5m', '3-58/5 * * * *',
                     $cron$DO $job$ BEGIN IF pg_try_advisory_lock(hashtext('lightning-experience-rollup-5m:cron')) THEN BEGIN SET statement_timeout = '50s'; PERFORM public.fn_cash_lightning_experience_rollup(15); EXCEPTION WHEN OTHERS THEN PERFORM pg_advisory_unlock(hashtext('lightning-experience-rollup-5m:cron')); RAISE; END; PERFORM pg_advisory_unlock(hashtext('lightning-experience-rollup-5m:cron')); END IF; END $job$;$cron$);

-- ── Probes ─────────────────────────────────────────────────────────────────
-- @probe-for: public.fn_cash_lightning_experience_rollup
-- @probe-for: public.fn_cash_lightning_person_alert_close
DO $probe$
DECLARE v jsonb;
BEGIN
  v := public.fn_cash_lightning_experience_rollup(5);
  IF jsonb_typeof(v) <> 'array'
     OR jsonb_array_length(v) <> (SELECT count(*) FROM public.cash_lightning_prime_time p WHERE p.enabled) THEN
    RAISE EXCEPTION 'probe_rollup_answers_every_ruled_game:%', v;
  END IF;
  IF public.fn_cash_lightning_person_alert_close(NULL) <> 0
     OR public.fn_cash_lightning_person_alert_close('lightning_prime_time_floor:' || gen_random_uuid()) <> 0
     OR public.fn_cash_lightning_person_alert_close('anything else') <> 0 THEN
    RAISE EXCEPTION 'probe_person_close_touched_a_key_it_does_not_own';
  END IF;
  -- Persons only: no row of a Horse was written.
  IF EXISTS (SELECT 1 FROM public.cash_lightning_person_hand ph JOIN public.profiles pr ON pr.id = ph.player_id
              WHERE pr.is_horse) THEN
    RAISE EXCEPTION 'probe_a_horse_was_counted_as_a_person';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_prime_time_evening_report
DO $probe$
DECLARE v jsonb;
BEGIN
  v := public.fn_lightning_prime_time_evening_report(NULL);
  IF jsonb_array_length(v -> 'games') <> (SELECT count(*) FROM public.cash_lightning_prime_time p WHERE p.enabled)
     OR NOT (v ? 'all_games_met_floor') OR NOT (v ? 'ops_notices') THEN
    RAISE EXCEPTION 'probe_report_shape:%', v;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v -> 'games') g(x)
              WHERE NOT (g.x ? 'floor' AND g.x ? 'play' AND g.x ? 'people' AND g.x ? 'alerts' AND g.x ? 'hourly')
                 OR jsonb_array_length(g.x -> 'hourly') < 1) THEN
    RAISE EXCEPTION 'probe_report_game_shape:%', v;
  END IF;
  v := public.fn_lightning_prime_time_evening_report(date '2000-01-01');
  IF (v ->> 'all_games_met_floor')::boolean THEN
    RAISE EXCEPTION 'probe_an_evening_with_no_checks_met_its_floor';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_ops_notice
-- @probe-for: public.fn_lightning_alert_raise
DO $probe$
DECLARE v jsonb; v_raise text; v_sha text := repeat('ab', 20); a record;
BEGIN
  BEGIN
    PERFORM public.fn_lightning_ops_notice('drop_everything', 'x', 'failed', NULL);
    RAISE EXCEPTION 'probe_unknown_kind_accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'probe_unknown_kind_accepted' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.fn_lightning_ops_notice('backup_certification', 'not-a-sha', 'failed', NULL);
    RAISE EXCEPTION 'probe_bad_ref_accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'probe_bad_ref_accepted' THEN RAISE; END IF;
  END;
  v := public.fn_lightning_ops_notice('backup_certification', v_sha, 'failed',
                                      E'check_lightning_eviction_invariants refused\nsecond line');
  SELECT fa.* INTO a FROM public.financial_alerts fa
   WHERE fa.source = 'lightning_alerts' AND fa.resolved IS NOT TRUE
     AND fa.context ->> 'dedupe_key' = 'lightning_ops:backup_certification:' || v_sha;
  IF NOT FOUND OR a.severity <> 'critical'
     OR a.context ->> 'runbook' <> 'docs/runbooks/lightning-prime-time.md#backup_certification'
     OR position(E'\n' IN a.message) > 0 OR position('eviction' IN a.message) = 0 THEN
    RAISE EXCEPTION 'probe_refusal_not_raised_with_its_runbook:%', row_to_json(a);
  END IF;
  v := public.fn_lightning_ops_notice('backup_certification', repeat('cd', 20), 'passed', NULL);
  IF (v ->> 'closed')::integer < 1 THEN
    RAISE EXCEPTION 'probe_a_certified_candidate_did_not_close_the_refusal:%', v;
  END IF;
  v_raise := public.fn_lightning_alert_raise('evening_rehearsal', NULL, 'lightning_ops:probe_raise', 'warning', 'probe direct raise', '{}'::jsonb);
  IF v_raise NOT IN ('raised', 'open', 'rate_limited') THEN
    RAISE EXCEPTION 'probe_direct_raise_unexpected:%', v_raise;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
