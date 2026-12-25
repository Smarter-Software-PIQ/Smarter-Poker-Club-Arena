-- Exact live production function pre-images captured read-only from kuklfnapbkmacvwxktbh on 2026-12-16.
-- Used exclusively by tests/unit/wave6cDbAuditHardening.pg.test.ts for native PostgreSQL 17 replay.

-- fn_caller_is_engine() (pre-image md5: d9a70f1d932538025e656bfe2b4d091d)
CREATE OR REPLACE FUNCTION public.fn_caller_is_engine()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
  -- The engine and every server-side job authenticate as service_role. A NULL
  -- means there is no PostgREST request context at all - psql, pg_cron, a
  -- migration - which is equally trusted. A browser can never produce NULL:
  -- reaching `authenticated` requires a verified JWT and PostgREST always sets
  -- request.jwt.claims from it.
  --
  -- NOT current_user. Inside a SECURITY DEFINER body current_user is the
  -- function OWNER for the browser and the engine alike, which is what made an
  -- earlier guard on club_members a silent no-op.
  SELECT COALESCE(auth.role(), 'service_role') = 'service_role';
$function$;

-- fn_active_maintenance_release_boundary() (pre-image md5: cfbf54996273ce2c33e29ebb8023520f)
CREATE OR REPLACE FUNCTION public.fn_active_maintenance_release_boundary()
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  c_required_steps CONSTANT text[] := ARRAY[
    'sit_out_at','hold_expires_at','addon_period_ends_at','reversible_until',
    'reveal_deadline_at','rebuy_prompt_until','bomb_pot_next_due_at',
    'cash_stay_last_tick_at','cash_rejoin_expires_at','level_started_at',
    'cluster_break_eligible_since','cluster_move_expires_at',
    'reconnect_presence','reconnect_snapshots'
  ];
  v_request_role text := NULLIF(btrim(COALESCE(auth.role(), '')), '');
  v_trusted_database_actor boolean;
  v_release_target timestamptz;
  v_now timestamptz;
BEGIN
  -- supabase_auth_admin added 2026-09-10: it is GoTrue's own database role
  -- (the signup triggers run as it), never a browser. Without it every signup
  -- wallet trigger raised 42501 here (signup_errors id 9318).
  SELECT session_user IN ('postgres', 'supabase_admin', 'service_role', 'supabase_auth_admin')
         OR COALESCE(r.rolsuper, false)
         -- Supabase CLI session roles may SET ROLE postgres. Trust that
         -- catalog privilege, never a login-name prefix or a JWT workaround.
         OR pg_catalog.pg_has_role(session_user, 'postgres', 'SET')
    INTO v_trusted_database_actor
    FROM (SELECT session_user AS role_name) s
    LEFT JOIN pg_catalog.pg_roles r ON r.rolname = s.role_name;

  IF v_request_role IS NOT NULL
     AND v_request_role NOT IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'MAINTENANCE_RELEASE_CERTIFICATE_CALLER_REFUSED'
      USING ERRCODE = '42501';
  END IF;
  IF v_request_role IS NULL AND NOT COALESCE(v_trusted_database_actor, false) THEN
    RAISE EXCEPTION 'MAINTENANCE_RELEASE_CERTIFICATE_CALLER_REQUIRED'
      USING ERRCODE = '42501';
  END IF;

  -- PERF (2026-09-10, swarm A): OFFSET 0 is an optimisation fence. Without it
  -- the planner evaluated `shifted ?& c_required_steps` first on every row of
  -- engine_maintenance_thaws (167 rows, 0 of them contract_version 3) on every
  -- money write that reaches fn_platform_frozen: 229 us -> 32 us per call.
  -- Same four quals, same max(); the jsonb quals now only see rows that already
  -- passed contract_version = 3 AND release_target_at > clock_timestamp().
  -- PERF (2026-12-15, Wave 3C): bind clock_timestamp() into v_now so Postgres
  -- uses Index Cond (release_target_at > $1) on idx_engine_maintenance_thaws_release_target
  -- instead of evaluating volatile clock_timestamp() as a Filter across every v3 row.
  v_now := clock_timestamp();
  SELECT max(t.release_target_at) INTO v_release_target
    FROM (SELECT t.release_target_at, t.shifted
            FROM public.engine_maintenance_thaws t
           WHERE t.contract_version = 3
             AND t.release_target_at > v_now
          OFFSET 0) t
   WHERE COALESCE((t.shifted->>'complete')::boolean, false)
     AND t.shifted ?& c_required_steps;
  RETURN v_release_target;
