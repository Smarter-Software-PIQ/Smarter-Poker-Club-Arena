-- PRODUCTION'S OWN BODIES, NEWER THAN THE ACCOUNTING HARNESS (read 2026-12-23 with
-- pg_get_functiondef, read-only). Loaded after the contract 6 migration so contract
-- 7 installs over exactly what production holds; the md5 list in that migration
-- refuses anything else. Below them: the tables those bodies read that this
-- private fixture has no other use for.
CREATE SCHEMA IF NOT EXISTS cron;
CREATE TABLE IF NOT EXISTS cron.job(jobid bigserial PRIMARY KEY,jobname text UNIQUE,schedule text,command text);
CREATE OR REPLACE FUNCTION cron.schedule(p_name text,p_schedule text,p_command text) RETURNS bigint LANGUAGE sql AS
 $$ INSERT INTO cron.job(jobname,schedule,command) VALUES(p_name,p_schedule,p_command) RETURNING jobid $$;
CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY,not_after timestamptz);
CREATE TABLE IF NOT EXISTS public.ca_guard_inventory(id serial PRIMARY KEY,kind text,object_a text,object_b text,note text,active boolean DEFAULT true);
CREATE TABLE IF NOT EXISTS public.ca_horse_club_split_state(singleton boolean PRIMARY KEY,phase text);
CREATE TABLE IF NOT EXISTS public.ca_horse_club_assignments(horse_id uuid PRIMARY KEY,club_id uuid NOT NULL);
CREATE OR REPLACE FUNCTION public.fn_ca_promo_plinko_notice(p_award uuid,p_milestone text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
SET check_function_bodies=off;

-- fn_arena_name(text,text,text,text,text,text) md5(prosrc) a1de76bd3b82f8834d11db6b3adff9db
CREATE OR REPLACE FUNCTION public.fn_arena_name(p_alias text, p_username text, p_display_name text, p_first_name text, p_last_name text, p_full_name text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH real_name AS (
    SELECT COALESCE(
             NULLIF(btrim(p_full_name), ''),
             NULLIF(btrim(concat_ws(' ',
               NULLIF(btrim(p_first_name), ''),
               NULLIF(btrim(p_last_name),  ''))), '')
           ) AS rn
  )
  SELECT COALESCE(
           NULLIF(btrim(p_alias), ''),
           NULLIF(btrim(p_username), ''),
           CASE
             WHEN NULLIF(btrim(p_display_name), '') IS NOT NULL
              AND (SELECT rn FROM real_name) IS NOT NULL
              AND lower(btrim(p_display_name)) = lower((SELECT rn FROM real_name))
             THEN NULL
             ELSE NULLIF(btrim(p_display_name), '')
           END,
           'Player')
$function$;

-- fn_ca_horse_assigned_club(uuid) md5(prosrc) 38a8d363575582d665d11e961f7596cc
CREATE OR REPLACE FUNCTION public.fn_ca_horse_assigned_club(p_horse uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT a.club_id FROM public.ca_horse_club_assignments a WHERE a.horse_id = p_horse;
$function$;

-- fn_ca_horse_club_split_preflight() md5(prosrc) 7304cccb250272b9b31ad4c56042ba48
CREATE OR REPLACE FUNCTION public.fn_ca_horse_club_split_preflight()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_blockers jsonb := '[]'::jsonb;
  v_week_end timestamptz := '2026-11-02 08:00:00+00';
  v_n bigint;
  v_owed jsonb;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;

  -- The week's rakeback must be paid first, and nothing of it still owed.
  IF NOT EXISTS (SELECT 1 FROM public.weekly_accounting_payout_pauses p
                  WHERE p.period_end = v_week_end AND p.phase = 'released'
                    AND coalesce(p.result->>'success','') = 'true') THEN
    v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','weekly_payout_not_released','period_end',v_week_end));
  END IF;
  BEGIN
    v_owed := smarter_private.weekly_payout_scope_plan(v_week_end, now());
  EXCEPTION WHEN OTHERS THEN
    v_owed := jsonb_build_array(jsonb_build_object('error', SQLERRM));
  END;
  IF jsonb_array_length(coalesce(v_owed,'[]'::jsonb)) > 0 THEN
    v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','weekly_payout_scopes_still_owed','owed',v_owed));
  END IF;

  IF EXISTS (SELECT 1 FROM public.ca_horse_fleet_policy f WHERE f.scope='global' AND coalesce(f.enabled,true)) THEN
    v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_fleet_enabled'));
  END IF;

  SELECT count(*) INTO v_n FROM public.table_seats ts JOIN public.profiles p ON p.id=ts.user_id AND p.is_horse
    JOIN public.tables t ON t.id = ts.table_id
   WHERE ts.left_at IS NULL AND t.tournament_id IS NULL;
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_live_cash_seats','count',v_n)); END IF;

  -- Tournament entries no longer block (20261102191900): a membership an open entry is
  -- paid from is swept now and departs when its events finish (stage settling).
  SELECT count(*) INTO v_n FROM public.tournament_players tp JOIN public.profiles p ON p.id=tp.user_id AND p.is_horse
    JOIN public.tournaments t ON t.id=tp.tournament_id
   WHERE lower(coalesce(tp.status::text,'')) IN ('registered','playing')
     AND upper(coalesce(t.status::text,'')) NOT IN ('COMPLETED','CANCELLED');

  SELECT count(*) INTO v_n FROM public.cashout_requests cr JOIN public.profiles p ON p.id=cr.player_id AND p.is_horse
   WHERE cr.status IN ('pending','approved');
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_cashouts','count',v_n)); END IF;

  SELECT count(*) INTO v_n FROM public.chip_escrow_holds h JOIN public.profiles p ON p.id=h.user_id AND p.is_horse
   WHERE h.status='held';
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_escrow','count',v_n)); END IF;

  SELECT count(*) INTO v_n FROM public.tournament_tickets tt JOIN public.profiles p ON p.id=tt.holder_id AND p.is_horse
   WHERE tt.status='issued';
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_tickets','count',v_n)); END IF;

  SELECT count(*) INTO v_n FROM public.club_members cm JOIN public.profiles p ON p.id=cm.user_id AND p.is_horse
   WHERE abs(coalesce(cm.held_chips,0))+abs(coalesce(cm.locked_chips,0))+abs(coalesce(cm.promo_balance,0))
        +abs(coalesce(cm.credit_used,0))+abs(coalesce(cm.diamonds,0)) <> 0;
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_unreconciled_member_balances','count',v_n)); END IF;

  SELECT count(*) INTO v_n FROM public.agents a JOIN public.profiles p ON p.id=a.user_id AND p.is_horse
   WHERE abs(coalesce(a.player_wallet_balance,0))+abs(coalesce(a.player_balance,0))+abs(coalesce(a.promo_balance,0))
        +abs(coalesce(a.credit_used,0)) <> 0;
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_unreconciled_agent_balances','count',v_n)); END IF;

  RETURN jsonb_build_object('ready', jsonb_array_length(v_blockers) = 0, 'blockers', v_blockers,
    'open_horse_tournament_entries', v_n,
    'phase', public.fn_ca_horse_split_phase(), 'checked_at', clock_timestamp());
END $function$;

-- fn_ca_horse_split_phase() md5(prosrc) e26b0b4f110421c96dcc5ddbd488a71f
CREATE OR REPLACE FUNCTION public.fn_ca_horse_split_phase()
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce((SELECT s.phase FROM public.ca_horse_club_split_state s WHERE s.singleton), 'inactive');
$function$;

-- fn_caller_session_is_live() md5(prosrc) 2af722d64bccda72fab47ac0e39c978e
CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_claims jsonb;
  v_sid    uuid;
  v_stack  text;
BEGIN
  IF public.fn_caller_is_engine() THEN
    RETURN true;
  END IF;

  -- Engine-only door (fn_horse_diamond_spins) impersonates a verified horse
  -- as role='authenticated' with no browser auth.sessions row. PG_CONTEXT
  -- cannot be forged by anon/authenticated because they have no EXECUTE on
  -- fn_horse_diamond_spins.
  GET DIAGNOSTICS v_stack = PG_CONTEXT;
  IF v_stack ~ 'function (public[.])?fn_horse_diamond_spins[(]'
     AND auth.uid() IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid() AND p.is_horse IS TRUE
     ) THEN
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

-- fn_choice_start(uuid,text,text,bigint,uuid,text,integer) md5(prosrc) bc7c1d37215100d6b989593099455e02
CREATE OR REPLACE FUNCTION public.fn_choice_start(p_club_id uuid, p_game text, p_mode text, p_bet bigint, p_commit_id uuid, p_client_seed text, p_max_steps integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE adm record; r public.diamond_choice_rounds; v_prizes numeric[]; cap integer; lim integer:=0; k integer;
 v_reserve numeric; v_bet jsonb; v_user uuid:=auth.uid(); v_id uuid:=gen_random_uuid(); v_cells integer[]:='{}'; v_floor numeric;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
 IF v_user IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Sign In To Play'); END IF;
 IF p_game IS NULL OR p_game NOT IN ('crossing','mines') OR p_client_seed IS NULL OR length(p_client_seed) NOT BETWEEN 1 AND 64 THEN
  RETURN jsonb_build_object('ok',false,'error','Check Your Game Settings'); END IF;
 -- Serialize all requests for a ticket before either replay or admission. Changing
 -- any wager identity on a retry is a refusal, never a second debit.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_commit_id::text, 94613));
 SELECT * INTO r FROM public.diamond_choice_rounds WHERE commit_id=p_commit_id;
 IF FOUND THEN
  IF r.user_id IS DISTINCT FROM v_user OR r.club_id IS DISTINCT FROM p_club_id OR r.game IS DISTINCT FROM p_game
   OR r.mode IS DISTINCT FROM p_mode OR r.bet_diamonds IS DISTINCT FROM p_bet OR r.client_seed IS DISTINCT FROM p_client_seed
   OR r.max_steps IS DISTINCT FROM p_max_steps THEN RETURN jsonb_build_object('ok',false,'error','That Ticket Belongs To Different Game Settings'); END IF;
  RETURN public.fn_choice_result(r);
 END IF;
 -- A new round names the one setting. A sealed round above keeps the mode it was dealt.
 IF p_mode IS DISTINCT FROM public.fn_choice_mode(p_game) THEN RETURN jsonb_build_object('ok',false,'error','This Game Has One Setting. Refresh Before You Play'); END IF;
 SELECT * INTO adm FROM public.fn_diamond_game_admit(p_game,p_club_id,p_commit_id,p_client_seed,p_bet);
 IF adm.err IS NOT NULL THEN RETURN adm.err; END IF;
 SELECT * INTO r FROM public.diamond_choice_rounds WHERE host_id=adm.o_host AND user_id=v_user AND game=p_game AND status='open';
 IF FOUND THEN RETURN jsonb_build_object('ok',false,'error','Resume Your Open Round First'); END IF;
 v_floor:=public.fn_diamond_bonus_floor(adm.o_bet_chips,COALESCE((public.fn_wheel_starting_award()).boost_multiplier,1),public.fn_diamond_game_paid_diamonds(p_bet),adm.o_rate);
 v_prizes:=public.fn_choice_prizes_v9(p_game,p_mode,adm.o_bet_chips,CASE WHEN p_game='crossing' THEN greatest(v_floor,public.fn_wheel_earned_prize_floor(p_commit_id)) ELSE v_floor END,public.fn_wheel_earned_prize_floor(p_commit_id));
 cap:=public.fn_diamond_game_cap_cents(adm.o_cfg,adm.o_pool,adm.o_bank,adm.o_bet_chips,
  CASE WHEN p_game='mines' THEN COALESCE((public.fn_wheel_starting_award()).cap_cents,(adm.o_cfg).max_multiplier_cents)
  ELSE (adm.o_cfg).max_multiplier_cents END);
 FOR k IN 1..cardinality(v_prizes) LOOP
  EXIT WHEN ceil(v_prizes[k]*100)/100 > adm.o_bet_chips*cap/100;
  lim:=k;
 END LOOP;
 IF p_max_steps IS NULL OR p_max_steps<1 OR p_max_steps>lim THEN
  RETURN jsonb_build_object('ok',false,'error','The Round Limit Changed. Refresh Before You Play'); END IF;
 v_prizes:=v_prizes[1:p_max_steps];
 v_reserve:=greatest(ceil(v_prizes[p_max_steps]*100)/100,public.fn_wheel_earned_prize_floor(p_commit_id));
 -- The mines board is dealt at the first pick, from this sealed seed and that pick,
 -- so the first tile is always a gem. The road flips a sealed coin per street.
 v_bet:=public.fn_diamond_game_take_bet(v_user,p_bet,(adm.o_cfg).purchased_only,p_game||'_bet',
  public.fn_diamond_game_debit_text(p_game,p_bet),'choice:'||v_id,jsonb_build_object('round_id',v_id,'game',p_game,'host_id',adm.o_host,'club_id',p_club_id)||public.fn_diamond_game_debit_meta(p_bet),adm.o_owner,public.fn_diamond_game_debit_text(p_game,p_bet,true));
 IF COALESCE((v_bet->>'success')::boolean,false)=false THEN RETURN jsonb_build_object('ok',false,'error','The Bet Could Not Be Paid'); END IF;
 UPDATE public.diamond_game_pools SET rounds=rounds+1,intake_diamonds=intake_diamonds+public.fn_wheel_bonus_player_debit(p_bet),
  reserved_chips=reserved_chips+v_reserve,updated_at=now() WHERE host_id=adm.o_host AND game=p_game;
 UPDATE public.diamond_game_commits SET consumed_by=v_id WHERE id=p_commit_id;
 INSERT INTO public.diamond_choice_rounds(id,host_id,host_kind,club_id,user_id,game,mode,bet_diamonds,bet_chips,diamonds_per_chip,
  commit_id,server_seed,server_seed_hash,client_seed,nonce,mine_cells,road_roll,max_steps,prizes,reserved_chips,is_fixture,minimum_payout_chips,payout_version)
 VALUES(v_id,adm.o_host,adm.o_kind,p_club_id,v_user,p_game,p_mode,p_bet,adm.o_bet_chips,adm.o_rate,p_commit_id,
  (adm.o_commit).server_seed,(adm.o_commit).server_seed_hash,p_client_seed,adm.o_nonce,v_cells,0,p_max_steps,v_prizes,v_reserve,adm.o_fixture,v_floor,
  CASE WHEN p_game='crossing' THEN 8 WHEN public.fn_wheel_earned_prize_floor(p_commit_id)>0 THEN 9 ELSE 5 END) RETURNING * INTO r;
 RETURN public.fn_choice_result(r);
END $function$;

-- fn_crash_cashout(uuid,integer) md5(prosrc) ceaad0cbff2a68502a1375218327729d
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

-- fn_crash_start(uuid,uuid,text,bigint,integer) md5(prosrc) eb6041c37968cb061f297695c4170295
CREATE OR REPLACE FUNCTION public.fn_crash_start(p_club_id uuid, p_commit_id uuid, p_client_seed text, p_bet_diamonds bigint, p_auto_cashout_cents integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_user uuid := auth.uid();
  prior public.crash_rounds;
  adm record;
  v_id uuid := gen_random_uuid();
  v_hmac bytea; v_roll numeric; v_crash bigint; v_cap integer;
  v_reserve numeric; v_deduct jsonb; v_dia_after numeric; v_member_chips numeric;
  v_intake_chips numeric;
  pool public.diamond_game_pools%ROWTYPE;
  r public.crash_rounds;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  -- A SIGNED-OUT CALLER IS NOT A PLAYER (2026-09-09).
  --
  -- This RPC is granted to `anon`, and it had no sign-in guard while its
  -- siblings (fn_wheel_commit, fn_wheel_spin, fn_wheel_set_config) all do. On
  -- its own that is only defence in depth - but the ownership check below read
  -- `user_id IS DISTINCT FROM v_user`, and with v_user NULL that comparison is NULL, which is
  -- not TRUE, so the refusal did not fire and execution fell through to return
  -- the round. A logged-out caller holding a commit_id could read another
  -- player's result. Three-valued logic, in a money game. Every such
  -- comparison in this body is now IS DISTINCT FROM as well.
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Sign In To Play');
  END IF;
  SELECT * INTO prior FROM public.crash_rounds WHERE commit_id = p_commit_id;
  IF prior.id IS NOT NULL THEN
    IF prior.user_id IS DISTINCT FROM v_user THEN
      RETURN jsonb_build_object('ok', false, 'error', 'That Round Belongs To Another Player');
    END IF;
    RETURN public.fn_crash_round_result(prior) || jsonb_build_object('replayed', true);
  END IF;

  SELECT * INTO adm FROM public.fn_diamond_game_admit('crash', p_club_id, p_commit_id, p_client_seed, p_bet_diamonds);
  IF adm.err IS NOT NULL THEN RETURN adm.err; END IF;

  -- One open round per player per host: finish it first (a refresh resumes it).
  SELECT * INTO prior FROM public.crash_rounds c WHERE c.host_id = adm.o_host AND c.user_id = v_user AND c.status = 'open'
   ORDER BY c.started_at DESC LIMIT 1;
  IF prior.id IS NOT NULL THEN
    RETURN public.fn_crash_round_result(prior) || jsonb_build_object('resumed', true);
  END IF;

  -- Contract 5 (Dan, 2026-10-12): twenty times is the cap of every flight.
  v_cap := LEAST(public.fn_diamond_game_cap_cents(adm.o_cfg, adm.o_pool, adm.o_bank, adm.o_bet_chips, (adm.o_cfg).max_multiplier_cents), 2000);
  -- Every wheel-funded flight can reach it: an award that cannot cover 20x is refused, never shortened.
  IF v_cap < 2000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This Award Cannot Cover A 20x Flight Right Now. Try Again Shortly',
                              'cap_cents', v_cap);
  END IF;
  IF v_cap < 126 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The Club Cannot Cover A Win At That Bet Right Now. Try A Smaller Bet',
                              'cap_cents', v_cap);
  END IF;
  IF p_auto_cashout_cents IS NOT NULL AND (p_auto_cashout_cents < 126 OR p_auto_cashout_cents > v_cap) THEN
    RETURN jsonb_build_object('ok', false, 'error', format('Auto Cash Out Must Be Between 1.26x And %s.%sx', v_cap / 100, lpad((v_cap % 100)::text, 2, '0')),
                              'cap_cents', v_cap);
  END IF;
  v_reserve := ceil(adm.o_bet_chips * v_cap)/100;

  -- ── the roll: the crash point, sealed in the row ───────────────────────────
  v_hmac := extensions.hmac(convert_to(p_client_seed || ':' || adm.o_nonce::text, 'UTF8'),
                            convert_to((adm.o_commit).server_seed, 'UTF8'), 'sha256');
  v_roll  := (('x' || encode(substring(v_hmac from 1 for 6), 'hex'))::bit(48)::bigint)::numeric;
  v_crash := public.fn_crash_point_cents_v7(v_roll,adm.o_bet_chips,public.fn_diamond_bonus_floor(adm.o_bet_chips,COALESCE((public.fn_wheel_starting_award()).boost_multiplier,1),public.fn_diamond_game_paid_diamonds(p_bet_diamonds),adm.o_rate),public.fn_wheel_earned_prize_floor(p_commit_id));

  -- ── 1. the bet is paid for ─────────────────────────────────────────────────
  v_deduct := public.fn_diamond_game_take_bet(v_user, p_bet_diamonds, (adm.o_cfg).purchased_only, 'crash_bet',
                public.fn_diamond_game_debit_text('crash', p_bet_diamonds),
                'crash:' || v_id::text,
                jsonb_build_object('round_id', v_id, 'club_id', p_club_id, 'host_id', adm.o_host, 'commit_id', p_commit_id)||public.fn_diamond_game_debit_meta(p_bet_diamonds),
                adm.o_owner,
                public.fn_diamond_game_debit_text('crash', p_bet_diamonds, true));
  IF COALESCE((v_deduct->>'success')::boolean, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Not Enough Diamonds For That Bet', 'detail', v_deduct->>'error');
  END IF;

  -- ── 2. nothing is minted; the payout is reserved against the promo wallet ──
  UPDATE public.diamond_game_pools
     SET rounds = rounds + 1,
         intake_diamonds = intake_diamonds + public.fn_wheel_bonus_player_debit(p_bet_diamonds),
         reserved_chips = reserved_chips + v_reserve,
         constrained_rounds = constrained_rounds + CASE WHEN v_cap < (adm.o_cfg).max_multiplier_cents THEN 1 ELSE 0 END,
         updated_at = now()
   WHERE host_id = adm.o_host AND game = 'crash'
   RETURNING * INTO pool;
  v_intake_chips := round((pool.intake_diamonds+pool.wheel_allocated_diamonds)::numeric / adm.o_rate, 2);
  IF (public.fn_wheel_starting_award()).id IS NULL AND pool.chips_paid + pool.reserved_chips > v_intake_chips + (adm.o_cfg).exposure_allowance_chips THEN
    RAISE EXCEPTION 'fn_crash_start: reserved % + paid % would exceed the chips taken in % + allowance % - the cap was bypassed',
      pool.reserved_chips, pool.chips_paid, v_intake_chips, (adm.o_cfg).exposure_allowance_chips;
  END IF;

  SELECT COALESCE(p.diamonds, 0) INTO v_dia_after FROM public.profiles p WHERE p.id = v_user;
  SELECT COALESCE(cm.chip_balance, 0) INTO v_member_chips FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = v_user LIMIT 1;
  UPDATE public.diamond_game_commits SET consumed_by = v_id WHERE id = p_commit_id;

  INSERT INTO public.crash_rounds
    (id, host_id, host_kind, club_id, user_id, bet_diamonds, bet_chips, diamonds_per_chip,
     commit_id, server_seed_hash, server_seed, client_seed, nonce, roll, crash_cents, cap_cents, growth_k,
     auto_cashout_cents, reserved_chips, chips_minted, diamonds_after, member_chips_after, is_fixture, started_at, minimum_payout_chips, payout_version)
  VALUES
    (v_id, adm.o_host, adm.o_kind, p_club_id, v_user, p_bet_diamonds, adm.o_bet_chips, adm.o_rate,
     p_commit_id, (adm.o_commit).server_seed_hash, (adm.o_commit).server_seed, p_client_seed, adm.o_nonce, v_roll, v_crash, v_cap, (adm.o_cfg).growth_k,
     p_auto_cashout_cents, v_reserve, 0, v_dia_after, v_member_chips, adm.o_fixture, clock_timestamp(), public.fn_diamond_bonus_floor(adm.o_bet_chips,COALESCE((public.fn_wheel_starting_award()).boost_multiplier,1),public.fn_diamond_game_paid_diamonds(p_bet_diamonds),adm.o_rate), 7)
  RETURNING * INTO r;
  RETURN public.fn_crash_round_result(r);
END $function$;

-- fn_diamond_game_cover_lock(uuid,text) md5(prosrc) e8c34d2ffbf055e13f22a2ab6573daf2
CREATE OR REPLACE FUNCTION public.fn_diamond_game_cover_lock(p_host uuid, p_kind text, OUT o_promo numeric, OUT o_bank numeric, OUT o_cover numeric)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF p_kind = 'union' THEN
    INSERT INTO public.union_wallets (union_id, created_at, updated_at) VALUES (p_host, now(), now())
    ON CONFLICT (union_id) DO NOTHING;
    SELECT COALESCE(w.promo_wallet, 0), COALESCE(w.chip_balance, 0)
      INTO o_promo, o_bank
      FROM public.union_wallets w WHERE w.union_id = p_host FOR NO KEY UPDATE;
  ELSE
    SELECT COALESCE(c.promo_balance, 0), COALESCE(c.chip_treasury, 0)
      INTO o_promo, o_bank
      FROM public.clubs c WHERE c.id = p_host FOR NO KEY UPDATE;
  END IF;
  -- A wallet that has somehow gone negative covers nothing; it does not get to
  -- eat the other wallet's headroom on the way past.
  o_promo := GREATEST(COALESCE(o_promo, 0), 0);
  o_bank  := GREATEST(COALESCE(o_bank, 0), 0);
  o_cover := o_promo + o_bank;
END $function$;

-- fn_diamond_game_floor(uuid,integer) md5(prosrc) 5c5c58dda1df9719825327e6f8959500
CREATE OR REPLACE FUNCTION public.fn_diamond_game_floor(p_club_id uuid, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_host uuid;
  v_lim integer;
  v_wins jsonb;
  v_points jsonb;
  v_top jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Sign In To See The Floor');
  END IF;
  SELECT h.host_id INTO v_host FROM public.fn_wheel_host(p_club_id) h;
  IF v_host IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Club Could Not Be Found');
  END IF;
  v_lim := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);

  WITH rounds AS (
    SELECT 'wheel'::text AS game, s.created_at AS at, s.user_id,
           s.outcome_kind::text AS kind, s.outcome_amount::numeric AS amount,
           s.prize_value_chips::numeric AS value_chips, NULL::integer AS multiplier_cents
      FROM public.wheel_spins s
     WHERE s.host_id = v_host AND s.outcome_kind::text NOT IN ('nothing', 'bonus', 'upgrade') AND NOT COALESCE(s.is_fixture, false)
    UNION ALL
    SELECT r.game,r.settled_at,r.user_id,'chips',r.payout_chips,r.payout_chips,r.multiplier_cents
    FROM public.diamond_game_round_book r WHERE r.host_id=v_host AND NOT r.is_fixture AND r.status='cashed' AND r.payout_chips>0
  ), recent AS (
    SELECT * FROM rounds ORDER BY at DESC LIMIT v_lim
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'game', r.game,
           'at', r.at,
           'kind', r.kind,
           'amount', r.amount,
           'value_chips', r.value_chips,
           'multiplier_cents', r.multiplier_cents,
           'name', COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name), 'Player'),
           'avatar', NULLIF(pr.arena_avatar_url, ''),
           'mine', r.user_id = auth.uid()
         ) ORDER BY r.at DESC), '[]'::jsonb)
    INTO v_wins
    FROM recent r
    LEFT JOIN public.profiles pr ON pr.id = r.user_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'crash_cents', x.crash_cents,
           'cashed', x.status = 'cashed',
           'at', x.settled_at
         ) ORDER BY x.settled_at DESC), '[]'::jsonb)
    INTO v_points
    FROM (SELECT c.crash_cents, c.status, c.settled_at
            FROM public.crash_rounds c
           WHERE c.host_id = v_host AND c.status <> 'open' AND NOT COALESCE(c.is_fixture, false)
           ORDER BY c.settled_at DESC
           LIMIT 20) x;

  -- the week's biggest: the same rounds, the last seven days, by what they paid
  WITH rounds AS (
    SELECT 'wheel'::text AS game, s.created_at AS at, s.user_id,
           s.outcome_kind::text AS kind, s.outcome_amount::numeric AS amount,
           s.prize_value_chips::numeric AS value_chips, NULL::integer AS multiplier_cents
      FROM public.wheel_spins s
     WHERE s.host_id = v_host AND s.outcome_kind::text NOT IN ('nothing', 'bonus', 'upgrade') AND NOT COALESCE(s.is_fixture, false)
       AND s.created_at >= now() - interval '7 days'
    UNION ALL
    SELECT r.game,r.settled_at,r.user_id,'chips',r.payout_chips,r.payout_chips,r.multiplier_cents
    FROM public.diamond_game_round_book r WHERE r.host_id=v_host AND NOT r.is_fixture AND r.status='cashed' AND r.payout_chips>0 AND r.settled_at>=now()-interval '7 days'
  ), biggest AS (
    SELECT * FROM rounds ORDER BY value_chips DESC, at DESC LIMIT 5
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'game', b.game,
           'at', b.at,
           'kind', b.kind,
           'amount', b.amount,
           'value_chips', b.value_chips,
           'multiplier_cents', b.multiplier_cents,
           'name', COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name), 'Player'),
           'avatar', NULLIF(pr.arena_avatar_url, ''),
           'mine', b.user_id = auth.uid()
         ) ORDER BY b.value_chips DESC, b.at DESC), '[]'::jsonb)
    INTO v_top
    FROM biggest b
    LEFT JOIN public.profiles pr ON pr.id = b.user_id;

  RETURN jsonb_build_object('ok', true, 'host_id', v_host, 'wins', v_wins, 'crash_points', v_points,
                            'top_week', v_top);
