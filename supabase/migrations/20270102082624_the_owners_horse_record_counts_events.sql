-- The owner's record of his borrowed Horses counts events as it counts cash tables (owner order, Dan, 2027-01-02).
--
-- WHY. fn_club_horse_record (20270102063633) was written when a Horse only sat at cash tables. Since 20270102073255 a visit
-- may be for an event, and a Horse is expected there one look before anything is lent. A Horse that was expected and never
-- entered was counted as a visit that cost nothing, and the fees of the events Horses filled were missing beside the rake of
-- the hands they filled, so an owner read a loss and not what it had brought.
-- WHAT. A visit counts once something was lent for it, closed or still out. Beside the result, never in it, the fees of each
-- finished event a borrowed Horse played in are added to the rake, on the day the event ended; a refunded event has none.
-- Who may read it, the chips, the days and the weeks are as they were. Nothing is written by it.
-- A LATE PRIZE IS ITS OWN VISIT'S. A prize can be paid when an event ends, after the Horse that won it went out. It goes home
-- on that Horse's newest visit to the club, so a Horse that had already been lent here again carried it on the wrong one: the
-- bank and the totals were right, the visit and its day were not. While an event it went out of is still being played, a
-- Horse is not chosen for that club again, at a table or in an event, so its newest visit is the one that earned the prize.
-- @club-horses-db
-- @standalone-clubs: borrowed Horses exist only in a club outside a union.
-- @replaces-md5: public.fn_club_horse_record(uuid,integer)=43d400fb6673bcff28438509ffdfd4c5
-- @replaces-md5: public.fn_club_horses_arrive(uuid[])=4f98c65c62692066ba52c390062bffac
-- @replaces-md5: public.fn_club_horses_arrive_at_events(uuid[])=f32afe397a091790bd64851d64e25527
-- @live-proof: md5(pg_get_functiondef('public.fn_club_horses_arrive(uuid[])'::regprocedure)) = '867f417abd712bbaf639791e59779a66'
-- @live-proof: md5(pg_get_functiondef('public.fn_club_horses_arrive_at_events(uuid[])'::regprocedure)) = '1d98017d306f3b0c5684757612988982'
-- @live-proof: md5(pg_get_functiondef('smarter_private.club_horse_still_paid(uuid,uuid)'::regprocedure)) = 'f6899a4bdc25ad630d6d15f7ef0514b2'
-- @live-proof: NOT has_function_privilege('authenticated','public.fn_club_horses_arrive(uuid[])','EXECUTE') AND has_function_privilege('service_role','public.fn_club_horses_arrive(uuid[])','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_club_horses_arrive_at_events(uuid[])','EXECUTE') AND has_function_privilege('service_role','public.fn_club_horses_arrive_at_events(uuid[])','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('public.fn_club_horse_record(uuid,integer)'::regprocedure)) = '775182d7d11229535f5bd232ba69bd70'
-- @live-proof: has_function_privilege('authenticated','public.fn_club_horse_record(uuid,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_club_horse_record(uuid,integer)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_club_horse_record(uuid,integer)', '43d400fb6673bcff28438509ffdfd4c5'),
    ('public.fn_club_horses_arrive(uuid[])', '4f98c65c62692066ba52c390062bffac'),
    ('public.fn_club_horses_arrive_at_events(uuid[])', 'f32afe397a091790bd64851d64e25527')) x(sig, was)
  LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.was THEN
      RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: %', r.sig;
    END IF;
  END LOOP;
END
$before$;

CREATE OR REPLACE FUNCTION public.fn_club_horse_record(p_club_id uuid, p_days integer DEFAULT 56)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_zone constant text := 'America/Los_Angeles';
  v_today date := (now() AT TIME ZONE c_zone)::date;
  v_weeks integer := least(8, greatest(1, ceil(coalesce(p_days, 56) / 7.0)::integer));
  v_from date := date_trunc('week', v_today)::date - 7 * (v_weeks - 1);
  v_start timestamptz := v_from::timestamp AT TIME ZONE c_zone;
  v_answer jsonb;