END;
$function$;

-- fn_horse_diamond_spins(uuid,text,jsonb) (pre-image md5: 1990b9ed604cf7779f53f8ccba2ee849)
CREATE OR REPLACE FUNCTION public.fn_horse_diamond_spins(p_horse_id uuid, p_action text, p_args jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  a jsonb := COALESCE(p_args, '{}'::jsonb);
  v_prior_claims text := current_setting('request.jwt.claims', true);
  v_prior_sub text := current_setting('request.jwt.claim.sub', true);
  v_prior_role text := current_setting('request.jwt.claim.role', true);
  v_result jsonb;
BEGIN
  -- 1. THE ENGINE'S DOOR. service_role (or no request context at all) only.
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_horse_diamond_spins is the engine''s door' USING ERRCODE = '42501';
  END IF;

  -- 2. A HORSE, AND ONLY A HORSE. This door never plays as a person.
  IF p_horse_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.profiles p WHERE p.id = p_horse_id AND p.is_horse IS TRUE) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only A Horse Spins Through This Door');
  END IF;

  IF p_action IS NULL OR p_action NOT IN (
       'wheel_state', 'wheel_commit', 'wheel_spin',
       'game_commit', 'bonus_state', 'bonus_start',
       'choice_state', 'choice_act',
       'crash_cashout', 'crash_settle',
       'cards_pick') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Unknown Diamond Spins Action');
  END IF;

  -- 3. THE HORSE IS THE CALLER FOR THIS ONE CALL, exactly as PostgREST names a
  --    signed-in player. Transaction-local, and restored below.
  PERFORM set_config('request.jwt.claims',
                     jsonb_build_object('sub', p_horse_id)::text, true);
  PERFORM set_config('request.jwt.claim.sub', p_horse_id::text, true);
  PERFORM set_config('request.jwt.claim.role', '', true);

  -- 4. THE PERSON'S OWN FUNCTION, WITH THE ARGUMENTS THE PAGE SENDS.
  CASE p_action
    WHEN 'wheel_state' THEN
      v_result := public.fn_wheel_state_v2(
        (a->>'club_id')::uuid, COALESCE((a->>'entry_diamonds')::bigint, 100));
    WHEN 'wheel_commit' THEN
      v_result := public.fn_wheel_commit();
    WHEN 'wheel_spin' THEN
      v_result := public.fn_wheel_spin_v6(
        (a->>'club_id')::uuid, (a->>'commit_id')::uuid, a->>'client_seed',
        (a->>'entry_diamonds')::bigint, COALESCE(a->>'mode', 'paid'),
        (a->>'bonus_ticket_id')::uuid);
    WHEN 'game_commit' THEN
      v_result := public.fn_diamond_game_commit(a->>'game');
    WHEN 'bonus_state' THEN
      v_result := public.fn_wheel_bonus_state(
        (a->>'club_id')::uuid, a->>'game', COALESCE((a->>'double')::boolean, false),
        a->>'mode', (a->>'award_id')::uuid);
    WHEN 'bonus_start' THEN
      v_result := public.fn_wheel_bonus_start(
        (a->>'award_id')::uuid, (a->>'commit_id')::uuid, a->>'client_seed',
        COALESCE((a->>'double')::boolean, false), a->>'mode',
        (a->>'denom')::bigint, (a->>'table_version')::integer,
        (a->>'auto_cashout_cents')::integer, (a->>'max_steps')::integer);
    WHEN 'choice_state' THEN
      v_result := public.fn_choice_state(
        (a->>'club_id')::uuid, a->>'game', a->>'mode', (a->>'bet')::integer);
    WHEN 'choice_act' THEN
      v_result := public.fn_choice_act(
        (a->>'round_id')::uuid, a->>'action', (a->>'cell')::integer,
        (a->>'expected_step')::integer);
    WHEN 'crash_cashout' THEN
      v_result := public.fn_crash_cashout(
        (a->>'round_id')::uuid, (a->>'multiplier_cents')::integer);
    WHEN 'crash_settle' THEN
      v_result := public.fn_crash_settle(
        (a->>'round_id')::uuid, COALESCE((a->>'cashout')::boolean, false));
    WHEN 'cards_pick' THEN
      v_result := public.fn_wheel_diamond_cards_pick(
        (a->>'award_id')::uuid, (a->>'card')::smallint);
  END CASE;

  -- The engine's own identity comes back before anything else runs in its
  -- transaction. An exception above aborts the call, and the transaction-local
  -- claims go with it.
  PERFORM set_config('request.jwt.claims', COALESCE(v_prior_claims, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_prior_sub, ''), true);
  PERFORM set_config('request.jwt.claim.role', COALESCE(v_prior_role, ''), true);

  RETURN v_result;
