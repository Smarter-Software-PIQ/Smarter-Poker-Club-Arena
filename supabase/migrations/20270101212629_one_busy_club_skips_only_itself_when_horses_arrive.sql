-- One busy club skips only itself when Horses arrive (found January 1, 2027, by reading a test that failed on a slow runner).
--
-- WHY. fn_club_horses_arrive looks at every club with Horses in one call and waits 100 ms for a lock. The wait for a club's
-- own setting row, which its owner holds while changing the setting, stood outside the part that deals with one club's
-- error. So one busy club undid the whole call: a Horse just seated in another club was unseated, its chips back in the
-- bank, and nobody came anywhere until the next cycle. No chip was ever lost.
-- WHAT. Everything done for one club is now undone or kept by itself. Nothing else in the function changes.
-- @standalone-clubs: this is the standalone club's own feature, and it keeps one such club from holding up another.
-- @replaces-md5: public.fn_club_horses_arrive(uuid[])=ecf2b22a462c99a5ff3f4243aa8d0227
-- @live-proof: md5(pg_get_functiondef('public.fn_club_horses_arrive(uuid[])'::regprocedure)) = '4f98c65c62692066ba52c390062bffac'
-- @live-proof: NOT has_function_privilege('authenticated','public.fn_club_horses_arrive(uuid[])','EXECUTE') AND has_function_privilege('service_role','public.fn_club_horses_arrive(uuid[])','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_horses_arrive(uuid[])'::regprocedure)) IS DISTINCT FROM 'ecf2b22a462c99a5ff3f4243aa8d0227' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_club_horses_arrive(uuid[])';
  END IF;
END
$before$;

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

REVOKE ALL ON FUNCTION public.fn_club_horses_arrive(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_horses_arrive(uuid[]) TO service_role;

-- @probe-for: public.fn_club_horses_arrive
DO $probe$
DECLARE c uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true); PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  INSERT INTO smarter_private.club_horse_settings (club_id, enabled, max_horses, max_chips, enabled_at) VALUES (c, true, 3, 500, now());
  IF jsonb_array_length(public.fn_club_horses_arrive('{}'::uuid[]) -> 'seated') IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'a Horse came to nobody'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
