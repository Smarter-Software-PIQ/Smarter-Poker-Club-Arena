-- A LIGHTNING PRIME-TIME EVENING (2026-12-18). Read with
-- scripts/ci/lightning-prime-time-evening.mjs, which wraps this in one
-- transaction that is rolled back and supplies pte_fixture(j jsonb):
-- {prime_time: [rows of public.cash_lightning_prime_time], games: [their cash_games configuration]}.
-- Every failure raises 'prime-time evening: <label> at <step>: <what> ...'.

-- Fixture rows are written in replica mode (the copy's ordinary triggers and
-- foreign keys need rows a schema-only copy does not hold), EXCEPT chip
-- stores: public.table_seats carries the ENABLE ALWAYS guard
-- fn_ca_refuse_replica_money_write, which refuses any replica-mode write on a
-- hosted cluster (cluster_name main, as the rehearsal image is). Seats are
-- written in origin mode with the table's ORIGIN-enabled triggers switched off
-- for this transaction; the ALWAYS guards stay on, and so do its foreign keys.
DO $replica$
DECLARE t record; n integer := 0;
BEGIN
  FOR t IN SELECT tg.tgname FROM pg_trigger tg
            WHERE tg.tgrelid = 'public.table_seats'::regclass AND NOT tg.tgisinternal AND tg.tgenabled = 'O'
            ORDER BY tg.tgname LOOP
    EXECUTE format('ALTER TABLE public.table_seats DISABLE TRIGGER %I', t.tgname);
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'pte|SETUP|% origin trigger(s) on public.table_seats off for the evening; its ALWAYS guards stay on', n;
  PERFORM set_config('session_replication_role', 'replica', true);
END $replica$;

-- A write to a chip store, in origin mode (see above).
CREATE FUNCTION pg_temp.pte_origin(p_on boolean)
RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('session_replication_role', CASE WHEN p_on THEN 'origin' ELSE 'replica' END, true);
$f$;

CREATE FUNCTION pg_temp.pte_expect(p_where text, p_what text, p_got text, p_want text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION 'prime-time evening: % : % is %, expected %', p_where, p_what,
      coalesce(p_got, 'NULL'), coalesce(p_want, 'NULL');
  END IF;
END $f$;

-- The row's local time becomes p_local: a fixed-offset POSIX zone (sign
-- inverted, as POSIX writes it) whose wall clock reads p_local now.
CREATE FUNCTION pg_temp.pte_at(p_game uuid, p_local time)
RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_off integer; v_abs integer; v_tz text;
BEGIN
  v_off := (extract(epoch FROM (p_local - (clock_timestamp() AT TIME ZONE 'UTC')::time))::integer % 86400 + 86400 + 43200) % 86400 - 43200;
  v_abs := abs(v_off);
  v_tz := format('<PTE>%s%s:%s:%s', CASE WHEN v_off >= 0 THEN '-' ELSE '+' END,
                 lpad((v_abs / 3600)::text, 2, '0'), lpad((v_abs % 3600 / 60)::text, 2, '0'), lpad((v_abs % 60)::text, 2, '0'));
  UPDATE public.cash_lightning_prime_time SET tz = v_tz WHERE game_id = p_game;
  IF abs(extract(epoch FROM ((clock_timestamp() AT TIME ZONE v_tz)::time - p_local))) > 5 THEN
    RAISE EXCEPTION 'prime-time evening: the simulated clock did not land on % (zone %)', p_local, v_tz;
  END IF;
END $f$;