END $function$;

-- fn_caller_session_is_live() (pre-image md5: 23ffeea99f9d9e76102ecbf6185222c0)
CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_claims jsonb;
  v_sid    uuid;
BEGIN
  IF public.fn_caller_is_engine() THEN
    RETURN true;
  END IF;

  -- Malformed or absent claims are not a crash, they are a refusal.
  BEGIN
    v_claims := current_setting('request.jwt.claims', true)::jsonb;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;

  IF v_claims IS NULL THEN
    RETURN false;
  END IF;

  BEGIN
    v_sid := (v_claims ->> 'session_id')::uuid;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;

  IF v_sid IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM auth.sessions s
     WHERE s.id = v_sid
       AND (s.not_after IS NULL OR s.not_after > now())
  );
END;
$function$;

-- ca_roll_hand_stats_forward() (pre-image md5: 3ef21209aa82894251c48f979ce071ab)
CREATE OR REPLACE FUNCTION public.ca_roll_hand_stats_forward()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '4min'
AS $function$
DECLARE
  v_ceil timestamptz;
  v_start timestamptz;
  v_now timestamptz := least(now() - interval '5 minutes', coalesce((SELECT min(a.xact_start) FROM pg_catalog.pg_stat_activity a WHERE a.datname = current_database() AND a.backend_type = 'client backend' AND a.pid <> pg_backend_pid() AND a.xact_start IS NOT NULL), now()));
  v_deadline timestamptz := clock_timestamp() + interval '25 seconds';
  v_last_hand_at timestamptz;
  v_end timestamptz;
  v_hands int;
  v_total int := 0;
  v_over uuid[];
  v_chunk constant int := 2000;
  v_max_chunks constant int := 4;
  v_i int := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('ca_hand_player_stat_background')) THEN
    RETURN 0;
  END IF;

  SELECT rolled_ceil INTO v_ceil
  FROM public.ca_hand_player_stat_state
  WHERE id
  FOR UPDATE;

  IF v_ceil IS NULL OR v_ceil >= v_now THEN RETURN 0; END IF;
  v_start := v_ceil;

  WHILE v_i < v_max_chunks AND clock_timestamp() < v_deadline AND v_ceil < v_now LOOP
    v_i := v_i + 1;

    SELECT max(created_at) INTO v_last_hand_at
    FROM (
      SELECT created_at
      FROM public.hand_history
      WHERE created_at >= v_ceil AND created_at < v_now
      ORDER BY created_at, id
      LIMIT v_chunk
    ) bounded;

    IF v_last_hand_at IS NULL THEN
      v_ceil := v_now;
      EXIT;
    END IF;

    v_end := least(v_now, v_last_hand_at + interval '1 microsecond');

    SELECT count(*) INTO v_hands
    FROM public.hand_history
    WHERE created_at >= v_ceil AND created_at < v_end;

    INSERT INTO public.ca_hand_player_stat (
      user_id, hand_id, created_at, is_cash, tournament_id, game_variant,
      big_blind, small_blind, n_players, seat_position, my_blind, won_amt, is_winner,
      invested_actions, aggro_cnt, call_cnt, vpip, pfr, folded, three_bet,
      three_bet_opp, faced_three_bet, folded_to_three_bet, cbet_opp, cbet_made,
      showdown, hand_secs, profit)
    SELECT
      f.user_id, f.hand_id, f.created_at, f.is_cash, f.tournament_id, f.game_variant,
      f.big_blind, f.small_blind, f.n_players, f.seat_position, f.my_blind, f.won_amt, f.is_winner,
      f.invested_actions, f.aggro_cnt, f.call_cnt, f.vpip, f.pfr, f.folded, f.three_bet,
      f.three_bet_opp, f.faced_three_bet, f.folded_to_three_bet, f.cbet_opp, f.cbet_made,
      f.showdown, f.hand_secs, f.profit
    FROM public.ca_hand_player_facts(v_ceil, v_end) f
    WHERE NOT EXISTS (SELECT 1 FROM public.ca_hand_fact_revisions r WHERE r.hand_id = f.hand_id AND r.user_id = f.user_id)
    ORDER BY f.user_id, f.hand_id
    ON CONFLICT (user_id, hand_id) DO NOTHING;

    v_total := v_total + coalesce(v_hands, 0);
    v_ceil := v_end;
  END LOOP;

  -- Retention (1,000 rows per player), for every player with a row in the
  -- window this run covered, whoever wrote it.
  SELECT array_agg(user_id) INTO v_over
  FROM (
    SELECT user_id
    FROM public.ca_hand_player_stat
    WHERE user_id IN (SELECT DISTINCT user_id FROM public.ca_hand_player_stat
                      WHERE created_at >= v_start AND created_at < v_ceil)
    GROUP BY user_id
    HAVING count(*) > 1000
  ) o;

  IF v_over IS NOT NULL THEN
    DELETE FROM public.ca_hand_player_stat s
    USING (
      SELECT user_id, hand_id,
             row_number() OVER (PARTITION BY user_id, asset ORDER BY created_at DESC) AS rn
      FROM public.ca_hand_player_stat
      WHERE user_id = ANY(v_over)
    ) r
    WHERE r.rn > 1000 AND s.user_id = r.user_id AND s.hand_id = r.hand_id;
  END IF;

  UPDATE public.ca_hand_player_stat_state
  SET rolled_ceil = greatest(coalesce(rolled_ceil, v_ceil), v_ceil), updated_at = now()
  WHERE id;

  RETURN v_total;