END $function$;

-- fn_horse_diamond_spins(uuid,text,jsonb) md5(prosrc) 9312e3954559ae83892f17bb174f872e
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
  -- Role stays 'authenticated' (never empty) so maintenance-boundary and
  -- freeze guards see a valid caller role; fn_caller_session_is_live() gates
  -- the no-browser-session horse path strictly via PG_CONTEXT + is_horse.
  PERFORM set_config('request.jwt.claims',
                     jsonb_build_object('sub', p_horse_id, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', p_horse_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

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

-- fn_wheel_diamond_cards_pick(uuid,smallint) md5(prosrc) b38a956d2d6be20f24e438410265dbf1
CREATE OR REPLACE FUNCTION public.fn_wheel_diamond_cards_pick(p_award_id uuid, p_card smallint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE v_user uuid:=auth.uid(); a public.wheel_card_awards; v_values bigint[]; v_paid bigint; v_rules jsonb;
 v_credit jsonb; v_after numeric; v_rate integer:=public.fn_ca_bridge_rate();
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
 IF v_user IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Sign In To Spin'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(auth.uid()::text,94615));
 IF p_award_id IS NULL OR p_card IS NULL OR p_card NOT BETWEEN 1 AND 3 THEN
  RETURN jsonb_build_object('ok',false,'error','Choose Card One, Two Or Three'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_award_id::text,94617));
 SELECT * INTO a FROM public.wheel_card_awards WHERE id=p_award_id FOR UPDATE;
 IF a.id IS NULL OR a.user_id IS DISTINCT FROM v_user THEN
  RETURN jsonb_build_object('ok',false,'error','That Card Game Belongs To Another Player'); END IF;
 SELECT CASE WHEN receipt_v2->>'payout_rules_version'='2' THEN '{"payout_rules_version":2}'::jsonb
   ELSE '{}'::jsonb END||CASE WHEN (receipt_v2->>'contract_version')::integer>=6 THEN '{"contract_version":6}'::jsonb ELSE '{}'::jsonb END INTO v_rules FROM public.wheel_spins WHERE id=a.spin_id;
 v_rules:=coalesce(v_rules,'{}'::jsonb);
 v_values:=public.fn_wheel_card_values_wide(a.half_diamonds,a.risk_diamonds,a.permutation);
 IF a.status='picked' THEN
  SELECT COALESCE(p.diamonds,0) INTO v_after FROM public.profiles p WHERE p.id=v_user;
  RETURN v_rules || jsonb_build_object('ok',true,'replayed',true,'award_id',a.id,'spin_id',a.spin_id,
   'picked',a.picked_card,'cards',to_jsonb(v_values),'paid_diamonds',a.paid_diamonds,
   'risk_diamonds',a.risk_diamonds,'balances',jsonb_build_object('diamonds',v_after),
   'fairness',jsonb_build_object('domain','wheel-v4-cards','roll',a.roll,'permutation',a.permutation,
    'server_seed',a.server_seed,'server_seed_hash',a.server_seed_hash,'client_seed',a.client_seed,'nonce',a.nonce));
 END IF;
 IF public.fn_wheel_next_unplayed(auth.uid(),a.club_id) IS DISTINCT FROM a.id THEN RETURN jsonb_build_object('ok',false,'error','Play The Earlier Prize In Your Queue First'); END IF;
 IF public.fn_platform_frozen() THEN
  RETURN jsonb_build_object('ok',false,'error','The Platform Is In Its Maintenance Break. Pick Again In A Few Minutes'); END IF;
 IF EXISTS(SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope='wheel' AND f.cleared_at IS NULL) THEN
  RETURN jsonb_build_object('ok',false,'error','The Diamond Wheel Is Paused'); END IF;
 v_paid:=v_values[p_card];
 -- Same lock order as the spin: both wallets by id, then the pool.
 PERFORM 1 FROM public.profiles WHERE id IN(a.owner_id,v_user) ORDER BY id FOR UPDATE;
 UPDATE public.wheel_card_awards SET status='picked',picked_card=p_card,paid_diamonds=v_paid,
   picked_at=transaction_timestamp() WHERE id=a.id RETURNING * INTO a;
 IF v_paid>0 THEN
  PERFORM public.fn_wheel_finance_prize(a,v_paid);
  IF NOT a.is_welcome THEN
   UPDATE public.wheel_pools SET diamond_float=greatest(diamond_float-v_paid,0),diamonds_paid=diamonds_paid+v_paid,
     updated_at=now() WHERE host_id=a.host_id;
  END IF;
 END IF;
 SELECT COALESCE(p.diamonds,0) INTO v_after FROM public.profiles p WHERE p.id=v_user;
 RETURN v_rules || jsonb_build_object('ok',true,'replayed',false,'award_id',a.id,'spin_id',a.spin_id,
  'picked',a.picked_card,'cards',to_jsonb(v_values),'paid_diamonds',v_paid,
  'risk_diamonds',a.risk_diamonds,'value_chips',v_paid::numeric/v_rate,
  'balances',jsonb_build_object('diamonds',v_after),
  'fairness',jsonb_build_object('domain','wheel-v4-cards','roll',a.roll,'permutation',a.permutation,
   'server_seed',a.server_seed,'server_seed_hash',a.server_seed_hash,'client_seed',a.client_seed,'nonce',a.nonce));
END $function$;

-- fn_wheel_plinko_release(uuid,uuid,boolean) md5(prosrc) 6464c7d7a62b38ae93533f9c219e9478
CREATE OR REPLACE FUNCTION public.fn_wheel_plinko_release(p_award_id uuid, p_request_id uuid, p_all boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE s public.wheel_plinko_sessions; prior public.wheel_plinko_releases; a public.wheel_bonus_awards;
 target integer; total integer; amount numeric; result jsonb; pending public.wheel_midway_prize_claims; reason text;
BEGIN
 IF auth.uid() IS NULL OR p_request_id IS NULL OR p_all IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Choose A Drop'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(auth.uid()::text,94615));
 SELECT * INTO s FROM public.wheel_plinko_sessions WHERE award_id=p_award_id AND user_id=auth.uid() FOR UPDATE;
 IF s.sealed_result IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Start This Plinko Award First'); END IF;
 SELECT * INTO prior FROM public.wheel_plinko_releases WHERE award_id=p_award_id AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.drop_all<>p_all THEN RETURN jsonb_build_object('ok',false,'error','This Request Selected Different Drops'); END IF;
  RETURN prior.receipt;
 END IF;
 IF s.complete THEN RETURN public.fn_wheel_plinko_progress(p_award_id,s.club_id)||jsonb_build_object('operation_chips',0); END IF;
 IF public.fn_platform_frozen() THEN RETURN jsonb_build_object('ok',false,'error','The Platform Is In Its Maintenance Break'); END IF;
 SELECT * INTO STRICT a FROM public.wheel_bonus_awards WHERE id=p_award_id;
 SELECT * INTO pending FROM public.wheel_midway_prize_claims
   WHERE prize_key IN ('plinko-drop:'||p_award_id||':'||(s.released_count+1),
     'plinko-drop:'||p_award_id||':'||jsonb_array_length(s.sealed_result->'drops')) AND paid_at IS NULL;
 IF FOUND THEN
   IF p_all IS DISTINCT FROM (pending.decision->>'all')::boolean THEN
     RETURN jsonb_build_object('ok',false,'pending_prize',true,'paid',false,'prize_chips',pending.amount,
       'error',CASE WHEN (pending.decision->>'all')::boolean THEN 'Choose Drop All To Retry Your Reserved Prize'
                    ELSE 'Choose Drop One To Retry Your Reserved Prize' END);
   END IF;
 END IF;
 total:=jsonb_array_length(s.sealed_result->'drops');
 target:=CASE WHEN p_all THEN total ELSE s.released_count+1 END;
 -- The final release also posts any batch-wide guarantee uplift exactly once.
 IF target=total THEN amount:=(s.sealed_result->>'payout_chips')::numeric-s.released_chips;
 ELSE SELECT (s.sealed_result->'drops'->s.released_count->>'payout_chips')::numeric INTO amount; END IF;
 IF amount>0 THEN
  -- Games admit and settle with the pool locked before any paying wallet.
  PERFORM 1 FROM public.diamond_game_pools WHERE host_id=a.host_id AND game='plinko' FOR UPDATE;
  BEGIN
  PERFORM public.fn_diamond_game_pay_chips('plinko_prize',a.host_id,a.host_kind,s.club_id,s.user_id,amount,
    'plinko-drop:'||p_award_id||':'||target,'Diamond Spins Plinko Drop',jsonb_build_object('bonus_id',s.sealed_result->>'id','from_drop',s.released_count+1,'to_drop',target));
  EXCEPTION WHEN SQLSTATE 'PMW01' THEN
    GET STACKED DIAGNOSTICS reason=PG_EXCEPTION_DETAIL;
    RETURN public.fn_midway_prize_wait(reason,jsonb_build_object('request',p_request_id,'all',p_all));
  END;
  UPDATE public.diamond_game_pools SET chips_paid=chips_paid+amount,reserved_chips=reserved_chips-amount,updated_at=now() WHERE host_id=a.host_id AND game='plinko';
 END IF;
 UPDATE public.wheel_plinko_sessions SET released_count=target,released_chips=released_chips+amount,complete=(target=total) WHERE award_id=p_award_id;
 -- PLINKO_ONE_NOTICE_20261223: the last ball ends the game, however it was dropped.
 IF target=total THEN PERFORM public.fn_ca_promo_plinko_notice(p_award_id,'received'); END IF;
 result:=public.fn_wheel_plinko_progress(p_award_id,s.club_id)||jsonb_build_object('operation_chips',amount);
 INSERT INTO public.wheel_plinko_releases VALUES(p_award_id,p_request_id,p_all,result);
 IF pending.prize_key IS NOT NULL AND (pending.decision->>'request')::uuid<>p_request_id THEN
   INSERT INTO public.wheel_plinko_releases VALUES(p_award_id,(pending.decision->>'request')::uuid,p_all,result);
 END IF;
 RETURN result;
END $function$;

SET check_function_bodies=on;

CREATE OR REPLACE FUNCTION public.fn_diamond_game_state(p_club_id uuid, p_game text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_host uuid; v_kind text;
  cfg public.diamond_game_configs%ROWTYPE;
  pool public.diamond_game_pools%ROWTYPE;
  v_rate integer := public.fn_ca_bridge_rate();
  v_bank numeric := 0;
  v_diamonds numeric := 0; v_purchased bigint := 0; v_spendable bigint := 0;
  v_today integer := 0; v_last timestamptz; v_wait integer := 0;
  v_member boolean := false; v_member_chips numeric;
  v_frozen boolean;
  v_bets jsonb; v_tables jsonb; v_open jsonb;
  r public.crash_rounds;
BEGIN
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Sign In To Play');
  END IF;
  IF p_game IS NULL OR p_game NOT IN ('plinko', 'crash', 'crossing', 'mines') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Game Does Not Exist');
  END IF;
  SELECT h.host_id, h.host_kind INTO v_host, v_kind FROM public.fn_wheel_host(p_club_id) h;
  IF v_host IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Club Could Not Be Found');
  END IF;
  SELECT * INTO cfg FROM public.diamond_game_configs WHERE host_id = v_host AND game = p_game;
  IF cfg.host_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'available', false, 'reason', 'not_configured',
                              'game', p_game, 'host_id', v_host, 'host_kind', v_kind);
  END IF;

  -- Time settles what it has decided before anybody reads the headroom.
  IF p_game = 'crash' THEN
    PERFORM 1 FROM public.diamond_game_configs WHERE host_id = v_host AND game = 'crash' FOR UPDATE;
    PERFORM public.fn_crash_settle_decided(v_host);
    SELECT * INTO r FROM public.crash_rounds c WHERE c.host_id = v_host AND c.club_id=p_club_id AND c.user_id = v_user AND c.status = 'open'
     ORDER BY c.started_at DESC LIMIT 1;
    IF r.id IS NOT NULL THEN
      v_open := public.fn_crash_round_result(r);
    END IF;
  END IF;
  SELECT * INTO pool FROM public.diamond_game_pools WHERE host_id = v_host AND game = p_game;

  -- The bank a prize comes out of is the host's PROMO WALLET (Dan 2026-09-10).
  -- Cover: the promo wallet the payouts come out of first, and the host's own
  -- chip bank standing behind it (Dan 2026-09-10).
  v_bank := public.fn_diamond_game_cover(v_host, v_kind);

  -- Every bet option with the cap the pool can promise on it right now.
  SELECT jsonb_agg(jsonb_build_object(
           'bet_diamonds', b, 'bet_chips', round(b::numeric / v_rate, 2),
           'cap_cents', public.fn_diamond_game_cap_cents(cfg, pool, v_bank, b::numeric / v_rate, cfg.max_multiplier_cents),
           'playable', public.fn_diamond_game_cap_cents(cfg, pool, v_bank, b::numeric / v_rate, cfg.max_multiplier_cents) >= 101)
         ORDER BY b)
    INTO v_bets
    FROM unnest(cfg.bet_options) b
   WHERE b BETWEEN cfg.min_bet_diamonds AND cfg.max_bet_diamonds;

  IF p_game = 'plinko' THEN
    SELECT jsonb_agg(jsonb_build_object(
             'version', t.version, 'name', t.name, 'rows', t.board_rows,
             'multipliers_cents', to_jsonb(t.multipliers_cents),
             'max_multiplier_cents', t.max_multiplier_cents,
             'sd_chips', t.sd_chips)
           ORDER BY t.version)
      INTO v_tables
      FROM public.plinko_tables t WHERE t.activated_at IS NOT NULL;
  END IF;

  SELECT COALESCE(p.diamonds, 0) INTO v_diamonds FROM public.profiles p WHERE p.id = v_user;
  v_purchased := public.fn_wheel_purchased_balance(v_user);
  v_spendable := CASE WHEN cfg.purchased_only THEN LEAST(v_diamonds, v_purchased)::bigint ELSE v_diamonds::bigint END;

  SELECT count(*)::integer,max(created_at) INTO v_today,v_last FROM public.diamond_game_round_book
   WHERE host_id=v_host AND user_id=v_user AND game=p_game
   AND (created_at AT TIME ZONE 'America/Chicago')::date=(now() AT TIME ZONE 'America/Chicago')::date;
  IF v_last IS NOT NULL THEN
    v_wait := GREATEST(0, cfg.min_seconds_between_rounds - floor(extract(epoch FROM (now() - v_last)))::integer);
  END IF;
  SELECT true, COALESCE(cm.chip_balance, 0) INTO v_member, v_member_chips
    FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = v_user
     AND COALESCE(cm.status, 'active') IN ('active', 'approved') LIMIT 1;
  v_frozen := public.fn_platform_frozen()
           OR EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope = p_game AND f.cleared_at IS NULL);

  RETURN jsonb_build_object(
    'ok', true, 'available', cfg.enabled AND public.fn_diamond_spins_owner_agreed(v_host,v_kind), 'game', p_game, 'host_id', v_host, 'host_kind', v_kind, 'club_id', p_club_id,
    'config', jsonb_build_object(
      'diamonds_per_chip', v_rate, 'min_bet_diamonds', cfg.min_bet_diamonds, 'max_bet_diamonds', cfg.max_bet_diamonds,
      'exposure_allowance_chips', cfg.exposure_allowance_chips, 'cap_fraction', cfg.cap_fraction,
      'max_multiplier_cents', cfg.max_multiplier_cents, 'growth_k', cfg.growth_k, 'payout_version', CASE WHEN p_game = 'crash' THEN 7 END,
      'purchased_only', cfg.purchased_only, 'max_rounds_per_player_per_day', cfg.max_rounds_per_player_per_day,
      'min_seconds_between_rounds', cfg.min_seconds_between_rounds),
    'bets', COALESCE(v_bets, '[]'::jsonb),
    'tables', COALESCE(v_tables, '[]'::jsonb),
    'open_round', v_open,
    'pool', jsonb_build_object(
      'rounds', COALESCE(pool.rounds, 0), 'intake_diamonds', COALESCE(pool.intake_diamonds, 0),'wheel_allocated_diamonds',COALESCE(pool.wheel_allocated_diamonds,0),
      'chips_paid', COALESCE(pool.chips_paid, 0),
      'reserved_chips', COALESCE(pool.reserved_chips, 0),
      'intake_chips', round(COALESCE((pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0)), 0)::numeric / v_rate, 2),
      'promo_wallet_chips', public.fn_diamond_game_promo(v_host, v_kind),
      'bank_chips', public.fn_diamond_game_bank(v_host, v_kind),
      'cover_chips', v_bank,
      'headroom_chips', round((COALESCE(pool.intake_diamonds, 0)+COALESCE(pool.wheel_allocated_diamonds,0))::numeric / v_rate, 2) + cfg.exposure_allowance_chips - COALESCE(pool.chips_paid, 0) - COALESCE(pool.reserved_chips, 0),
      'realized_rtp', CASE WHEN COALESCE((pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0)), 0) > 0
                           THEN round(COALESCE(pool.chips_paid, 0) / ((pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0))::numeric / v_rate), 4) END),
    'player', jsonb_build_object(
      'diamonds', v_diamonds, 'purchased_available', v_purchased, 'spendable', v_spendable,
      'rounds_today', v_today, 'seconds_until_next', v_wait,
      -- The same one figure the wheel shows, from the same helper.
      'diamonds_today', public.fn_diamond_games_spent_today(v_host, v_user),
      'is_member', COALESCE(v_member, false), 'member_chips', v_member_chips),
    'frozen', v_frozen);
END $function$;