BEGIN
  IF auth.uid() IS NULL OR coalesce(public.fn_club_bank_role(p_club_id), '') NOT IN ('owner', 'co_owner') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Owner Or A Co-Owner Can See This');
  END IF;
  WITH gone AS (
    SELECT (v.closed_at AT TIME ZONE c_zone)::date AS day, 1 AS visits, v.lent, v.returned + v.late_returned AS returned, 0::numeric AS rake
      FROM smarter_private.club_horse_visits v
     WHERE v.club_id = p_club_id AND v.status = 'closed' AND v.closed_at >= v_start AND v.lent > 0
  ), dealt AS (
    -- The hands a borrowed Horse was dealt into during its visit, each once. A hand settles a moment after it is dealt.
    SELECT DISTINCT s.rake_record_id FROM smarter_private.club_horse_visits v
      JOIN public.accounting_cash_rake_sources s ON s.club_id = v.club_id AND s.player_id = v.horse_id
       AND s.earned_at >= greatest(v.opened_at, v_start) AND s.earned_at <= coalesce(v.closed_at, now()) + interval '5 minutes'
     WHERE v.club_id = p_club_id AND (v.status = 'open' OR v.closed_at >= v_start)
  ), raked AS (
    SELECT (s.earned_at AT TIME ZONE c_zone)::date AS day, 0 AS visits, 0::numeric AS lent, 0::numeric AS returned, s.rake_credit AS rake
      FROM dealt d JOIN public.accounting_cash_rake_sources s ON s.rake_record_id = d.rake_record_id AND s.club_id = p_club_id
  ), played AS (
    -- The fees of the events a borrowed Horse played in, everybody's entry, on the day the event ended.
    SELECT (t.ended_at AT TIME ZONE c_zone)::date AS day, 0 AS visits, 0::numeric AS lent, 0::numeric AS returned, coalesce(t.total_rake, 0) AS rake
      FROM public.tournaments t
     WHERE t.club_id = p_club_id AND upper(t.status) = 'COMPLETED' AND t.ended_at >= v_start
       AND t.id IN (SELECT v.tournament_id FROM smarter_private.club_horse_visits v WHERE v.club_id = p_club_id AND v.tournament_id IS NOT NULL AND v.lent > 0)
  ), facts AS (
    SELECT * FROM gone UNION ALL SELECT * FROM raked UNION ALL SELECT * FROM played
  ), days AS (
    SELECT f.day, sum(f.visits) AS visits, sum(f.lent) AS lent, sum(f.returned) AS returned, sum(f.rake) AS rake FROM facts f GROUP BY f.day
  ), weeks AS (
    SELECT w.start, coalesce(sum(d.visits), 0) AS visits, coalesce(sum(d.lent), 0) AS lent, coalesce(sum(d.returned), 0) AS returned,
           coalesce(sum(d.rake), 0) AS rake
      FROM (SELECT v_from + 7 * g AS start FROM generate_series(0, v_weeks - 1) g) w
      LEFT JOIN days d ON d.day >= w.start AND d.day < w.start + 7
     GROUP BY w.start
  )
  SELECT jsonb_build_object(
    'success', true, 'club_id', p_club_id, 'timezone', c_zone, 'from', v_from, 'to', v_today,
    'totals', (SELECT jsonb_build_object('visits', sum(w.visits), 'lent', sum(w.lent), 'returned', sum(w.returned),
                 'result', sum(w.returned - w.lent), 'rake', sum(w.rake)) FROM weeks w),
    'still_out', (SELECT jsonb_build_object('visits', count(*), 'lent', coalesce(sum(v.lent), 0))
                    FROM smarter_private.club_horse_visits v WHERE v.club_id = p_club_id AND v.status = 'open' AND v.lent > 0),
    'days', coalesce((SELECT jsonb_agg(jsonb_build_object('day', d.day, 'visits', d.visits, 'lent', d.lent, 'returned', d.returned,
                 'result', d.returned - d.lent, 'rake', d.rake) ORDER BY d.day DESC) FROM days d), '[]'::jsonb),
    'weeks', (SELECT jsonb_agg(jsonb_build_object('week_start', w.start, 'week_end', w.start + 6, 'visits', w.visits, 'lent', w.lent,
                 'returned', w.returned, 'result', w.returned - w.lent, 'rake', w.rake) ORDER BY w.start DESC) FROM weeks w))
    INTO v_answer;
  RETURN v_answer;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_club_horse_record(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_horse_record(uuid, integer) TO authenticated, service_role;

-- Is this Horse out of an event of this club that is still being played, and may still be paid by it?
CREATE FUNCTION smarter_private.club_horse_still_paid(p_club uuid, p_horse uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                   JOIN public.tournaments e ON e.id = v.tournament_id
                   JOIN public.tournament_players p ON p.tournament_id = e.id AND p.user_id = v.horse_id
                  WHERE v.horse_id = p_horse AND v.club_id = p_club AND p.status = 'eliminated'
                    AND upper(coalesce(e.status, '')) NOT IN ('COMPLETED', 'CANCELLED'))
$function$;

-- The two doors, each with that one more question where it chooses a Horse.
CREATE OR REPLACE FUNCTION public.fn_club_horses_arrive(p_candidates uuid[] DEFAULT NULL::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '100ms'
AS $function$
DECLARE
  v_start timestamptz := clock_timestamp();
  s record;
  t record;
  h record;
  v_people record;
  v_taken integer;
  v_held integer;
  v_waiting integer;
  v_open integer;
  v_last timestamptz;
  v_amount numeric;
  v_seat integer;
  v_scope text;
  v_need text;
  v_done boolean;
  v_err text;
  v_seated jsonb := '[]'::jsonb;
  v_refused jsonb := '[]'::jsonb;
  v_before jsonb;
BEGIN
  IF public.fn_caller_is_engine() IS NOT TRUE THEN
    RAISE EXCEPTION 'fn_club_horses_arrive is service-only' USING ERRCODE = '42501';
  END IF;
  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen()
     OR NOT pg_try_advisory_xact_lock(hashtextextended('club-horses-arrive', 0)) THEN
    RETURN jsonb_build_object('seated', v_seated, 'refused', v_refused, 'held', true);
  END IF;

  FOR s IN SELECT x.club_id, x.enabled, x.max_horses, smarter_private.club_horses_refusal(x.club_id) AS refusal
             FROM smarter_private.club_horse_settings x
            WHERE x.enabled OR EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                    LEFT JOIN public.club_members m ON m.club_id = v.club_id AND m.user_id = v.horse_id
                   WHERE v.club_id = x.club_id AND (v.status = 'open' OR m.membership_lifecycle_status = 'active'))
            ORDER BY x.enabled, random()
  LOOP
    -- What this call touches is held to its end, so the call is short. The order is drawn afresh each time, so a club it
    -- did not reach is reached soon.
    EXIT WHEN clock_timestamp() > v_start + interval '400 milliseconds';
    BEGIN
      IF NOT s.enabled OR s.refusal IS NOT NULL THEN
        PERFORM smarter_private.club_horses_stop(s.club_id, CASE WHEN s.enabled THEN 'club' ELSE 'owner' END);
        CONTINUE;
      END IF;
      PERFORM smarter_private.club_horses_end_memberships(s.club_id);
      -- A table whose people have gone, or only sit out: whatever was busy when they left is asked again here.
      FOR t IN SELECT DISTINCT ts.table_id AS id FROM smarter_private.club_horse_visits v
                 JOIN public.table_seats ts ON ts.user_id = v.horse_id AND ts.left_at IS NULL AND NOT coalesce(ts.leave_pending, false)
                WHERE v.club_id = s.club_id AND v.status = 'open' ORDER BY 1 LOOP
        IF (SELECT p.active FROM smarter_private.club_horse_people(t.id) p) = 0 THEN
          PERFORM 1 FROM public.tables WHERE id = t.id FOR NO KEY UPDATE SKIP LOCKED;
          IF FOUND THEN PERFORM smarter_private.club_horses_follow_people(t.id); END IF;
        END IF;
      END LOOP;
    EXCEPTION WHEN OTHERS THEN
      v_refused := v_refused || jsonb_build_object('club_id', s.club_id, 'error', left(SQLERRM, 200));
      CONTINUE;
    END;
    -- ONE BUSY CLUB SKIPS ONLY ITSELF. An owner changing the setting holds its row, and this call waits 100 ms for it. What
    -- this club had been given in this call is undone with it; every other club keeps its own, and the next cycle asks again.
    v_before := v_seated;
    BEGIN
      v_done := false;
      v_need := NULL;
      FOR t IN
        SELECT tb.id, tb.cluster_id, tb.max_players, tb.max_buy_in, tb.big_blind FROM public.tables tb
          LEFT JOIN public.cash_games g ON g.id = tb.cluster_id
         WHERE tb.club_id = s.club_id AND tb.union_id IS NULL AND tb.tournament_id IS NULL AND NOT coalesce(tb.is_spins, false)
           AND NOT coalesce(tb.is_deleted, false) AND NOT coalesce(tb.is_template, false) AND NOT coalesce(tb.is_private, false)
           AND NOT coalesce(tb.buy_in_authorization, false) AND tb.status IN ('waiting', 'running', 'active')
           AND coalesce(tb.lifecycle, 'live') NOT IN ('closed', 'closing', 'breaking')
           -- A Lightning pool deals hands at tables its people are not at, so it could deal one to Horses alone.
           AND NOT coalesce(g.lightning_enabled, false)
           AND public.fn_horse_cash_game_allowed(tb.game_variant, tb.small_blind, tb.big_blind, tb.tournament_id)
           AND EXISTS (SELECT 1 FROM public.table_seats ts LEFT JOIN public.profiles p ON p.id = ts.user_id
                        WHERE ts.table_id = tb.id AND ts.left_at IS NULL AND p.is_horse IS DISTINCT FROM true)
         ORDER BY (SELECT count(*) FROM public.table_seats ts WHERE ts.table_id = tb.id AND ts.left_at IS NULL), tb.id
      LOOP
        -- Read first, with no lock: a table nothing is done to is never held.
        SELECT p.active, p.present INTO v_people FROM smarter_private.club_horse_people(t.id) p;
        SELECT count(*) INTO v_taken FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.left_at IS NULL;
        SELECT count(*) FILTER (WHERE w.status = 'notified'), count(*) INTO v_held, v_waiting
          FROM public.table_waitlist w LEFT JOIN public.profiles p ON p.id = w.user_id
         WHERE w.table_id = t.id AND p.is_horse IS DISTINCT FROM true
           AND (w.status = 'waiting' OR (w.status = 'notified' AND coalesce(w.hold_expires_at, w.notified_at + interval '60 seconds') > now()));
        IF t.cluster_id IS NOT NULL THEN
          v_waiting := v_waiting + (SELECT count(*) FROM public.cash_game_waitlist q LEFT JOIN public.profiles p ON p.id = q.user_id
                                     WHERE q.game_id = t.cluster_id AND q.status = 'waiting' AND p.is_horse IS DISTINCT FROM true);
        END IF;
        -- A CHAIR FOR A PERSON. One chair stays open wherever the table has three or more, and a waiting person always
        -- has one coming: the newest Horse gives its own up when its hand ends.
        IF (v_waiting > 0 OR coalesce(t.max_players, 9) > 2) AND v_taken + v_held >= coalesce(t.max_players, 9) THEN
          IF NOT EXISTS (SELECT 1 FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.left_at IS NULL AND ts.leave_pending) THEN
            PERFORM smarter_private.club_horses_send_home(s.club_id, t.id, 1);
          END IF;
          CONTINUE;
        END IF;
        CONTINUE WHEN v_done OR v_people.active = 0 OR v_waiting > 0
          OR (coalesce(t.max_players, 9) > 2 AND v_taken + v_held + 1 >= t.max_players);
        SELECT count(*) INTO v_open FROM smarter_private.club_horse_visits v WHERE v.club_id = s.club_id AND v.status = 'open';
        CONTINUE WHEN v_open >= s.max_horses;
        -- PACE. The first Horse 40 to 90 seconds after the person sat; each next one 2 to 4 minutes after the last.
        SELECT max(v.opened_at) INTO v_last FROM smarter_private.club_horse_visits v WHERE v.table_id = t.id;
        CONTINUE WHEN (SELECT min(ts.joined_at) FROM public.table_seats ts LEFT JOIN public.profiles p ON p.id = ts.user_id
                        WHERE ts.table_id = t.id AND ts.left_at IS NULL AND p.is_horse IS DISTINCT FROM true)
                      > clock_timestamp() - make_interval(secs => 40 + (hashtextextended(t.id::text, 7) & 2147483647) % 51);
        CONTINUE WHEN v_last > clock_timestamp() - make_interval(secs => 120 + (hashtextextended(t.id::text || v_last::text, 7) & 2147483647) % 121);
        -- Every Horse brings the table's most, as it does everywhere else.
        v_amount := round(coalesce(nullif(t.max_buy_in, 0), t.big_blind * 200), 2);
        IF NOT smarter_private.club_horse_may_borrow(s.club_id, v_amount) THEN v_need := 'limit'; CONTINUE; END IF;
        IF (SELECT coalesce(c.chip_treasury, 0) FROM public.clubs c WHERE c.id = s.club_id) < v_amount THEN v_need := 'bank'; CONTINUE; END IF;
        v_need := 'horse';
        v_scope := public.fn_cash_game_scope_of_table(t.id);
        FOR h IN
          SELECT r.horse_id FROM public.ca_horse_active_roster r
            JOIN public.profiles p ON p.id = r.horse_id AND p.is_horse AND coalesce(p.status, 'active') = 'active'
             AND coalesce(p.horse_status, 'available') <> 'disabled'
            JOIN public.ca_horse_fleet_register f ON f.horse_id = r.horse_id AND f.retired_at IS NULL
           WHERE (p_candidates IS NULL OR r.horse_id = ANY (p_candidates))
             AND NOT EXISTS (SELECT 1 FROM public.table_seats x WHERE x.user_id = r.horse_id AND x.left_at IS NULL)
             AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp JOIN public.tournaments tr ON tr.id = tp.tournament_id
                              WHERE tp.user_id = r.horse_id AND tp.status IN ('registered', 'playing')
                                AND upper(coalesce(tr.status::text, '')) NOT IN ('COMPLETING', 'COMPLETED', 'CANCELLED'))
             AND NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.horse_id = r.horse_id AND v.status = 'open')
             AND NOT smarter_private.club_horse_still_paid(s.club_id, r.horse_id)
             AND NOT EXISTS (SELECT 1 FROM public.cash_rejoin_constraints k WHERE k.player_id = r.horse_id AND k.game_scope = v_scope AND k.expires_at > now())
           ORDER BY EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.horse_id = r.horse_id AND v.club_id = s.club_id) DESC,
                    array_position(p_candidates, r.horse_id),
                    md5(r.horse_id::text || s.club_id::text || current_date::text)
           LIMIT 3
        LOOP
          SELECT g INTO v_seat FROM generate_series(1, coalesce(t.max_players, 9)) g
           WHERE NOT EXISTS (SELECT 1 FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.seat_number = g AND ts.left_at IS NULL)
           ORDER BY md5(g::text || h.horse_id::text) LIMIT 1;
          EXIT WHEN v_seat IS NULL;
          -- The chair lock every buyer takes, then the table, then the setting and the bank. Somebody else there: next time.
          v_need := NULL;
          EXIT WHEN NOT pg_try_advisory_xact_lock(hashtextextended('table_seat:' || t.id::text, 0));
          PERFORM 1 FROM public.tables WHERE id = t.id FOR NO KEY UPDATE SKIP LOCKED;
          EXIT WHEN NOT FOUND;
          v_need := 'horse';
          -- LENT AND SEATED TOGETHER, OR NOT AT ALL.
          BEGIN
            PERFORM smarter_private.club_horse_lend(s.club_id, h.horse_id, t.id, v_amount);
            PERFORM public.atomic_table_buyin(h.horse_id, t.id, v_seat, v_amount, false, s.club_id, gen_random_uuid());
            v_done := true;
            v_need := NULL;
            v_seated := v_seated || jsonb_build_object('club_id', s.club_id, 'table_id', t.id, 'cluster_id', t.cluster_id,
              'horse_id', h.horse_id, 'seat_number', v_seat, 'buy_in', v_amount);
            EXIT;
          EXCEPTION WHEN OTHERS THEN
            v_err := SQLERRM;
            v_refused := v_refused || jsonb_build_object('club_id', s.club_id, 'table_id', t.id, 'horse_id', h.horse_id, 'error', left(v_err, 200));
            -- Chips the bank is holding for open Diamond Spins rounds are not the bank's to lend.
            IF v_err ~ 'Reserved For Open Game Rounds' THEN v_need := 'bank'; EXIT; END IF;
            -- A pace or a busy lock is the table's answer, not this Horse's: nobody else is tried this time.
            IF v_err ~ 'paced|busy|CLUB_HORSE_|lock timeout' THEN v_need := NULL; EXIT; END IF;
          END;
        END LOOP;
      END LOOP;
      IF v_done OR v_need IS NOT NULL THEN
        UPDATE smarter_private.club_horse_settings SET waiting_for = v_need, waiting_at = CASE WHEN v_need IS NOT NULL THEN clock_timestamp() END
         WHERE club_id = s.club_id AND (waiting_for IS DISTINCT FROM v_need OR v_need IS NOT NULL);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_seated := v_before;
      v_refused := v_refused || jsonb_build_object('club_id', s.club_id, 'error', left(SQLERRM, 200));
    END;
  END LOOP;
  RETURN jsonb_build_object('seated', v_seated, 'refused', v_refused);
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_horses_arrive_at_events(p_candidates uuid[] DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET lock_timeout TO '250ms'
AS $function$
DECLARE
  v_start timestamptz := clock_timestamp();
  s record;
  t record;
  g record;
  v_open integer;
  v_need integer;
  v_last timestamptz;
  v_horse uuid;
  v_answer jsonb;
  v_waiting text;
  v_moved boolean;
  v_joined jsonb := '[]'::jsonb;
  v_expected jsonb := '[]'::jsonb;
  v_left jsonb := '[]'::jsonb;
  v_refused jsonb := '[]'::jsonb;
BEGIN
  IF public.fn_caller_is_engine() IS NOT TRUE THEN
    RAISE EXCEPTION 'fn_club_horses_arrive_at_events is service-only' USING ERRCODE = '42501';
  END IF;
  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen()
     OR NOT pg_try_advisory_xact_lock(hashtextextended('club-horses-arrive', 0)) THEN
    RETURN jsonb_build_object('joined', v_joined, 'expected', v_expected, 'left', v_left, 'refused', v_refused, 'held', true);
  END IF;

  FOR s IN SELECT x.club_id, x.max_horses, (x.enabled AND x.events_enabled AND smarter_private.club_horses_refusal(x.club_id) IS NULL
                    AND smarter_private.club_horse_events_stage_includes(x.club_id)) AS wanted
             FROM smarter_private.club_horse_settings x
            WHERE (x.enabled AND x.events_enabled) OR EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                   WHERE v.club_id = x.club_id AND v.status = 'open' AND v.tournament_id IS NOT NULL)
            ORDER BY random()
  LOOP
    EXIT WHEN clock_timestamp() > v_start + interval '600 milliseconds';
    BEGIN
      -- Off, or nobody there any more, or more Horses out than the owner now wants: what has not started is left.
      FOR t IN SELECT DISTINCT v.tournament_id AS id FROM smarter_private.club_horse_visits v
                WHERE v.club_id = s.club_id AND v.status = 'open' AND v.tournament_id IS NOT NULL
                  AND (NOT s.wanted OR NOT EXISTS (SELECT 1 FROM public.tournament_players p LEFT JOIN public.profiles f ON f.id = p.user_id
                         WHERE p.tournament_id = v.tournament_id AND p.status IN ('registered', 'playing') AND f.is_horse IS DISTINCT FROM true))
                  AND (v.lent = 0 OR smarter_private.club_horse_event_unstarted(v.tournament_id))
                ORDER BY 1 LOOP
        v_left := v_left || jsonb_build_object('club_id', s.club_id, 'tournament_id', t.id,
          'horses', smarter_private.club_horses_leave_events(s.club_id, t.id, 1000));
      END LOOP;
      SELECT count(*) INTO v_open FROM smarter_private.club_horse_visits v WHERE v.club_id = s.club_id AND v.status = 'open';
      IF v_open > s.max_horses THEN PERFORM smarter_private.club_horses_leave_events(s.club_id, NULL, v_open - s.max_horses); END IF;
      -- What met a busy bank when an event paid it. A Horse still in its chair is not looked at by the step after this one.
      FOR g IN SELECT v.horse_id FROM smarter_private.club_horse_visits v JOIN public.club_members m ON m.club_id = v.club_id AND m.user_id = v.horse_id
                WHERE v.club_id = s.club_id AND v.status = 'open' AND v.tournament_id IS NOT NULL AND m.chip_balance > 0 ORDER BY 1 LOOP
        PERFORM smarter_private.club_horse_goes_home(s.club_id, g.horse_id, NULL);
      END LOOP;
      PERFORM smarter_private.club_horses_end_memberships(s.club_id);
    EXCEPTION WHEN OTHERS THEN
      v_refused := v_refused || jsonb_build_object('club_id', s.club_id, 'error', left(SQLERRM, 200));
      CONTINUE;
    END;
    CONTINUE WHEN NOT s.wanted;
    v_moved := false;
    v_waiting := NULL;

    -- WHOEVER WAS EXPECTED COMES IN: lent and registered together, or not at all.
    FOR g IN SELECT v.id, v.horse_id, v.tournament_id FROM smarter_private.club_horse_visits v
              WHERE v.club_id = s.club_id AND v.status = 'open' AND v.lent = 0
                -- The membership this entry will be charged to is on the accounting record, from a transaction before this one.
                AND (SELECT a.after_terms ->> 'status' FROM public.accounting_agreement_history a WHERE a.entity_type = 'club_members'
                      AND a.entity_key = v.club_id::text || ':' || v.horse_id::text AND a.observed_at <= now()
                      ORDER BY a.observed_at DESC, a.id DESC LIMIT 1) = 'active'
              ORDER BY v.opened_at
    LOOP
      BEGIN
        -- The event first, so the bank is never held while somebody else's turn at the event is waited for.
        PERFORM public.fn_ca_lock_settlement_lane_for_tournament(g.tournament_id, NULL);
        SELECT * INTO t FROM smarter_private.club_horse_events(s.club_id) e WHERE e.id = g.tournament_id AND e.taken < e.wanted;
        IF NOT FOUND THEN RAISE EXCEPTION 'CLUB_HORSE_EVENT: no longer needed' USING ERRCODE = 'P0001'; END IF;
        PERFORM smarter_private.club_horse_lend(s.club_id, g.horse_id, NULL, t.entry);
        v_answer := CASE WHEN public.fn_ca_tournament_recorded_seat_first(t.id, false) THEN public.fn_seat_horse_in_seat_first_game(t.id, g.horse_id)
                         ELSE public.fn_register_horse_for_tournament(t.id, g.horse_id, true) END;
        IF v_answer ->> 'ok' IS DISTINCT FROM 'true' THEN
          RAISE EXCEPTION 'CLUB_HORSE_EVENT: %', coalesce(v_answer ->> 'reason', 'refused') USING ERRCODE = 'P0001';
        END IF;
        -- The loan paid the entry, all of it. A Horse with a ticket of its own is not this bank's to send.
        IF (SELECT m.chip_balance FROM public.club_members m WHERE m.club_id = s.club_id AND m.user_id = g.horse_id) IS DISTINCT FROM 0::numeric THEN
          RAISE EXCEPTION 'CLUB_HORSE_EVENT: the entry was not paid by the loan' USING ERRCODE = '23514';
        END IF;
        v_moved := true;
        v_joined := v_joined || jsonb_build_object('club_id', s.club_id, 'tournament_id', t.id, 'horse_id', g.horse_id, 'entry', t.entry);
      EXCEPTION WHEN OTHERS THEN
        v_answer := to_jsonb(SQLERRM);
        IF v_answer #>> '{}' = 'CLUB_HORSE_LIMIT' THEN v_waiting := 'limit';
        ELSIF v_answer #>> '{}' ~ 'CLUB_HORSE_BANK|Reserved For Open Game Rounds' THEN v_waiting := 'bank'; END IF;
        -- Somebody was changing the event or the bank: this Horse is still expected and comes at the next look.
        IF SQLSTATE NOT IN ('55P03', '40P01') THEN
          UPDATE smarter_private.club_horse_visits SET status = 'closed', closed_at = clock_timestamp() WHERE id = g.id;
        END IF;
        v_refused := v_refused || jsonb_build_object('club_id', s.club_id, 'tournament_id', g.tournament_id, 'horse_id', g.horse_id, 'error', left(v_answer #>> '{}', 200));
      END;
    END LOOP;

    -- ONE MORE IS EXPECTED, a tournament about to start before anything else.
    FOR t IN SELECT e.* FROM smarter_private.club_horse_events(s.club_id) e WHERE e.taken + e.coming < e.wanted ORDER BY e.sit_and_go, e.start_time, e.id
    LOOP
      SELECT count(*) INTO v_open FROM smarter_private.club_horse_visits v WHERE v.club_id = s.club_id AND v.status = 'open';
      EXIT WHEN v_open >= s.max_horses;
      -- An event that turned three Horses away in ten minutes is not asked again until then.
      SELECT max(v.opened_at), count(*) FILTER (WHERE v.status = 'closed' AND v.lent = 0 AND v.closed_at > now() - interval '10 minutes')
        INTO v_last, v_need FROM smarter_private.club_horse_visits v WHERE v.club_id = s.club_id AND v.tournament_id = t.id;
      CONTINUE WHEN v_need >= 3;
      -- PACE. One at a time, 8 to 25 seconds apart, the first 20 to 45 seconds after the person. A tournament with less than two
      -- minutes to go, because somebody entered late, gets one at every look.
      CONTINUE WHEN (t.sit_and_go OR t.start_time > clock_timestamp() + interval '2 minutes') AND v_last > clock_timestamp() - make_interval(secs => 8 + (hashtextextended(t.id::text || v_last::text, 11) & 2147483647) % 18);
      IF t.sit_and_go THEN
        CONTINUE WHEN t.first_at > clock_timestamp() - make_interval(secs => 20 + (hashtextextended(t.id::text, 11) & 2147483647) % 26);
        v_need := 1;
      ELSE
        -- A TOURNAMENT GETS ITS MINIMUM OR NOTHING: the limits cover everybody it is short of, or nobody is sent. They come in
        -- the last minutes, half a minute each, all in with two minutes to go, before the field is prepared.
        v_need := t.wanted - t.taken - t.coming;
        CONTINUE WHEN v_need > s.max_horses - v_open OR t.start_time > clock_timestamp() + make_interval(secs => 120 + 30 * v_need);
      END IF;
      IF NOT smarter_private.club_horse_may_borrow(s.club_id, t.entry * (v_need + t.coming)) THEN v_waiting := 'limit'; CONTINUE; END IF;
      IF (SELECT coalesce(c.chip_treasury, 0) FROM public.clubs c WHERE c.id = s.club_id) < t.entry * (v_need + t.coming) THEN v_waiting := 'bank'; CONTINUE; END IF;
      SELECT r.horse_id INTO v_horse FROM public.ca_horse_active_roster r
        JOIN public.profiles p ON p.id = r.horse_id AND p.is_horse AND coalesce(p.status, 'active') = 'active'
         AND coalesce(p.horse_status, 'available') <> 'disabled'
        JOIN public.ca_horse_fleet_register f ON f.horse_id = r.horse_id AND f.retired_at IS NULL
       WHERE (p_candidates IS NULL OR r.horse_id = ANY (p_candidates))
         AND NOT EXISTS (SELECT 1 FROM public.table_seats x WHERE x.user_id = r.horse_id AND x.left_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp JOIN public.tournaments tr ON tr.id = tp.tournament_id
                          WHERE tp.user_id = r.horse_id AND tp.status IN ('registered', 'playing')
                            AND upper(coalesce(tr.status::text, '')) NOT IN ('COMPLETING', 'COMPLETED', 'CANCELLED'))
         AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp WHERE tp.user_id = r.horse_id AND tp.tournament_id = t.id)
         AND NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.horse_id = r.horse_id AND (v.status = 'open' OR v.tournament_id = t.id))
         AND NOT smarter_private.club_horse_still_paid(s.club_id, r.horse_id)
       ORDER BY EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.horse_id = r.horse_id AND v.club_id = s.club_id) DESC,
                array_position(p_candidates, r.horse_id), md5(r.horse_id::text || s.club_id::text || current_date::text)
       LIMIT 1;
      IF v_horse IS NULL THEN v_waiting := 'horse'; CONTINUE; END IF;
      BEGIN
        INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, tournament_id, lent) VALUES (s.club_id, v_horse, t.id, 0);
        PERFORM smarter_private.club_horse_joins(s.club_id, v_horse, (SELECT c.owner_id FROM public.clubs c WHERE c.id = s.club_id));
        v_moved := true;
        v_expected := v_expected || jsonb_build_object('club_id', s.club_id, 'tournament_id', t.id, 'horse_id', v_horse);
        EXIT;
      EXCEPTION WHEN OTHERS THEN
        v_refused := v_refused || jsonb_build_object('club_id', s.club_id, 'tournament_id', t.id, 'horse_id', v_horse, 'error', left(SQLERRM, 200));
        EXIT;
      END;
    END LOOP;
    IF v_moved THEN v_waiting := NULL; END IF;
    IF v_moved OR v_waiting IS NOT NULL THEN
      UPDATE smarter_private.club_horse_settings SET events_waiting_for = v_waiting, events_waiting_at = CASE WHEN v_waiting IS NOT NULL THEN clock_timestamp() END
       WHERE club_id = s.club_id AND (events_waiting_for IS DISTINCT FROM v_waiting OR v_waiting IS NOT NULL);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('joined', v_joined, 'expected', v_expected, 'left', v_left, 'refused', v_refused);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.club_horse_still_paid(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_club_horses_arrive(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_horses_arrive(uuid[]) TO service_role;
REVOKE ALL ON FUNCTION public.fn_club_horses_arrive_at_events(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_horses_arrive_at_events(uuid[]) TO service_role;

-- Each runs once before this commits. The doors are asked as the engine with no Horse named, so nobody can be sent anywhere.
-- @probe-for: public.fn_club_horses_arrive
-- @probe-for: public.fn_club_horses_arrive_at_events
-- @probe-for: smarter_private.club_horse_still_paid
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true); PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  IF jsonb_typeof(public.fn_club_horses_arrive('{}'::uuid[]) -> 'seated') IS DISTINCT FROM 'array'
     OR jsonb_typeof(public.fn_club_horses_arrive_at_events('{}'::uuid[]) -> 'joined') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'no answer'; END IF;
  IF smarter_private.club_horse_still_paid(gen_random_uuid(), gen_random_uuid()) THEN RAISE EXCEPTION 'a Horse nobody lent is owed a prize'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Writes nothing. Whole events and their record run on production's own schema in
-- scripts/ci/test-borrowed-horses-in-events-on-production-schema.py.
-- @probe-for: public.fn_club_horse_record
DO $probe$
DECLARE v_answer jsonb; v_club uuid; v_owner uuid;
BEGIN
  IF public.fn_club_horse_record(gen_random_uuid()) ->> 'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'a stranger read a record'; END IF;
  -- Read as its owner, where a club has a setting: nothing is written.
  SELECT s.club_id, c.owner_id INTO v_club, v_owner FROM smarter_private.club_horse_settings s JOIN public.clubs c ON c.id = s.club_id LIMIT 1;
  IF v_club IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    v_answer := public.fn_club_horse_record(v_club);
    IF jsonb_array_length(v_answer -> 'weeks') IS DISTINCT FROM 8 THEN RAISE EXCEPTION 'the record has no eight weeks: %', v_answer; END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