END;
$function$;

-- fn_ca_table_stall_watch_tick(bigint) (pre-image md5: b9ea228e49fbe79328565997eb3a4d3f)
CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_watch_tick(p_threshold_ms bigint DEFAULT 60000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_now timestamptz := clock_timestamp(); v_status integer; v_body text;
BEGIN
  IF public.fn_platform_frozen() AND (
    EXISTS (
      SELECT 1 FROM public.engine_maintenance_break b
      WHERE b.enforce_freeze AND b.phase='counting_down'
        AND b.break_started_at <= clock_timestamp()
        AND b.break_ends_at > clock_timestamp()
        AND b.break_ends_at > b.break_started_at
        AND b.break_ends_at <= b.break_started_at + interval '12 minutes'
    ) OR EXISTS (
      SELECT 1 FROM public.engine_maintenance_thaws t
      WHERE t.contract_version = 3
        AND COALESCE((t.shifted->>'complete')::boolean, false)
        AND t.freeze_started_at IS NOT NULL
        AND t.freeze_started_at <= v_now
        AND t.release_target_at > v_now
        AND t.release_target_at > t.freeze_started_at
        AND t.release_target_at <= t.freeze_started_at + interval '12 minutes'
    )
  ) THEN
    RETURN jsonb_build_object('skipped','bounded_maintenance_freeze');
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('ca-table-stall-watch')) THEN RETURN jsonb_build_object('skipped', 'overlap'); END IF;
  BEGIN
    PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '5000');
    SELECT h.status, h.content INTO v_status, v_body FROM extensions.http_get('https://engine.smarter.poker/metrics') h;
  EXCEPTION WHEN OTHERS THEN
    RETURN public.fn_ca_table_stall_watch_failed(v_now, SQLERRM, NULL);
  END;
  IF v_status IS DISTINCT FROM 200 THEN
    RETURN public.fn_ca_table_stall_watch_failed(v_now, 'metrics returned HTTP ' || COALESCE(v_status::text, 'none'), v_status);
  END IF;
  v_now := clock_timestamp();
  IF public.fn_platform_frozen() AND (
    EXISTS (
      SELECT 1 FROM public.engine_maintenance_break b
      WHERE b.enforce_freeze AND b.phase='counting_down'
        AND b.break_started_at <= clock_timestamp()
        AND b.break_ends_at > clock_timestamp()
        AND b.break_ends_at > b.break_started_at
        AND b.break_ends_at <= b.break_started_at + interval '12 minutes'
    ) OR EXISTS (
      SELECT 1 FROM public.engine_maintenance_thaws t
      WHERE t.contract_version = 3
        AND COALESCE((t.shifted->>'complete')::boolean, false)
        AND t.freeze_started_at IS NOT NULL
        AND t.freeze_started_at <= v_now
        AND t.release_target_at > v_now
        AND t.release_target_at > t.freeze_started_at
        AND t.release_target_at <= t.freeze_started_at + interval '12 minutes'
    )
  ) THEN
    RETURN jsonb_build_object('skipped','bounded_maintenance_freeze');
  END IF;
  v_now := clock_timestamp();
  RETURN public.fn_ca_table_stall_watch_ingest(v_body, v_now, p_threshold_ms);