-- Seat the next Horse at the game's first table with a free chair, opening
-- the next table when every table is full ("table by table").
CREATE FUNCTION pg_temp.pte_seat(p_game uuid, p_ring integer)
RETURNS integer LANGUAGE plpgsql AS $f$
DECLARE v_table uuid; v_seat integer; v_horse uuid := gen_random_uuid(); v_n integer;
BEGIN
  SELECT t.id INTO v_table FROM public.tables t
   WHERE t.cluster_id = p_game AND t.lifecycle = 'live' AND NOT coalesce(t.is_deleted, false)
     AND (SELECT count(*) FROM public.table_seats s WHERE s.table_id = t.id AND s.left_at IS NULL) < p_ring
   ORDER BY t.name LIMIT 1;
  IF v_table IS NULL THEN
    SELECT count(*) + 1 INTO v_n FROM public.tables t WHERE t.cluster_id = p_game;
    INSERT INTO public.tables (id, name, cluster_id, club_id, union_id, game_type, role, lifecycle, status, max_players, is_deleted)
    SELECT gen_random_uuid(), format('pte %s table %s', left(p_game::text, 8), lpad(v_n::text, 2, '0')), g.id, g.club_id, g.union_id,
           'cash', CASE WHEN v_n = 1 THEN 'feeder' ELSE 'main' END, 'live', 'running', p_ring, false
      FROM public.cash_games g WHERE g.id = p_game
    RETURNING id INTO v_table;
  END IF;
  SELECT min(n) INTO v_seat FROM generate_series(1, p_ring) n
   WHERE NOT EXISTS (SELECT 1 FROM public.table_seats s WHERE s.table_id = v_table AND s.left_at IS NULL AND s.seat_number = n);
  INSERT INTO public.profiles (id, is_horse) VALUES (v_horse, true);
  PERFORM pg_temp.pte_origin(true);
  INSERT INTO public.table_seats (table_id, seat_number, user_id, stack, active_game_scope, active_parent_key)
  VALUES (v_table, v_seat, v_horse, 100, 'cluster:' || p_game, 'table:' || v_table);
  PERFORM pg_temp.pte_origin(false);
  RETURN (SELECT count(*) FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
           WHERE t.cluster_id = p_game AND s.left_at IS NULL)::integer;
END $f$;

-- Horses leave, newest first, until p_keep are seated (the chair is freed:
-- table_seats holds one row per table and seat number).
CREATE FUNCTION pg_temp.pte_leave_to(p_game uuid, p_keep integer)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.pte_origin(true);
  DELETE FROM public.table_seats s
   WHERE s.id IN (SELECT s2.id FROM public.table_seats s2 JOIN public.tables t ON t.id = s2.table_id
                   WHERE t.cluster_id = p_game AND s2.left_at IS NULL
                   ORDER BY t.name DESC, s2.seat_number DESC
                   OFFSET p_keep);
  PERFORM pg_temp.pte_origin(false);
END $f$;

DO $pte$
DECLARE
  fx jsonb := (SELECT j FROM pte_fixture);
  r record; g jsonb; k text; v_cols text;
  v_ring integer; v_spec jsonb; v_on_spec integer; v_off_spec integer;
  v_th jsonb; v_dem jsonb; v_state jsonb; v_verdict jsonb; v_chk jsonb; v_entry jsonb;
  v_n integer; v_first uuid; v_limit integer; v_unpaced boolean; v_where text;
  v_ramp time; v_eff_ends time; v_has_unpaced boolean := to_regprocedure('public.fn_cash_horse_start_unpaced(uuid,uuid)') IS NOT NULL;
  v_has_targets boolean := to_regprocedure('public.fn_lightning_prime_time_targets()') IS NOT NULL;
  v_rows integer := 0;
