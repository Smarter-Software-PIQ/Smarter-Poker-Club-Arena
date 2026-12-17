CREATE OR REPLACE FUNCTION smarter_private.commander_test_week_tick()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := now();
  v_today_et text := to_char(now() AT TIME ZONE 'America/New_York', 'YYYY-MM-DD');
  v_venue integer;
  v_cur_bdate text;
  v_cashier_staff_id uuid;
  v_t record;
  v_old record;
  v_entry_count integer;
  v_needed integer;
  v_free_tables integer;
  v_tbl_ids uuid[];
  v_tbl_nums integer[];
  v_e record;
  v_idx integer;
  v_t_idx integer;
  v_seat_num integer;
  v_dealer_id uuid;
  v_t1_count integer;
  v_t2_count integer;
  v_opened integer := 0;
  v_started integer := 0;
  v_completed integer := 0;
  v_added_entries integer := 0;
  v_refreshed_games integer := 0;
BEGIN
  -- Strict self-expiring safety window: auto-stops after Saturday Dec 19, 2026 10 PM ET cycle completes
  IF v_now > TIMESTAMPTZ '2026-12-20 06:00:00+00' THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'test_week_ended');
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtext('commander-test-week-tick')) THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'locked');
  END IF;

  FOREACH v_venue IN ARRAY ARRAY[1996, 3710] LOOP
    -- 1. Keep Open Day business_date current in venue timezone (America/New_York)
    SELECT desk_customization->'tc_config'->'last_open_day'->>'business_date'
      INTO v_cur_bdate
      FROM public.commander_venue_settings
     WHERE venue_id = v_venue;

    IF v_cur_bdate IS DISTINCT FROM v_today_et THEN
      PERFORM public.fn_commander_open_day(
        v_venue,
        jsonb_build_object(
          'business_date', v_today_et,
          'opened_at', to_char((v_now - interval '1 minute') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
          'opened_by', '47965354-0e56-43ef-931c-ddaab82af765',
          'opened_by_name', CASE WHEN v_venue = 1996 THEN 'DAN BEKAVAC' ELSE 'Daniel Bekavac' END,
          'opening_bank', 1000,
          'operation_id', gen_random_uuid()::text,
          'verified_staff', true,
          'verified_promos', true,
          'verified_devices', true,
          'notes', 'Commander test week daily auto-open'
        ),
        '47965354-0e56-43ef-931c-ddaab82af765'::uuid
      );
    END IF;

    -- 2. Keep the 3 live cash games fresh for /api/games/live (24h LIVE_FRESH_MS window)
    UPDATE public.commander_games
       SET created_at = v_now
     WHERE venue_id = v_venue
       AND status = 'running'
       AND settings->>'test_batch' = 'commander-test-week-20261210'
       AND created_at < v_now - interval '18 hours';
    v_refreshed_games := v_refreshed_games + FOUND::integer;

    SELECT id INTO v_cashier_staff_id
      FROM public.commander_staff
     WHERE venue_id = v_venue AND is_active = true
     ORDER BY CASE role WHEN 'cashier' THEN 1 WHEN 'manager' THEN 2 ELSE 3 END
     LIMIT 1;

    -- 3. Auto-open registration & ensure >= 16 players registered for tournaments starting within 65 min
    FOR v_t IN
      SELECT * FROM public.commander_tournaments
       WHERE venue_id = v_venue
         AND status = 'scheduled'
         AND settings->>'test_batch' = 'commander-test-week-20261210'
         AND settings->>'auto_schedule' = 'true'
         AND scheduled_start <= v_now + interval '65 minutes'
         AND scheduled_start > v_now
       ORDER BY scheduled_start
    LOOP
      UPDATE public.commander_tournaments
         SET status = 'registration',
             registration_opens = COALESCE(registration_opens, v_now),
             late_reg_open = true,
             updated_at = v_now
       WHERE id = v_t.id;
      v_opened := v_opened + 1;

      SELECT count(*) INTO v_entry_count
        FROM public.commander_tournament_entries
       WHERE tournament_id = v_t.id
         AND status IN ('registered', 'seated', 'active');

      v_needed := GREATEST(0, 16 - v_entry_count);
      IF v_needed > 0 THEN
        INSERT INTO public.commander_tournament_entries (
          tournament_id, player_id, player_name, registration_method,
          status, current_chips, payment_method, cashier_staff_id, metadata
        )
        SELECT
          v_t.id,
          m.user_id,
          trim(concat_ws(' ', m.first_name, m.last_name)),
          'app',
          'registered',
          v_t.starting_chips,
          'cash',
          v_cashier_staff_id,
          jsonb_build_object('member_id', m.id, 'test_batch', 'commander-test-week-20261210', 'auto_registered', true)
        FROM public.commander_members m
        WHERE m.venue_id = v_venue
          AND m.membership_status = 'active'
          AND m.member_type = 'player'
          AND NOT EXISTS (
            SELECT 1 FROM public.commander_table_sessions s
             WHERE s.venue_id = v_venue AND s.member_id = m.id AND s.status IN ('active', 'paused', 'meal_break')
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.commander_tournament_entries e
             WHERE e.tournament_id = v_t.id
               AND e.status NOT IN ('cancelled', 'eliminated')
               AND (e.player_id = m.user_id OR e.metadata->>'member_id' = m.id::text)
          )
        ORDER BY m.member_number
        LIMIT v_needed;
        GET DIAGNOSTICS v_idx = ROW_COUNT;
        v_added_entries := v_added_entries + v_idx;
      END IF;
    END LOOP;

    -- 4. Auto-start any due auto-schedule tournament (scheduled_start <= now)
    FOR v_t IN
      SELECT * FROM public.commander_tournaments
       WHERE venue_id = v_venue
         AND status IN ('scheduled', 'registration')
         AND settings->>'test_batch' = 'commander-test-week-20261210'
         AND settings->>'auto_schedule' = 'true'
         AND scheduled_start <= v_now
       ORDER BY scheduled_start
       LIMIT 1
    LOOP
      -- Complete any running auto-schedule tournament that has run >= 95 min, OR free tables if < 2 available
      SELECT count(*) INTO v_free_tables
        FROM public.commander_tables
       WHERE venue_id = v_venue
         AND table_number >= 4
         AND mode <> 'cash'
         AND tournament_id IS NULL
         AND status = 'available';

      FOR v_old IN
        SELECT * FROM public.commander_tournaments
         WHERE venue_id = v_venue
           AND status IN ('running', 'paused', 'final_table')
           AND settings->>'test_batch' = 'commander-test-week-20261210'
           AND settings->>'auto_schedule' = 'true'
           AND (
             actual_start <= v_now - interval '95 minutes'
             OR v_free_tables < 2
           )
         ORDER BY actual_start NULLS FIRST
      LOOP
        -- Close remaining entries cleanly (award 1st place to first active entry, eliminate rest)
        WITH ranked AS (
          SELECT id, row_number() OVER (ORDER BY COALESCE(current_chips, 0) DESC, id) AS rn
            FROM public.commander_tournament_entries
           WHERE tournament_id = v_old.id
             AND status IN ('registered', 'seated', 'active')
        )
        UPDATE public.commander_tournament_entries e
           SET status = CASE WHEN r.rn = 1 THEN 'winner' ELSE 'eliminated' END,
               finish_position = r.rn,
               eliminated_at = CASE WHEN r.rn = 1 THEN NULL ELSE v_now END,
               table_number = NULL,
               seat_number = NULL
          FROM ranked r
         WHERE e.id = r.id;

        -- Release tournament tables & their dealers back to available
        WITH released_tables AS (
          UPDATE public.commander_tables
             SET tournament_id = NULL,
                 mode = 'inactive',
                 table_purpose = NULL,
                 status = 'available',
                 game_type = NULL,
                 stakes = NULL,
                 assigned_at = NULL,
                 occupied_seats = 0,
                 player_count = 0
           WHERE venue_id = v_venue
             AND tournament_id = v_old.id
           RETURNING id
        ), ended_rot AS (
          UPDATE public.commander_dealer_rotations
             SET ended_at = v_now
           WHERE venue_id = v_venue
             AND ended_at IS NULL
             AND table_id IN (SELECT id FROM released_tables)
           RETURNING dealer_id
        )
        UPDATE public.commander_dealers
           SET current_status = 'available', break_started_at = NULL
         WHERE venue_id = v_venue
           AND id IN (SELECT dealer_id FROM ended_rot);

        UPDATE public.commander_tournaments
           SET status = 'completed',
               ended_at = v_now,
               late_reg_open = false,
               tables_remaining = 0,
               settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{clock_state}', 'null'::jsonb),
               updated_at = v_now
         WHERE id = v_old.id;

        v_completed := v_completed + 1;

        SELECT count(*) INTO v_free_tables
          FROM public.commander_tables
         WHERE venue_id = v_venue
           AND table_number >= 4
           AND mode <> 'cash'
           AND tournament_id IS NULL
           AND status = 'available';
      END LOOP;

      -- Ensure >= 16 registered entries before seat draw
      SELECT count(*) INTO v_entry_count
        FROM public.commander_tournament_entries
       WHERE tournament_id = v_t.id
         AND status IN ('registered', 'seated', 'active');

      v_needed := GREATEST(0, 16 - v_entry_count);
      IF v_needed > 0 THEN
        INSERT INTO public.commander_tournament_entries (
          tournament_id, player_id, player_name, registration_method,
          status, current_chips, payment_method, cashier_staff_id, metadata
        )
        SELECT
          v_t.id,
          m.user_id,
          trim(concat_ws(' ', m.first_name, m.last_name)),
          'app',
          'registered',
          v_t.starting_chips,
          'cash',
          v_cashier_staff_id,
          jsonb_build_object('member_id', m.id, 'test_batch', 'commander-test-week-20261210', 'auto_registered', true)
        FROM public.commander_members m
        WHERE m.venue_id = v_venue
          AND m.membership_status = 'active'
          AND m.member_type = 'player'
          AND NOT EXISTS (
            SELECT 1 FROM public.commander_table_sessions s
             WHERE s.venue_id = v_venue AND s.member_id = m.id AND s.status IN ('active', 'paused', 'meal_break')
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.commander_tournament_entries e
             WHERE e.tournament_id = v_t.id
               AND e.status NOT IN ('cancelled', 'eliminated')
               AND (e.player_id = m.user_id OR e.metadata->>'member_id' = m.id::text)
          )
        ORDER BY m.member_number
        LIMIT v_needed;
        GET DIAGNOSTICS v_idx = ROW_COUNT;
        v_added_entries := v_added_entries + v_idx;
      END IF;

      -- Claim 2 available non-cash tables (table_number >= 4)
      SELECT array_agg(id ORDER BY table_number), array_agg(table_number ORDER BY table_number)
        INTO v_tbl_ids, v_tbl_nums
        FROM (
          SELECT id, table_number
            FROM public.commander_tables
           WHERE venue_id = v_venue
             AND table_number >= 4
             AND mode <> 'cash'
             AND tournament_id IS NULL
             AND status = 'available'
           ORDER BY table_number
           LIMIT 2
        ) sub;

      IF array_length(v_tbl_ids, 1) >= 1 THEN
        UPDATE public.commander_tables
           SET tournament_id = v_t.id,
               mode = 'tournament',
               table_purpose = 'tournament',
               status = 'in_use',
               game_type = 'nlh',
               stakes = 'Tournament',
               assigned_at = v_now
         WHERE id = ANY(v_tbl_ids);

        -- Seat all unseated registered entries evenly across the assigned tables
        v_idx := 0;
        v_t1_count := 0;
        v_t2_count := 0;
        FOR v_e IN
          SELECT id FROM public.commander_tournament_entries
           WHERE tournament_id = v_t.id
             AND status IN ('registered', 'seated', 'active')
             AND (table_number IS NULL OR seat_number IS NULL)
           ORDER BY created_at, id
        LOOP
          v_idx := v_idx + 1;
          IF array_length(v_tbl_nums, 1) >= 2 THEN
            v_t_idx := CASE WHEN v_idx % 2 = 1 THEN 1 ELSE 2 END;
            v_seat_num := ((v_idx - 1) / 2) + 1;
          ELSE
            v_t_idx := 1;
            v_seat_num := v_idx;
          END IF;

          IF v_seat_num <= 9 THEN
            UPDATE public.commander_tournament_entries
               SET table_number = v_tbl_nums[v_t_idx],
                   seat_number = v_seat_num,
                   status = 'active',
                   current_chips = COALESCE(NULLIF(current_chips, 0), v_t.starting_chips),
                   last_chip_count_at = v_now
             WHERE id = v_e.id;

            IF v_t_idx = 1 THEN v_t1_count := v_t1_count + 1; ELSE v_t2_count := v_t2_count + 1; END IF;
          END IF;
        END LOOP;

        UPDATE public.commander_tables SET occupied_seats = v_t1_count, player_count = v_t1_count WHERE id = v_tbl_ids[1];
        IF array_length(v_tbl_ids, 1) >= 2 THEN
          UPDATE public.commander_tables SET occupied_seats = v_t2_count, player_count = v_t2_count WHERE id = v_tbl_ids[2];
        END IF;

        -- Assign available dealers to each claimed tournament table
        FOR v_t_idx IN 1..array_length(v_tbl_ids, 1) LOOP
          IF NOT EXISTS (
            SELECT 1 FROM public.commander_dealer_rotations
             WHERE venue_id = v_venue AND table_id = v_tbl_ids[v_t_idx] AND ended_at IS NULL
          ) THEN
            SELECT id INTO v_dealer_id
              FROM public.commander_dealers
             WHERE venue_id = v_venue AND is_active = true AND current_status = 'available'
             ORDER BY employee_id, name
             LIMIT 1;

            IF v_dealer_id IS NOT NULL THEN
              PERFORM public.commander_floor_dealer(
                v_venue,
                gen_random_uuid(),
                jsonb_build_object('action', 'assign', 'dealer_id', v_dealer_id, 'table_id', v_tbl_ids[v_t_idx])
              );
            END IF;
          END IF;
        END LOOP;

        -- Start tournament clock atomically
        UPDATE public.commander_tournaments
           SET status = 'running',
               actual_start = v_now,
               current_level = 0,
               late_reg_open = true,
               tables_remaining = array_length(v_tbl_ids, 1),
               settings = jsonb_set(
                 COALESCE(settings, '{}'::jsonb),
                 '{clock_state}',
                 jsonb_build_object(
                   'isRunning', true,
                   'levelStartedAt', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                   'pausedAt', NULL,
                   'pausedDuration', 0,
                   'on_break', false,
                   'break_started_at', NULL
                 )
               ),
               updated_at = v_now
         WHERE id = v_t.id;

        v_started := v_started + 1;
      END IF;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'ran_at', v_now,
    'opened_registration', v_opened,
    'started', v_started,
    'completed', v_completed,
    'added_entries', v_added_entries,
    'refreshed_games', v_refreshed_games
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.commander_test_week_tick() FROM PUBLIC;
REVOKE ALL ON FUNCTION smarter_private.commander_test_week_tick() FROM anon;
REVOKE ALL ON FUNCTION smarter_private.commander_test_week_tick() FROM authenticated;

-- Schedule pg_cron job (idempotent: unschedule if already present, then schedule every 2 minutes)
DO $$
DECLARE
  v_existing bigint;
BEGIN
  SELECT jobid INTO v_existing FROM cron.job WHERE jobname = 'commander-test-week-auto-runner';
  IF v_existing IS NOT NULL THEN
    PERFORM cron.unschedule(v_existing);
  END IF;
  PERFORM cron.schedule(
    'commander-test-week-auto-runner',
    '*/2 * * * *',
    'SELECT smarter_private.commander_test_week_tick();'
  );
END $$;