END;
$function$;

-- fn_crash_cashout(uuid,integer) (live md5: 477fc85c3ee4d3e141e33f3bb66eed75)
CREATE OR REPLACE FUNCTION public.fn_crash_cashout(p_round_id uuid, p_multiplier_cents integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user uuid := auth.uid();
  r public.crash_rounds;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Sign In To Play');
  END IF;
  IF p_multiplier_cents IS NULL OR p_multiplier_cents < 101 THEN
    RETURN jsonb_build_object('ok',false,'error','Cash Out Starts At 1.01x');
  END IF;
  SELECT * INTO r FROM public.crash_rounds WHERE id = p_round_id;
  IF r.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Round Could Not Be Found');
  END IF;
  IF r.user_id <> v_user AND COALESCE(auth.role(), '') <> 'service_role' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Round Belongs To Another Player');
  END IF;
  IF r.status <> 'open' THEN
    RETURN public.fn_crash_round_result(r);
  END IF;
  IF r.payout_version >= 5 AND p_multiplier_cents < 126 THEN
    RETURN jsonb_build_object('ok',false,'error','Cash Out Starts At 1.26x');
  END IF;
  IF r.payout_version >= 4 AND p_multiplier_cents < 111 THEN
    RETURN jsonb_build_object('ok',false,'error','Cash Out Starts At 1.11x');
  END IF;
  IF public.fn_platform_frozen() THEN
    -- The clock is frozen with the platform: the round waits, nothing is decided.
    RETURN public.fn_crash_round_result(r) || jsonb_build_object('frozen', true);
  END IF;
  -- The host lock serialises settlement with new rounds on the same pool.
  PERFORM 1 FROM public.diamond_game_configs WHERE host_id = r.host_id AND game = 'crash' FOR UPDATE;
  SELECT * INTO r FROM public.crash_rounds WHERE id = p_round_id FOR UPDATE;
  r := public.fn_crash_decide(r, true, 'player', p_multiplier_cents);
  RETURN public.fn_crash_round_result(r);
END $function$;