BEGIN
  IF jsonb_array_length(fx -> 'prime_time') = 0 THEN
    RAISE EXCEPTION 'prime-time evening: production holds no public.cash_lightning_prime_time row; the evening is UNKNOWN, not passed';
  END IF;

  -- The ruling, as production holds it.
  DELETE FROM public.cash_lightning_prime_time;
  SELECT string_agg(quote_ident(a.attname), ', ') INTO v_cols
    FROM pg_attribute a
   WHERE a.attrelid = 'public.cash_lightning_prime_time'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND (fx -> 'prime_time' -> 0) ? a.attname;
  EXECUTE format('INSERT INTO public.cash_lightning_prime_time (%s) SELECT %s FROM jsonb_populate_recordset(NULL::public.cash_lightning_prime_time, $1)', v_cols, v_cols)
    USING fx -> 'prime_time';

  -- Each ruled game, as production configures it. Every CHECK on cash_games applies.
  FOR g IN SELECT value FROM jsonb_array_elements(fx -> 'games') LOOP
    SELECT string_agg(quote_ident(a.attname), ', ') INTO v_cols
      FROM pg_attribute a
     WHERE a.attrelid = 'public.cash_games'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND g ? a.attname;
    DELETE FROM public.cash_games WHERE id = (g ->> 'id')::uuid;
    EXECUTE format('INSERT INTO public.cash_games (%s) SELECT %s FROM jsonb_populate_record(NULL::public.cash_games, $1)', v_cols, v_cols)
      USING g || jsonb_build_object('cluster_mode', 'must_move');
  END LOOP;

  FOR r IN SELECT p.*, cg.handedness, cg.enabled AS game_enabled, cg.lightning_enabled, cg.ruleset_snapshot, cg.name AS game_name
             FROM public.cash_lightning_prime_time p
             LEFT JOIN public.cash_games cg ON cg.id = p.game_id
            WHERE p.enabled ORDER BY p.game_id LOOP
    v_rows := v_rows + 1;
    v_where := r.label;
    IF r.handedness IS NULL THEN
      RAISE EXCEPTION 'prime-time evening: % : its game % is not in the capture', r.label, r.game_id;
    END IF;
    PERFORM pg_temp.pte_expect(v_where, 'the ruled game is enabled with Lightning on',
      (r.game_enabled AND r.lightning_enabled)::text, 'true');
    v_ring := greatest(2, coalesce(r.handedness, 6));
    v_spec := public.fn_cash_cluster_lightning_thresholds_probe(r.ruleset_snapshot -> 'lightning', r.handedness);
    v_on_spec := (v_spec ->> 'on')::integer;
    v_off_spec := (v_spec ->> 'off')::integer;
    v_ramp := r.starts_local - make_interval(mins => r.ramp_minutes);
    RAISE NOTICE 'pte|%|spec ON % OFF %, ring %, floor % target % from % (ramp %) to %',
      r.label, v_on_spec, v_off_spec, v_ring, r.min_players, r.target_players, r.starts_local, v_ramp, r.ends_local;
    -- The ruling can be met at all: its floor is the conversion line inside the window.
    IF NOT (r.min_players <= v_on_spec AND r.min_players > v_off_spec AND r.min_players > v_ring
            AND r.target_players >= r.min_players) THEN
      RAISE EXCEPTION 'prime-time evening: % : the ruled floor % cannot be the conversion line (spec ON %, OFF %, one table %, target %)',
        r.label, r.min_players, v_on_spec, v_off_spec, v_ring, r.target_players;
    END IF;

    -- 1. The empty floor, one minute before the ramp.
    v_where := r.label || ' at ' || (v_ramp - interval '1 minute')::text || ' (empty floor)';
    PERFORM pg_temp.pte_at(r.game_id, v_ramp - interval '1 minute');
    PERFORM pg_temp.pte_expect(v_where, 'prime time active', public.fn_lightning_prime_time_active(r.game_id)::text, 'false');
    v_dem := public.fn_cash_cluster_human_demand(r.game_id);
    PERFORM pg_temp.pte_expect(v_where, 'demand', v_dem ->> 'demand', 'false');
    PERFORM pg_temp.pte_expect(v_where, 'demand.prime_time', v_dem ->> 'prime_time', 'false');
    v_th := public.fn_cash_cluster_lightning_thresholds(r.game_id);
    PERFORM pg_temp.pte_expect(v_where, 'ON line', v_th ->> 'on', v_on_spec::text);
    PERFORM pg_temp.pte_expect(v_where, 'thresholds.prime_time', coalesce(v_th ->> 'prime_time', 'false'), 'false');
    PERFORM pg_temp.pte_expect(v_where, 'needs a ring', public.fn_ca_lightning_pool_needs_ring(r.game_id)::text, 'false');
    IF v_has_targets THEN
      PERFORM pg_temp.pte_expect(v_where, 'listed as a prime-time target',
        EXISTS (SELECT 1 FROM public.fn_lightning_prime_time_targets() t WHERE t.game_id = r.game_id)::text, 'false');
    END IF;
    PERFORM pg_temp.pte_expect(v_where, 'would turn on',
      public.fn_cash_cluster_lightning_state(r.game_id) #>> '{verdict,would_turn_on}', 'false');

    -- 2. The ramp opens.
    v_where := r.label || ' at ' || (v_ramp + interval '30 seconds')::text || ' (ramp)';
    PERFORM pg_temp.pte_at(r.game_id, v_ramp + interval '30 seconds');
    v_state := public.fn_lightning_prime_time_state(r.game_id);
    PERFORM pg_temp.pte_expect(v_where, 'prime time active', v_state ->> 'active', 'true');
    PERFORM pg_temp.pte_expect(v_where, 'in window', v_state ->> 'in_window', 'false');
    v_dem := public.fn_cash_cluster_human_demand(r.game_id);
    PERFORM pg_temp.pte_expect(v_where, 'demand', v_dem ->> 'demand', 'true');
    PERFORM pg_temp.pte_expect(v_where, 'demand.prime_time', v_dem ->> 'prime_time', 'true');
    PERFORM pg_temp.pte_expect(v_where, 'demand.people_present', v_dem ->> 'people_present', 'false');
    v_th := public.fn_cash_cluster_lightning_thresholds(r.game_id);
    PERFORM pg_temp.pte_expect(v_where, 'ON line', v_th ->> 'on', r.min_players::text);
    PERFORM pg_temp.pte_expect(v_where, 'thresholds.prime_time', v_th ->> 'prime_time', 'true');
    PERFORM pg_temp.pte_expect(v_where, 'OFF line', v_th ->> 'off', v_off_spec::text);
    PERFORM pg_temp.pte_expect(v_where, 'needs a ring', public.fn_ca_lightning_pool_needs_ring(r.game_id)::text, 'true');
    PERFORM pg_temp.pte_expect(v_where, 'feeder admissible', public.fn_cash_hourly_feeder_admissible(r.game_id)::text, 'true');
    IF v_has_targets THEN
      PERFORM pg_temp.pte_expect(v_where, 'prime-time target',
        (SELECT t.target_players FROM public.fn_lightning_prime_time_targets() t WHERE t.game_id = r.game_id)::text,
        r.target_players::text);
    END IF;
    RAISE NOTICE 'pte|%|ramp ok: demand with nobody present, ON %, ring needed, feeder admissible', r.label, v_th ->> 'on';

    -- 3. Horses seated table by table, still Must Move.
    v_limit := NULL;
    IF to_regprocedure('public.fn_cash_horse_start_limit()') IS NOT NULL THEN
      EXECUTE 'SELECT public.fn_cash_horse_start_limit()' INTO v_limit;
    END IF;
    FOR v_n IN 1 .. r.target_players + v_ring LOOP
      v_where := format('%s at the ramp, Must Move, %s Horses seated', r.label, v_n);
      PERFORM pg_temp.pte_expect(v_where, 'seated', pg_temp.pte_seat(r.game_id, v_ring)::text, v_n::text);
      PERFORM pg_temp.pte_expect(v_where, 'live eligible', public.fn_cash_cluster_live_eligible(r.game_id)::text, v_n::text);
      v_verdict := public.fn_cash_cluster_lightning_state(r.game_id) -> 'verdict';
      PERFORM pg_temp.pte_expect(v_where, 'would turn on (no person present)', v_verdict ->> 'would_turn_on',
        (v_n >= r.min_players)::text);
      PERFORM pg_temp.pte_expect(v_where, 'needs a ring', public.fn_ca_lightning_pool_needs_ring(r.game_id)::text,
        (v_n < r.target_players + v_ring)::text);
      PERFORM pg_temp.pte_expect(v_where, 'pool full (not a pool yet)', public.fn_ca_horse_lightning_pool_full(r.game_id)::text, 'false');
      IF v_has_unpaced AND v_limit IS NOT NULL THEN
        SELECT t.id INTO v_first FROM public.tables t WHERE t.cluster_id = r.game_id ORDER BY t.name LIMIT 1;
        EXECUTE 'SELECT public.fn_cash_horse_start_unpaced($1)' INTO v_unpaced USING v_first;
        PERFORM pg_temp.pte_expect(v_where, 'the next Horse starts unpaced', v_unpaced::text, (v_n < v_limit)::text);
      END IF;
      IF v_n = r.min_players THEN
        RAISE NOTICE 'pte|%|conversion line reached at % Horses on % tables, nobody present: would_turn_on',
          r.label, v_n, (SELECT count(*) FROM public.tables t WHERE t.cluster_id = r.game_id);
      END IF;
    END LOOP;
    RAISE NOTICE 'pte|%|the ring is needed until % players and not after', r.label, r.target_players + v_ring;

    -- 4. The conversion at the floor; the pool fills to its target.
    PERFORM pg_temp.pte_leave_to(r.game_id, r.min_players);
    UPDATE public.cash_games SET cluster_mode = 'lightning' WHERE id = r.game_id;
    FOR v_n IN r.min_players .. r.target_players LOOP
      IF v_n > r.min_players THEN PERFORM pg_temp.pte_seat(r.game_id, v_ring); END IF;
      v_where := format('%s at the ramp, Lightning, %s players', r.label, v_n);
      PERFORM pg_temp.pte_expect(v_where, 'pool full', public.fn_ca_horse_lightning_pool_full(r.game_id)::text,
        (v_n >= r.target_players)::text);
      PERFORM pg_temp.pte_expect(v_where, 'needs a ring', public.fn_ca_lightning_pool_needs_ring(r.game_id)::text,
        (v_n < r.target_players)::text);
      PERFORM pg_temp.pte_expect(v_where, 'would turn off',
        public.fn_cash_cluster_lightning_state(r.game_id) #>> '{verdict,would_turn_off}', 'false');
    END LOOP;
    RAISE NOTICE 'pte|%|converted at %, pool full at %', r.label, r.min_players, r.target_players;

    -- 5. Inside the window: the floor check.
    v_where := r.label || ' at ' || (r.starts_local + interval '20 minutes')::text || ' (in the window)';
    PERFORM pg_temp.pte_at(r.game_id, r.starts_local + interval '20 minutes');
    PERFORM pg_temp.pte_expect(v_where, 'ON line', public.fn_cash_cluster_lightning_thresholds(r.game_id) ->> 'on', r.min_players::text);
    FOREACH v_n IN ARRAY ARRAY[r.target_players, r.min_players, r.min_players - 1] LOOP
      PERFORM pg_temp.pte_leave_to(r.game_id, v_n);
      v_chk := public.fn_lightning_prime_time_check();
      SELECT e INTO v_entry FROM jsonb_array_elements(v_chk) e WHERE e ->> 'game_id' = r.game_id::text;
      PERFORM pg_temp.pte_expect(v_where || format(', %s players', v_n), 'floor check ok', v_entry ->> 'ok',
        (v_n >= r.min_players)::text);
      PERFORM pg_temp.pte_expect(v_where || format(', %s players', v_n), 'checked players', v_entry ->> 'players', v_n::text);
      IF v_n >= r.min_players AND (v_entry ->> 'live_tables')::integer < 2 THEN
        RAISE EXCEPTION 'prime-time evening: % : % players on % live tables', v_where, v_n, v_entry ->> 'live_tables';
      END IF;
      PERFORM pg_temp.pte_expect(v_where || format(', %s players', v_n), 'check row recorded',
        (SELECT c.ok::text FROM public.cash_lightning_prime_time_checks c WHERE c.game_id = r.game_id ORDER BY c.id DESC LIMIT 1),
        (v_n >= r.min_players)::text);
    END LOOP;
    RAISE NOTICE 'pte|%|in-window floor check ok at % on 2+ tables, not ok at %', r.label, r.min_players, r.min_players - 1;
    -- Step 5 ended at r.min_players - 1; re-seat 1 Horse back to r.min_players
    -- so Step 5d's post-midnight floor check runs at the actual floor.
    PERFORM pg_temp.pte_expect(v_where, 're-seated back to floor',
      pg_temp.pte_seat(r.game_id, v_ring)::text, r.min_players::text);

    -- 5b. The peak (20261219005135): inside peak_starts_local-peak_ends_local
    --     the pool target is peak_target_players, the floor is unchanged.
    IF (to_jsonb(r) ->> 'peak_starts_local') IS NOT NULL THEN
      v_where := r.label || ' at ' || ((to_jsonb(r) ->> 'peak_starts_local')::time + interval '1 minute')::text || ' (the peak)';
      PERFORM pg_temp.pte_at(r.game_id, (to_jsonb(r) ->> 'peak_starts_local')::time + interval '1 minute');
      PERFORM pg_temp.pte_expect(v_where, 'pool target', public.fn_lightning_prime_time_target(r.game_id)::text,
        to_jsonb(r) ->> 'peak_target_players');
      PERFORM pg_temp.pte_expect(v_where, 'ON line', public.fn_cash_cluster_lightning_thresholds(r.game_id) ->> 'on', r.min_players::text);
      RAISE NOTICE 'pte|%|peak from %: pool target %', r.label, to_jsonb(r) ->> 'peak_starts_local', to_jsonb(r) ->> 'peak_target_players';
    END IF;

    -- 5d. Overnight crossing (20261219193500) + Fri/Sat weekend_ends_local (Wave 4):
    --     compute the effective end matching fn_lightning_prime_time_state so the
    --     rehearsal works identically on Fridays, Saturdays, and weekdays.
    v_eff_ends := CASE
      WHEN (to_jsonb(r) ->> 'weekend_ends_local') IS NOT NULL
           AND extract(dow FROM (clock_timestamp() AT TIME ZONE r.tz)::date) IN (5, 6)
      THEN (to_jsonb(r) ->> 'weekend_ends_local')::time
      ELSE r.ends_local
    END;
    IF v_eff_ends < r.starts_local THEN
      v_where := r.label || ' at ' || (v_eff_ends - interval '15 minutes')::text || ' (post-midnight in window)';
      PERFORM pg_temp.pte_at(r.game_id, v_eff_ends - interval '15 minutes');
      v_state := public.fn_lightning_prime_time_state(r.game_id);
      PERFORM pg_temp.pte_expect(v_where, 'prime time active', v_state ->> 'active', 'true');
      PERFORM pg_temp.pte_expect(v_where, 'in window', v_state ->> 'in_window', 'true');
      PERFORM pg_temp.pte_expect(v_where, 'pool target', public.fn_lightning_prime_time_target(r.game_id)::text, r.target_players::text);
      v_chk := public.fn_lightning_prime_time_check();
      SELECT e INTO v_entry FROM jsonb_array_elements(v_chk) e WHERE e ->> 'game_id' = r.game_id::text;
      PERFORM pg_temp.pte_expect(v_where, 'floor check ok at floor', v_entry ->> 'ok', 'true');
      RAISE NOTICE 'pte|%|post-midnight %: active, in_window, floor check ok', r.label, (v_eff_ends - interval '15 minutes')::text;
    END IF;

    -- 5c. The taper (20261219005135): taper_minutes after the window the game
    --     is no longer active (demand, ON line and floor check are back to
    --     normal) but is still listed for the fleet with a target stepping down
    --     from target_players, and its tables stay off the Horse-only cap.
    IF coalesce((to_jsonb(r) ->> 'taper_minutes')::integer, 0) > 0 THEN
      -- Re-check effective end for the taper's own simulated clock day (Fri/Sat overnight).
      PERFORM pg_temp.pte_at(r.game_id, v_eff_ends + interval '30 seconds');
      v_state := public.fn_lightning_prime_time_state(r.game_id);
      IF coalesce((v_state ->> 'ends_local')::time, v_eff_ends) IS DISTINCT FROM v_eff_ends THEN
        v_eff_ends := (v_state ->> 'ends_local')::time;
        PERFORM pg_temp.pte_at(r.game_id, v_eff_ends + interval '30 seconds');
      END IF;
      v_where := r.label || ' at ' || (v_eff_ends + interval '30 seconds')::text || ' (the taper)';
      PERFORM pg_temp.pte_expect(v_where, 'prime time active', public.fn_lightning_prime_time_active(r.game_id)::text, 'false');
      PERFORM pg_temp.pte_expect(v_where, 'pool target', public.fn_lightning_prime_time_target(r.game_id)::text, r.target_players::text);
      PERFORM pg_temp.pte_expect(v_where, 'listed as a prime-time target',
        EXISTS (SELECT 1 FROM public.fn_lightning_prime_time_targets() t WHERE t.game_id = r.game_id)::text, 'true');
      PERFORM pg_temp.pte_expect(v_where, 'ON line', public.fn_cash_cluster_lightning_thresholds(r.game_id) ->> 'on', v_on_spec::text);
      RAISE NOTICE 'pte|%|taper from %: listed, target %, not active', r.label, v_eff_ends, r.target_players;
    END IF;

    -- 6. After the window and its taper: back to normal.
    v_where := r.label || ' at ' || (v_eff_ends + make_interval(mins => coalesce((to_jsonb(r) ->> 'taper_minutes')::integer, 0))
                                     + interval '30 seconds')::text || ' (after the window)';
    PERFORM pg_temp.pte_at(r.game_id, v_eff_ends + make_interval(mins => coalesce((to_jsonb(r) ->> 'taper_minutes')::integer, 0))
                                      + interval '30 seconds');
    v_state := public.fn_lightning_prime_time_state(r.game_id);
    IF coalesce((v_state ->> 'ends_local')::time, v_eff_ends) IS DISTINCT FROM v_eff_ends THEN
      v_eff_ends := (v_state ->> 'ends_local')::time;
      PERFORM pg_temp.pte_at(r.game_id, v_eff_ends + make_interval(mins => coalesce((to_jsonb(r) ->> 'taper_minutes')::integer, 0))
                                        + interval '30 seconds');
    END IF;
    PERFORM pg_temp.pte_expect(v_where, 'prime time active', public.fn_lightning_prime_time_active(r.game_id)::text, 'false');
    v_dem := public.fn_cash_cluster_human_demand(r.game_id);
    PERFORM pg_temp.pte_expect(v_where, 'demand', v_dem ->> 'demand', 'false');
    v_th := public.fn_cash_cluster_lightning_thresholds(r.game_id);
    PERFORM pg_temp.pte_expect(v_where, 'ON line', v_th ->> 'on', v_on_spec::text);
    PERFORM pg_temp.pte_expect(v_where, 'thresholds.prime_time', coalesce(v_th ->> 'prime_time', 'false'), 'false');
    PERFORM pg_temp.pte_expect(v_where, 'needs a ring', public.fn_ca_lightning_pool_needs_ring(r.game_id)::text, 'false');
    PERFORM pg_temp.pte_expect(v_where, 'pool full at the ordinary size (ring x 2)', public.fn_ca_horse_lightning_pool_full(r.game_id)::text, 'true');
    PERFORM pg_temp.pte_expect(v_where, 'would turn off (no demand)',
      public.fn_cash_cluster_lightning_state(r.game_id) #>> '{verdict,would_turn_off}', 'true');
    IF v_has_targets THEN
      PERFORM pg_temp.pte_expect(v_where, 'listed as a prime-time target',
        EXISTS (SELECT 1 FROM public.fn_lightning_prime_time_targets() t WHERE t.game_id = r.game_id)::text, 'false');
    END IF;
    RAISE NOTICE 'pte|%|after %: ON %, no demand, the pool stands down', r.label, v_eff_ends, v_th ->> 'on';

    -- 7. The data rule (#13648): no Lightning game switches on at or below one table.
    BEGIN
      UPDATE public.cash_games
         SET cluster_mode = 'must_move',
             ruleset_snapshot = jsonb_set(ruleset_snapshot, '{lightning}',
               coalesce(ruleset_snapshot -> 'lightning', '{}'::jsonb) || jsonb_build_object('on_threshold', v_ring - 1, 'off_threshold', 2))
       WHERE id = r.game_id;
      RAISE EXCEPTION 'prime-time evening: % : a conversion line of % (below one table) was accepted', r.label, v_ring - 1;
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'pte|%|a conversion line at or below one table is refused (%)', r.label, SQLERRM;
    END;
  END LOOP;
  IF v_rows <> jsonb_array_length(fx -> 'prime_time') THEN
    RAISE EXCEPTION 'prime-time evening: % enabled row(s) played of % captured', v_rows, jsonb_array_length(fx -> 'prime_time');
  END IF;
  RAISE NOTICE 'pte|ALL|% prime-time row(s) played: ramp, conversion at the floor, the pool filled, the in-window check, the return to normal', v_rows;
END $pte$;
