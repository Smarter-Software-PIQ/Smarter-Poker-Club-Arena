-- @probe-for: public.fn_cash_session_open, public.fn_cash_session_close
-- @replaces-md5: public.fn_cash_session_open(uuid,uuid,numeric)=0004520685a2659931fcac8e8c86bd87
-- @replaces-md5: public.fn_cash_session_close(uuid,uuid,numeric,text)=eda7d2b00a6ef370a58077a9d492b61e
-- @live-proof: (SELECT position('s.cluster_id = v_t.cluster_id' IN pg_get_functiondef('public.fn_cash_session_open(uuid,uuid,numeric)'::regprocedure))>0 AND position('pg_advisory_xact_lock' IN pg_get_functiondef('public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure))>0 AND position('v_prior_left_at' IN pg_get_functiondef('public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure))>0 AND NOT has_function_privilege('anon','public.fn_cash_session_open(uuid,uuid,numeric)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_cash_session_open(uuid,uuid,numeric)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_cash_session_close(uuid,uuid,numeric,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_cash_session_close(uuid,uuid,numeric,text)','EXECUTE') AND position('v_bar_window constant integer := 3600000' IN pg_get_functiondef('public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure))>0)
-- 20261231092341_a_cash_session_keeps_its_start_basis_inside_one_game.sql
--
-- Landed 2026-12-31 from #12567; both production bodies are still the ones it was
-- written against.
--
-- Sibling hardening for cash sessions and rejoin floors:
-- 1. fn_cash_session_open: match prior closed session start_basis by game scope
--    (cluster_id when clustered, or standalone table_id) instead of club+variant+stakes,
--    matching 20261118071741 so leaving a Classic game does not carry start_basis into
--    a Lightning game at the same stakes.
-- 2. fn_cash_session_close: take a per-(player_id, game_scope) transaction advisory lock
--    before reading/writing cash_rejoin_constraints so concurrent cash-outs can never
--    race into creating duplicate unexpired rows.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $$
DECLARE
  v_open_md5 text;
  v_close_md5 text;
BEGIN
  IF to_regprocedure('public.fn_cash_session_open(uuid,uuid,numeric)') IS NULL THEN
    RAISE EXCEPTION 'cash_session_open_missing';
  END IF;
  IF to_regprocedure('public.fn_cash_session_close(uuid,uuid,numeric,text)') IS NULL THEN
    RAISE EXCEPTION 'cash_session_close_missing';
  END IF;
  SELECT md5(pg_get_functiondef('public.fn_cash_session_open(uuid,uuid,numeric)'::regprocedure)) INTO v_open_md5;
  SELECT md5(pg_get_functiondef('public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure)) INTO v_close_md5;
  IF current_user IN ('postgres', 'supabase_admin') THEN
    IF v_open_md5 <> '0004520685a2659931fcac8e8c86bd87' THEN
      RAISE EXCEPTION 'cash_session_open_preimage_refused: %', v_open_md5;
    END IF;
    IF v_close_md5 <> 'eda7d2b00a6ef370a58077a9d492b61e' THEN
      RAISE EXCEPTION 'cash_session_close_preimage_refused: %', v_close_md5;
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.fn_cash_session_open(p_user_id uuid, p_table_id uuid, p_buy_in numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_t record; v_id uuid; v_stay integer := 600000; v_rejoin integer := 7200000; v_snap jsonb;
  v_prev record; v_basis numeric;
BEGIN
  SELECT t.id, t.club_id, t.game_variant, t.small_blind, t.big_blind, t.tournament_id, t.cluster_id,
         t.max_buy_in
    INTO v_t FROM public.tables t WHERE t.id = p_table_id;
  IF NOT FOUND OR v_t.tournament_id IS NOT NULL THEN RETURN NULL; END IF;

  -- A game's snapshot may RAISE the two clocks (never lower: CHECK floors on
  -- the session row and the create function both refuse it).
  IF v_t.cluster_id IS NOT NULL THEN
    SELECT g.ruleset_snapshot INTO v_snap FROM public.cash_games g WHERE g.id = v_t.cluster_id;
    IF v_snap IS NOT NULL THEN
      v_stay   := GREATEST(600000,  coalesce((v_snap->>'stay_clock_min')::integer, 10) * 60000);
      v_rejoin := GREATEST(7200000, coalesce((v_snap->>'rejoin_window_min')::integer, 120) * 60000);
    END IF;
  END IF;

  IF p_buy_in IS NOT NULL THEN
    UPDATE public.cash_player_session
       SET closed_at = clock_timestamp(), closed_reason = 'stale_on_reopen'
     WHERE player_id = p_user_id AND scope_type = 'table' AND scope_id = p_table_id
       AND closed_at IS NULL;
  END IF;

  -- START BASIS (20261111174148, scoped per game 2026-12-02): the opening buy-in,
  -- never above the table maximum. A re-entry inside the rejoin window for this
  -- same cash game (cluster or standalone table) keeps the basis of the session
  -- it re-enters from without leaking across separate games at the same stakes.
  SELECT s.* INTO v_prev FROM public.cash_player_session s
   WHERE s.player_id = p_user_id
     AND (
       (v_t.cluster_id IS NOT NULL AND s.cluster_id = v_t.cluster_id)
       OR (v_t.cluster_id IS NULL AND s.cluster_id IS NULL AND s.table_id = p_table_id)
     )
     AND s.closed_at IS NOT NULL
     AND s.closed_at > clock_timestamp() - make_interval(secs => coalesce(s.rejoin_window_ms, 7200000) / 1000.0)
   ORDER BY s.closed_at DESC LIMIT 1;
  v_basis := GREATEST(COALESCE(p_buy_in, 0), 0);
  IF coalesce(v_t.max_buy_in, 0) > 0 THEN v_basis := least(v_basis, v_t.max_buy_in); END IF;
  IF v_prev.id IS NOT NULL AND v_prev.start_basis IS NOT NULL THEN v_basis := v_prev.start_basis; END IF;

  INSERT INTO public.cash_player_session
    (player_id, club_id, scope_type, scope_id, table_id, cluster_id, variant, sb, bb, baseline,
     stay_clock_ms, rejoin_window_ms, stay_remaining_ms, stay_running, stay_last_tick_at, opened_at,
     start_basis)
  VALUES
    (p_user_id, v_t.club_id, 'table', p_table_id, p_table_id, v_t.cluster_id, v_t.game_variant,
     v_t.small_blind, v_t.big_blind, GREATEST(COALESCE(p_buy_in, 0), 0),
     v_stay, v_rejoin, v_stay, false, clock_timestamp(), clock_timestamp(),
     v_basis)
  ON CONFLICT (player_id, scope_type, scope_id) WHERE closed_at IS NULL DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.cash_player_session
     WHERE player_id = p_user_id AND scope_type = 'table' AND scope_id = p_table_id
       AND closed_at IS NULL;
  END IF;
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_session_close(p_user_id uuid, p_table_id uuid, p_stack numeric, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_t record; v_s public.cash_player_session%ROWTYPE; v_window integer := 7200000; v_bar_window constant integer := 3600000; v_exp timestamptz; v_c public.cash_rejoin_constraints%ROWTYPE; v_now timestamptz := clock_timestamp();
  v_scope text; v_prior_left_at timestamptz; v_prior_floor numeric;
BEGIN
  SELECT t.club_id, t.game_variant, t.small_blind, t.big_blind, t.tournament_id
    INTO v_t FROM public.tables t WHERE t.id = p_table_id;
  IF NOT FOUND OR v_t.tournament_id IS NOT NULL THEN RETURN; END IF;

  -- 2026-11-18: the constraint belongs to this cash game, never to a stakes level.
  v_scope := public.fn_cash_game_scope_of_table(p_table_id);

  UPDATE public.cash_player_session
     SET closed_at = v_now, closed_reason = COALESCE(p_reason, 'leave'), final_stack = CASE WHEN p_stack IS NULL THEN NULL ELSE round(greatest(p_stack, 0), 2) END, final_stack_captured_at = CASE WHEN p_stack IS NULL THEN NULL ELSE v_now END, financial_capture_status = CASE WHEN p_stack IS NULL THEN 'partial' ELSE 'exact' END, close_table_id = p_table_id
   WHERE player_id = p_user_id AND scope_type = 'table' AND scope_id = p_table_id AND closed_at IS NULL
   RETURNING * INTO v_s;
  v_window := 7200000; -- Owner direction: two hours from this cashout.

  -- Serialize concurrent cash-outs for the same player and game scope so two
  -- leaves cannot race into inserting duplicate unexpired rejoin rows.
  IF v_scope IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('cash_rejoin:' || p_user_id::text || ':' || v_scope, 0));
  END IF;

  -- BOOTED FOR LOW VPIP = BARRED FROM THIS GAME FOR ONE HOUR (Dan 2026-12-02;
  -- two hours from 2026-09-05 until then). The no-rathole floor below keeps
  -- its own two-hour v_window.
  IF p_reason = 'vpip_evicted' AND v_scope IS NOT NULL AND v_t.club_id IS NOT NULL
     AND v_t.game_variant IS NOT NULL AND v_t.small_blind IS NOT NULL AND v_t.big_blind IS NOT NULL THEN
    v_exp := v_now + make_interval(secs => v_bar_window / 1000.0);
    SELECT * INTO v_c FROM public.cash_rejoin_constraints c
     WHERE c.player_id = p_user_id AND c.game_scope = v_scope AND c.expires_at > v_now
     ORDER BY c.expires_at DESC LIMIT 1
     FOR UPDATE;
    IF FOUND THEN
      v_prior_left_at := v_c.left_at;
      UPDATE public.cash_rejoin_constraints
         SET barred_until = GREATEST(COALESCE(barred_until, v_exp), v_exp),
             expires_at   = GREATEST(expires_at, v_exp),
             left_at      = v_now,
             source_table_id = p_table_id
       WHERE id = v_c.id;
    ELSE
      INSERT INTO public.cash_rejoin_constraints
        (player_id, club_id, variant, sb, bb, required_stack, left_at, expires_at, source_table_id, barred_until, game_scope)
      VALUES (p_user_id, v_t.club_id, v_t.game_variant, v_t.small_blind, v_t.big_blind,
              0.01, v_now, v_exp, p_table_id, v_exp, v_scope);
    END IF;
  END IF;

  IF v_scope IS NULL OR v_t.club_id IS NULL OR v_t.game_variant IS NULL
     OR v_t.small_blind IS NULL OR v_t.big_blind IS NULL THEN RETURN; END IF;

  SELECT * INTO v_c FROM public.cash_rejoin_constraints c
   WHERE c.player_id = p_user_id AND c.game_scope = v_scope AND c.expires_at > v_now
   ORDER BY c.expires_at DESC LIMIT 1
   FOR UPDATE;

  IF FOUND THEN
    v_prior_left_at := COALESCE(v_prior_left_at, v_c.left_at);
    SELECT max(c2.required_stack) INTO v_prior_floor
      FROM public.cash_rejoin_constraints c2
     WHERE c2.player_id = p_user_id AND c2.game_scope = v_scope AND c2.expires_at > v_now;
  END IF;

  IF COALESCE(p_stack, 0) <= 0 THEN
    IF FOUND AND v_s.id IS NOT NULL AND v_s.opened_at IS NOT NULL
       AND v_s.opened_at >= v_prior_left_at
       AND COALESCE(v_s.baseline, 0) >= COALESCE(v_prior_floor, v_c.required_stack) THEN
      IF v_c.barred_until IS NOT NULL AND v_c.barred_until > v_now THEN
        UPDATE public.cash_rejoin_constraints
           SET required_stack  = 0.01,
               left_at         = v_now,
               source_table_id = p_table_id
         WHERE id = v_c.id;
      ELSE
        UPDATE public.cash_rejoin_constraints
           SET expires_at      = v_now,
               left_at         = v_now,
               source_table_id = p_table_id
         WHERE id = v_c.id;
      END IF;
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = CASE WHEN barred_until IS NOT NULL AND barred_until > v_now THEN 0.01 ELSE required_stack END,
             expires_at      = CASE WHEN barred_until IS NOT NULL AND barred_until > v_now THEN expires_at ELSE v_now END
       WHERE player_id = p_user_id AND game_scope = v_scope AND expires_at > v_now
         AND id <> v_c.id
         AND left_at <= v_s.opened_at
         AND required_stack <= COALESCE(v_s.baseline, 0);
    END IF;
    RETURN;
  END IF;

  v_exp := v_now + make_interval(secs => v_window / 1000.0);

  IF FOUND THEN
    IF v_s.id IS NOT NULL AND v_s.opened_at IS NOT NULL
       AND v_s.opened_at >= v_prior_left_at
       AND COALESCE(v_s.baseline, 0) >= COALESCE(v_prior_floor, v_c.required_stack) THEN
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = p_stack,
             expires_at      = GREATEST(expires_at, v_exp),
             left_at         = v_now,
             source_table_id = p_table_id
       WHERE id = v_c.id;
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = CASE WHEN barred_until IS NOT NULL AND barred_until > v_now THEN 0.01 ELSE required_stack END,
             expires_at      = CASE WHEN barred_until IS NOT NULL AND barred_until > v_now THEN expires_at ELSE v_now END
       WHERE player_id = p_user_id AND game_scope = v_scope AND expires_at > v_now
         AND id <> v_c.id
         AND left_at <= v_s.opened_at
         AND required_stack <= COALESCE(v_s.baseline, 0);
    ELSE
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = GREATEST(required_stack, p_stack),
             expires_at      = GREATEST(expires_at, v_exp),
             left_at         = v_now,
             source_table_id = p_table_id
       WHERE id = v_c.id;
    END IF;
  ELSE
    INSERT INTO public.cash_rejoin_constraints
      (player_id, club_id, variant, sb, bb, required_stack, left_at, expires_at, source_table_id, game_scope)
    VALUES (p_user_id, v_t.club_id, v_t.game_variant, v_t.small_blind, v_t.big_blind,
            p_stack, v_now, v_exp, p_table_id, v_scope);
  END IF;
END;
$function$;


-- @probe-for: public.fn_cash_session_open
DO $probe$
BEGIN
  PERFORM public.fn_cash_session_open(gen_random_uuid(), gen_random_uuid(), 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_session_close
DO $probe$
BEGIN
  PERFORM public.fn_cash_session_close(gen_random_uuid(), gen_random_uuid(), 0, 'probe');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.fn_cash_session_open(uuid,uuid,numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_session_open(uuid,uuid,numeric) TO service_role;
REVOKE ALL ON FUNCTION public.fn_cash_session_close(uuid,uuid,numeric,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_session_close(uuid,uuid,numeric,text) TO service_role;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_session_open(uuid,uuid,numeric)'::regprocedure))
     <> 'd87dc2d38e49792c8ca8f8a5b69c0407' THEN
    RAISE EXCEPTION 'POSTIMAGE: public.fn_cash_session_open(uuid,uuid,numeric) is not the qualified body';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure))
     <> '88be33ab47141bb183ee125c410c6cc0' THEN
    RAISE EXCEPTION 'POSTIMAGE: public.fn_cash_session_close(uuid,uuid,numeric,text) is not the qualified body';
  END IF;
END
$postimage$;

COMMIT;
