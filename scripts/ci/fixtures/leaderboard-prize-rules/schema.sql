-- Production's own payout owners and the columns they read (2026-12-30), with
-- the board readers and unrelated services replaced by small stand-ins, so one
-- union prize week can be settled end to end on a throwaway server.

do $$ begin create role anon; exception when others then null; end $$; do $$ begin create role authenticated; exception when others then null; end $$; do $$ begin create role service_role; exception when others then null; end $$;
create schema auth; create schema smarter_private; create schema cron;
create table cron.job(jobname text,schedule text,command text,active boolean default true);
create function cron.schedule(a text,b text,c text) returns bigint language sql as $$insert into cron.job(jobname,schedule,command) values(a,b,c); select 1::bigint$$;
create function auth.uid() returns uuid language sql stable as $$select nullif(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub','')::uuid$$;
create function auth.role() returns text language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role'$$;
set check_function_bodies=off;
create function public.tnow() returns timestamptz language sql stable as $$select coalesce(nullif(current_setting('t.now',true),'')::timestamptz, now())$$;
CREATE TABLE public.anti_cheat_exemptions (player_id uuid, flag_type text, reason text, created_at timestamp with time zone default now());
CREATE TABLE public.anti_cheat_flags (id uuid default gen_random_uuid(), player_id uuid, club_id uuid, table_id uuid, flag_type text, reason text, severity text, status text, reviewed_by uuid, reviewed_at timestamp with time zone, review_notes text, flagged_at timestamp with time zone default now(), created_at timestamp with time zone default now());
CREATE TABLE public.club_leaderboard_settings (club_id uuid, payout_currency text, weekly_prizes jsonb, monthly_prizes jsonb, created_at timestamp with time zone default now(), updated_at timestamp with time zone default now(), rewards_enabled boolean, payout_metric text, funding_owner_type text, funding_union_id uuid, suggestion_key text, setup_completed_at timestamp with time zone, setup_completed_by uuid, updated_by uuid);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text, agent_id uuid, joined_at timestamp with time zone default now(), parent_agent_id uuid, invited_by uuid, notes text, last_active_at timestamp with time zone, created_at timestamp with time zone default now(), updated_at timestamp with time zone default now(), is_bot boolean, status text, chip_balance numeric, diamonds integer, is_active boolean, orange_ball_status text, rank_level integer, credit_limit numeric, credit_used numeric, nickname text, last_active timestamp with time zone default now(), tier text, trust_score integer, sessions_played integer, promo_balance numeric, chips_won bigint, chips_lost bigint, commission_rate numeric, rakeback_rate numeric, hands_played integer, total_rake_paid bigint, biggest_pot bigint, locked_chips integer, player_rakeback_pct numeric, held_chips numeric, display_name text, is_prepaid boolean, promo_received_total numeric, promo_wagered numeric, promo_playthrough_required numeric, missions_completed integer, membership_lifecycle_status text, departed_at timestamp with time zone, departed_by uuid, departure_reason text, player_rakeback_explicit boolean);
CREATE TABLE public.clubs (id uuid, name text, description text, owner_id uuid, created_at timestamp with time zone default now(), is_union boolean, club_id integer, avatar_url text, is_public boolean, requires_approval boolean, gps_restricted boolean, settings jsonb, updated_at timestamp with time zone default now(), union_id uuid, color_theme text, slug text, chip_treasury numeric, total_rake numeric, online_count integer, game_types text[], member_count integer, table_count integer, promo_balance numeric, code text, rake_percent numeric, rake_cap_bb numeric, max_tables integer, max_members integer, status text, hands_played bigint, logo_url text, banner_url text, game_variants text[], settlement_locked boolean, settlement_locked_until timestamp with time zone, auto_settlement_enabled boolean, auto_settlement_day text, auto_settlement_hour integer, club_commission_rate numeric, insurance_balance numeric, bbj_enabled boolean, player_level integer, hierarchy_level integer, level integer, player_threshold_current integer, player_threshold_next integer, hierarchy_units numeric, hierarchy_units_rounded_up integer, hierarchy_threshold_current integer, hierarchy_threshold_next integer, tags text[], average_rating numeric, game_type text, settlement_lock_until timestamp with time zone, card_image_url text, active_players integer, default_rake_percent numeric, rake_cap numeric, min_buyin_bb integer, max_buyin_bb integer, allow_straddle boolean, allow_run_it_twice boolean, allow_rabbit_hunt boolean, logo text, is_private boolean, min_buy_in numeric, max_buy_in numeric, default_game_type text, allow_insurance boolean, auto_approve_agents boolean, auto_settlement boolean, active_tables integer, admin_count integer, super_agent_count integer, agent_count integer, chip_pool numeric, bbj_rake_enabled boolean, spins_enabled boolean, spins_preseed_amount integer, spins_wallet_funding text, ticker_enabled boolean, guarantee_treasury_floor numeric, guarantee_enforcement_enabled boolean, tagline text, opening_checklist_started_at timestamp with time zone, lobby_message text, lobby_message_updated_at timestamp with time zone, message_revision bigint, lifecycle_status text, retired_at timestamp with time zone, retired_by uuid, retirement_reason text, asset text, is_platform boolean, hit_run_enabled boolean, hit_run_hands integer);
CREATE TABLE public.financial_alerts (id uuid default gen_random_uuid(), severity text, source text, message text, context jsonb, resolved boolean default false, resolved_at timestamp with time zone, created_at timestamp with time zone default now(), resolved_by uuid, resolution text);
CREATE TABLE public.leaderboard_payout_batches (id uuid default gen_random_uuid(), club_id uuid, period text, period_start date, period_end date, metric text, program_id uuid, program_version integer, program_hash text, funding_owner_type text, funding_union_id uuid, total_paid numeric, seed_funded numeric, promo_funded numeric, overlay_funded numeric, winner_count integer, settled_at timestamp with time zone default now(), tie_policy text);
CREATE TABLE public.leaderboard_payout_corrections (id uuid, batch_id uuid, club_id uuid, period text, period_start date, period_end date, reason text, funding_union_id uuid, total_paid numeric, winner_count integer, basis jsonb, basis_hash text, winners jsonb, winners_hash text, recorded_at timestamp with time zone default now());
CREATE TABLE public.leaderboard_payout_failures (id bigint, club_id uuid, period text, period_start date, error_message text, failed_at timestamp with time zone default now(), error_code text, attempt_count integer, first_failed_at timestamp with time zone default now(), resolved_at timestamp with time zone, resolution text);
CREATE TABLE public.leaderboard_payouts (id uuid default gen_random_uuid(), club_id uuid, period text, metric text, start_date timestamp with time zone, end_date timestamp with time zone, user_id uuid, rank integer, payout_amount numeric, payout_currency text, awarded_at timestamp with time zone default now(), batch_id uuid);
CREATE TABLE public.leaderboard_reward_program_versions (id uuid default gen_random_uuid(), club_id uuid, version integer, operation_id uuid, status text, rewards_enabled boolean, payout_currency text, payout_metric text, weekly_prizes jsonb, monthly_prizes jsonb, suggestion_key text, funding_owner_type text, funding_union_id uuid, weekly_effective_from date, monthly_effective_from date, published_at timestamp with time zone default now(), published_by uuid, supersedes_program_id uuid, program_hash text, overlay_enabled boolean);
CREATE TABLE public.leaderboard_round_basis_receipts (club_id uuid, period text, period_start date, period_end date, program_id uuid, program_version integer, program_hash text, metric text, basis_version text, basis jsonb, basis_hash text, selected_board jsonb, selected_board_hash text, winners jsonb, winners_hash text, recorded_at timestamp with time zone);
CREATE TABLE public.notifications (id uuid default gen_random_uuid(), user_id uuid, type text, title text, message text, data jsonb, read boolean, created_at timestamp with time zone default now(), updated_at timestamp with time zone default now(), is_read boolean, action_url text, metadata jsonb, actor_id uuid, link text, read_at timestamp with time zone);
CREATE TABLE public.profiles (id uuid, full_name text, display_name text, first_name text, last_name text, username text, email text, phone text, bio text, city text, state text, alias text, avatar_url text, role text, status text, is_vip boolean, is_horse boolean, is_admin boolean, is_online boolean, player_number text, diamonds bigint, diamond_balance bigint, diamond_multiplier numeric, level integer, tier text, skill_tier text, login_streak integer, streak_days integer, settings jsonb, preferences jsonb, social_page_id uuid, favorite_venue uuid, home_poker_club uuid, referred_by uuid, friends_count integer, hendon_total_cashes integer, hendon_total_earnings numeric, email_verified boolean, phone_verified boolean, onboarding_complete boolean, last_login timestamp with time zone default now(), last_login_date date, last_seen timestamp with time zone default now(), created_at timestamp with time zone default now(), updated_at timestamp with time zone default now(), training_view_mode text, last_trivia_date date, trivia_streak integer, trivia_high_score integer, total_hands_played integer, notification_token text, referral_code text, horse_status character varying, horse_profile jsonb, sounds_enabled boolean, vibrations_enabled boolean, show_stack_bb boolean, birth_year integer, favorite_hand_type text, card_back_preference text, country text, website text, twitter text, instagram text, hendon_url text, favorite_game text, favorite_hand text, home_casino text, cover_photo_url text, favorite_hand_plo text, app_settings jsonb, display_name_preference text, cover_photo_position text, tiktok text, telegram text, birthday date, hendon_biggest_cash numeric, use_real_name boolean, streak_count integer, access_tier text, vip_tier text, vip_expires_at timestamp with time zone, last_active timestamp with time zone default now(), poker_near_me_preferences jsonb, can_review boolean, deleted_reviews_count integer, kyc_status text, kyc_provider text, kyc_inquiry_id text, kyc_completed_at timestamp with time zone, kyc_rejection_reason text, age_verified boolean, age_verified_at timestamp with time zone, jurisdiction_country text, mfa_required boolean, hub_preferences jsonb, friend_preferences jsonb, store_preferences jsonb, messenger_preferences jsonb, reels_preferences jsonb, over_18_attested_at timestamp with time zone, jurisdiction_region text, jurisdiction_acknowledged_at timestamp with time zone, home_games_onboarded_at timestamp with time zone, social_profile_completed boolean, is_farming_flagged boolean, stripe_customer_id text, club_arena_tos_accepted_at timestamp with time zone, bankroll_preferences jsonb, memory_games_preferences jsonb, news_preferences jsonb, video_library_preferences jsonb, memory_elo integer, arena_avatar_url text, equipped_frame text, equipped_aura text, use_avatar_as_profile_pic boolean, status_text text, player_tags text[], vip_lifetime_card_purchase_id uuid, lifetime_vip_since timestamp with time zone, trivia_preferences jsonb, trivia_preferences_revision bigint, vip_gift_id uuid, club_arena_tos_revision text);
CREATE TABLE public.union_clubs (id uuid default gen_random_uuid(), union_id uuid, club_id uuid, joined_at timestamp with time zone default now(), club_commission_rate numeric, rate_cash numeric, rate_mtt numeric, rate_sng numeric, rate_spin numeric, rate_satellite numeric);
CREATE TABLE public.union_wallets (id uuid default gen_random_uuid(), union_id uuid, chip_balance numeric, rake_wallet numeric, bbj_wallet numeric, promo_wallet numeric, insurance_wallet numeric, total_rake_collected numeric, total_settlements numeric, updated_at timestamp with time zone default now(), created_at timestamp with time zone default now(), spin_reserve_wallet numeric);
CREATE TABLE public.unions (id uuid default gen_random_uuid(), name text, description text, owner_id uuid, avatar_url text, is_public boolean, member_count integer, club_count integer, total_rake numeric, settings jsonb, created_at timestamp with time zone default now(), updated_at timestamp with time zone default now(), union_code integer, main_bbj_balance numeric, backup_bbj_balance numeric, promo_fund_balance numeric, code text, insurance_balance numeric, chip_balance numeric, rake_wallet numeric, bbj_wallet numeric, promo_wallet numeric, auto_settlement boolean, level integer, player_level integer, hierarchy_level integer, total_players integer, total_admins integer, total_super_agents integer, total_agents integer, hierarchy_units numeric, hierarchy_units_rounded_up integer, player_threshold_current integer, player_threshold_next integer, hierarchy_threshold_current integer, hierarchy_threshold_next integer, promo_funded_from_bbj numeric, promo_funded_from_bank numeric, slug text);
CREATE TABLE public.wallet_credit_idempotency (key text, user_id uuid, amount numeric, created_at timestamp with time zone default now());
ALTER TABLE leaderboard_payout_batches ADD PRIMARY KEY(id), ADD CHECK (total_paid = seed_funded+promo_funded+overlay_funded), ADD UNIQUE(club_id,period,period_start); ALTER TABLE leaderboard_payouts ADD UNIQUE(batch_id,user_id); ALTER TABLE notifications ADD PRIMARY KEY(id); ALTER TABLE wallet_credit_idempotency ADD PRIMARY KEY(key); ALTER TABLE leaderboard_payout_failures ALTER id SET NOT NULL, ALTER id ADD GENERATED ALWAYS AS IDENTITY, ADD UNIQUE(club_id,period,period_start);
CREATE OR REPLACE FUNCTION public.fn_anti_cheat_is_staff(p_player uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.profiles p
    where p.id = p_player
      and (coalesce(p.is_admin,false)
           or lower(coalesce(p.role,'')) in ('admin','god','super_admin','superadmin','owner','staff'))
  );
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_ordinal(p_n integer)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p_n::text || CASE
    WHEN p_n % 100 IN (11,12,13) THEN 'th'
    WHEN p_n % 10 = 1 THEN 'st'
    WHEN p_n % 10 = 2 THEN 'nd'
    WHEN p_n % 10 = 3 THEN 'rd'
    ELSE 'th' END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_credit_and_log(p_user_id uuid, p_amount numeric, p_idempotency_key text, p_category text, p_description text, p_related_entity_id uuid DEFAULT NULL::uuid, p_wallet_type text DEFAULT 'PLAYER'::text, p_table_id uuid DEFAULT NULL::uuid, p_hand_id uuid DEFAULT NULL::uuid, p_payout_position integer DEFAULT NULL::integer, p_payout_source text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_original_ledger uuid; v_original_wallet uuid;
  v_diamond boolean := false;  -- DIAMOND PHASE 8
  v_credited boolean;
  v_ledger_cat text;
  v_t record;
  v_field integer;
  v_shape_source text;
  v_shape_place integer;
  v_payout_source text;
  v_payout_place integer;
  v_payout_id uuid;
  v_existing_key record;
  v_key_existed boolean := false;
  v_evidence_count integer;
  v_prev_cp text;
  v_prev_cp_entity text;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'fn_credit_and_log requires a user id' USING ERRCODE = '22004';
  END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 THEN
    RAISE EXCEPTION 'fn_credit_and_log requires an idempotency key' USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL
     OR p_amount::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_amount <= 0
     OR p_amount IS DISTINCT FROM round(p_amount, 2) THEN
    RAISE EXCEPTION
      'fn_credit_and_log requires a finite positive whole-cent amount (got %)',
      p_amount USING ERRCODE = '22003';
  END IF;

  SELECT k.user_id, k.amount INTO v_existing_key
    FROM public.wallet_credit_idempotency k
   WHERE k.key = p_idempotency_key;
  v_key_existed := FOUND;
  IF v_key_existed
     AND (v_existing_key.user_id IS DISTINCT FROM p_user_id
       OR v_existing_key.amount IS NULL
       OR v_existing_key.amount::text IN ('NaN', 'Infinity', '-Infinity')
       OR v_existing_key.amount IS DISTINCT FROM p_amount) THEN
    RAISE EXCEPTION 'idempotency key % belongs to a different credit',
      p_idempotency_key USING ERRCODE = '23505';
  END IF;

  v_ledger_cat := CASE lower(COALESCE(p_category, ''))
                    WHEN 'prize' THEN 'tournament_prize'
                    WHEN 'buyin' THEN 'tournament_buyin'
                    WHEN '' THEN 'adjustment'
                    ELSE lower(p_category)
                  END;

  -- Resolve mandatory evidence before the wallet move. Explicit obligation
  -- metadata wins; legacy owner-only callers may still classify their key.
  IF lower(COALESCE(p_category, '')) = 'prize' THEN
    IF p_related_entity_id IS NULL THEN
      RAISE EXCEPTION 'a tournament prize requires a tournament id'
        USING ERRCODE = '23502';
    END IF;
    SELECT t.id, t.tournament_type, t.prize_pool, t.payout_structure
      INTO v_t FROM public.tournaments t
     WHERE t.id = p_related_entity_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'tournament % does not exist for prize evidence',
        p_related_entity_id USING ERRCODE = '23503';
    END IF;
    SELECT s.source, s.place INTO v_shape_source, v_shape_place
      FROM public.fn_tournament_payout_shape(p_idempotency_key) s;
    v_payout_source := COALESCE(NULLIF(btrim(p_payout_source), ''),
                                v_shape_source);
    -- A payment whose kind is unknown is not allowed to move. This check is
    -- deliberately before fn_credit_player_wallet_once: the payout row and
    -- wallet credit are one transaction, but rejecting the unnamed path here
    -- also prevents an older catch-and-alert writer from ever treating a
    -- missing classification as non-fatal.
    IF v_payout_source IS NULL THEN
      RAISE EXCEPTION
        'tournament prize % has no recognized payout source',
        p_idempotency_key USING ERRCODE = '22023';
    END IF;
    IF v_payout_source NOT IN (
      'structure','reconcile','hu_shortfall','bounty','bounty_residual',
      'own_bounty','late_reg_adjustment','clawback','final_table_deal',
      'mystery_bounty','mystery_bounty_residual','spin_backpay',
      'overlay_backpay','bubble_protection','satellite_remainder',
      'satellite_seat','satellite_ticket','finish_position_correction','operator_abort_equal_share'
    ) THEN
      RAISE EXCEPTION
        'tournament prize % supplied unknown payout source %',
        p_idempotency_key, v_payout_source USING ERRCODE = '22023';
    END IF;
    v_payout_place := COALESCE(p_payout_position, v_shape_place);
    IF v_payout_place IS NOT NULL AND v_payout_place <= 0 THEN
      RAISE EXCEPTION 'prize evidence has invalid finish position %', v_payout_place
        USING ERRCODE = '22023';
    END IF;
    IF v_payout_source = 'structure' AND v_payout_place IS NULL THEN
      RAISE EXCEPTION 'a structure prize requires a finish position'
        USING ERRCODE = '23502';
    END IF;
    SELECT count(*) INTO v_field FROM public.tournament_players
     WHERE tournament_id = v_t.id;
  END IF;

  PERFORM set_config('app.ledger_category', v_ledger_cat, true);
  IF p_related_entity_id IS NOT NULL THEN
    PERFORM set_config('app.ledger_tournament', p_related_entity_id::text, true);
  END IF;
  v_prev_cp := current_setting('app.ledger_counterparty', true);
  v_prev_cp_entity := current_setting('app.ledger_counterparty_entity', true);
  IF p_related_entity_id IS NOT NULL
     AND v_ledger_cat IN ('tournament_prize','bounty','refund','tournament_refund') THEN
    PERFORM set_config('app.ledger_counterparty', 'prize_liability', true);
    PERFORM set_config('app.ledger_counterparty_entity', p_related_entity_id::text, true);
  END IF;

  -- DIAMOND PHASE 8: a Diamond event pays from its own custody, never from a
  -- club chip wallet. Same key, same obligation, same evidence row below.
  v_diamond := p_related_entity_id IS NOT NULL AND public.fn_poker_diamond_tournament(p_related_entity_id);
  IF v_diamond THEN
    -- DIAMOND PHASE 11: the payer answers a retry with its first receipt
    -- (true), so its answer no longer says whether THIS call paid. The key the
    -- payer names when it pays does: the call that paid writes the evidence
    -- below, and a retry takes the replay verification that follows, as before.
    PERFORM set_config('app.diamond_tournament_pay_claimed', '', true);
    IF public.fn_poker_diamond_tournament_pay(
         p_user_id, p_amount, p_idempotency_key, p_category, p_related_entity_id, p_description) IS NOT TRUE THEN
      RAISE EXCEPTION 'diamond tournament payment % answered no receipt', p_idempotency_key USING ERRCODE = 'P0404';
    END IF;
    v_credited := current_setting('app.diamond_tournament_pay_claimed', true) IS NOT DISTINCT FROM p_idempotency_key;
  ELSE
  PERFORM set_config('app.pnl_tournament_credit_ledger','',true);
  v_credited := public.fn_credit_player_wallet_once(
    p_user_id, p_amount, p_idempotency_key);
  v_original_ledger:=NULLIF(current_setting('app.pnl_tournament_credit_ledger',true),'')::uuid;
  END IF;

  PERFORM set_config('app.ledger_category', '', true);
  PERFORM set_config('app.ledger_tournament', '', true);
  PERFORM set_config('app.ledger_counterparty', COALESCE(v_prev_cp, ''), true);
  PERFORM set_config('app.ledger_counterparty_entity', COALESCE(v_prev_cp_entity, ''), true);

  IF NOT v_credited THEN
    -- The first snapshot is not authoritative here. Two same-key transactions
    -- can both see no row; the loser then waits on the unique index inside
    -- fn_credit_player_wallet_once and returns FALSE after the winner commits.
    -- Re-read in a new statement snapshot, after that wait, and accept only the
    -- exact committed key. A genuinely orphaned or mismatched claim still
    -- aborts the outer transaction.
    SELECT k.user_id, k.amount INTO v_existing_key
      FROM public.wallet_credit_idempotency k
     WHERE k.key = p_idempotency_key
     FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION
        'wallet credit % claimed its key but did not credit a wallet',
        p_idempotency_key USING ERRCODE = 'P0404';
    END IF;
    IF v_existing_key.user_id IS DISTINCT FROM p_user_id
       OR v_existing_key.amount IS NULL
       OR v_existing_key.amount::text IN ('NaN', 'Infinity', '-Infinity')
       OR v_existing_key.amount IS DISTINCT FROM p_amount THEN
      RAISE EXCEPTION 'idempotency key % belongs to a different credit',
        p_idempotency_key USING ERRCODE = '23505';
    END IF;
    IF lower(COALESCE(p_category, '')) = 'prize' THEN
      SELECT count(*) INTO v_evidence_count
        FROM public.tournament_payouts tp
       WHERE tp.idempotency_key = p_idempotency_key
         AND tp.tournament_id = p_related_entity_id
         AND tp.user_id = p_user_id
         AND tp.amount = p_amount
         AND tp."position" IS NOT DISTINCT FROM v_payout_place
         AND tp.source IS NOT DISTINCT FROM v_payout_source;
      IF v_evidence_count <> 1 THEN
        RAISE EXCEPTION
          'prize replay % has % exact payout rows, expected one',
          p_idempotency_key, v_evidence_count USING ERRCODE = 'P0404';
      END IF;
    END IF;
    RETURN false;
  END IF;

  IF NOT v_diamond THEN -- DIAMOND PHASE 8: wallet_transactions is the chip receipt
  PERFORM public.log_wallet_transaction(
    p_user_id, p_wallet_type, p_amount, 'credit', p_category, p_description,
    p_table_id, p_hand_id, p_related_entity_id);
  v_original_wallet:=NULLIF(current_setting('app.pnl_tournament_wallet_tx',true),'')::uuid;
  END IF;

  IF lower(COALESCE(p_category, '')) = 'prize' THEN
    INSERT INTO public.tournament_payouts
      (tournament_id, user_id, "position", amount, source, idempotency_key,
       paid_at, tournament_type, field_size, prize_pool, payout_structure,
       recorded_by)
    VALUES
      (v_t.id, p_user_id, v_payout_place, p_amount, v_payout_source,
       p_idempotency_key, now(), v_t.tournament_type, v_field, v_t.prize_pool,
       CASE WHEN v_t.payout_structure IS NULL THEN NULL
            ELSE jsonb_build_object('payout_structure', v_t.payout_structure) END,
       'credit_and_log')
    RETURNING id INTO v_payout_id;

    IF v_payout_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.tournament_payouts tp
       WHERE tp.id = v_payout_id
         AND tp.idempotency_key = p_idempotency_key
         AND tp.tournament_id = p_related_entity_id
         AND tp.user_id = p_user_id
         AND tp.amount = p_amount
         AND tp."position" IS NOT DISTINCT FROM v_payout_place
         AND tp.source IS NOT DISTINCT FROM v_payout_source
    ) THEN
      RAISE EXCEPTION 'prize % could not verify its payout evidence',
        p_idempotency_key USING ERRCODE = 'P0404';
    END IF;
  END IF;
  IF NOT v_diamond AND p_related_entity_id IS NOT NULL
     AND v_ledger_cat IN ('tournament_prize','bounty','refund','tournament_refund') THEN
    PERFORM public.fn_ca_record_tournament_accounting_credit(p_idempotency_key,
      p_related_entity_id,p_user_id,p_amount,v_original_ledger,v_original_wallet,v_payout_id);
  END IF;
  RETURN true;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_credit_player_wallet_once(p_user_id uuid, p_amount numeric, p_idempotency_key text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_inserted integer; v_tourn uuid; v_club uuid; v_balance numeric;
  v_is_tournament boolean := false; v_has_any_club boolean;
  v_fallback uuid;
BEGIN
    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO wallet_credit_idempotency (key, user_id, amount)
        VALUES (p_idempotency_key, p_user_id, p_amount)
        ON CONFLICT (key) DO NOTHING;
        GET DIAGNOSTICS v_inserted = ROW_COUNT;
        -- FALSE, not void: the caller needs to know it must NOT write a
        -- ledger row for a credit somebody else already made.
        IF v_inserted = 0 THEN RETURN false; END IF;
    END IF;

    /* THE CALLER NAMES WHERE THE CHIPS COME FROM (2026-10-02,
       20261002140203). This primitive credits a wallet for a door it does
       not know (fn_credit_and_log, which declares, is its live caller).
       Without a declared counterparty the club_members journal books the leg
       against settlement_suspense and the commit check refuses the
       transaction; say so here, by name, before anything moves. */
    IF NULLIF(current_setting('app.ledger_counterparty', true), '') IS NULL
       AND COALESCE(current_setting('app.ledger_autoskip_club_members', true), '') <> '1' THEN
      RAISE EXCEPTION 'fn_credit_player_wallet_once_requires_a_declared_counterparty'
        USING ERRCODE = '23514',
              DETAIL  = 'a player wallet credit with no app.ledger_counterparty would be journalled against settlement_suspense',
              HINT    = 'The calling door declares where the chips come from (fn_ca_declare_ledger) before it calls, or stands the club_members journal down and writes its own leg.';
    END IF;

    IF p_idempotency_key IS NOT NULL AND p_idempotency_key LIKE 'tourney:%' THEN
      v_is_tournament := true;
      BEGIN
        v_tourn := (split_part(p_idempotency_key, ':', 2))::uuid;
      EXCEPTION WHEN OTHERS THEN v_tourn := NULL;
      END;
      IF v_tourn IS NOT NULL THEN
        SELECT tp.club_id INTO v_club FROM tournament_players tp
         WHERE tp.tournament_id = v_tourn AND tp.user_id = p_user_id LIMIT 1;
        IF v_club IS NULL THEN
          SELECT t.club_id INTO v_club FROM tournaments t WHERE t.id = v_tourn;
          v_club := COALESCE(public.fn_player_home_club(p_user_id, NULL), v_club);
        END IF;
      END IF;
    END IF;

    IF v_club IS NULL THEN
      v_club := public.fn_player_home_club(p_user_id, NULL);
    END IF;

    IF v_club IS NOT NULL THEN
      PERFORM public.fn_ensure_club_wallet(p_user_id, v_club);
      UPDATE club_members
         SET chip_balance = COALESCE(chip_balance, 0) + p_amount, updated_at = NOW()
       WHERE user_id = p_user_id AND club_id = v_club
       RETURNING chip_balance INTO v_balance;
      IF v_balance IS NOT NULL THEN RETURN true; END IF;
    END IF;

    /* ZERO-DRIFT (2026-08-31): cross-club tournament entry - the stamped club
       holds no wallet for this player. Follow the money home instead of
       refusing a prize the pool already owes. */
    IF v_is_tournament AND v_tourn IS NOT NULL THEN
      SELECT ct.club_id INTO v_fallback
        FROM chip_transactions ct
        JOIN tournaments t ON t.id = v_tourn
       WHERE ct.from_user_id = p_user_id
         AND ct.transaction_type = 'tournament_buyin'
         AND ct.notes = 'Tournament buy-in: ' || t.name
         AND ct.created_at > COALESCE(t.started_at, t.created_at, now()) - interval '7 days'
         AND EXISTS (SELECT 1 FROM club_members m
                      WHERE m.user_id = p_user_id AND m.club_id = ct.club_id)
       ORDER BY ct.created_at DESC LIMIT 1;
      IF v_fallback IS NULL THEN
        v_fallback := public.fn_player_home_club(p_user_id, NULL);
      END IF;
      IF v_fallback IS NULL THEN
        SELECT m.club_id INTO v_fallback
          FROM club_members m
         WHERE m.user_id = p_user_id
           AND COALESCE(m.status, 'active') IN ('active','approved')
         ORDER BY COALESCE(m.chip_balance, 0) DESC, m.club_id LIMIT 1;
      END IF;
      IF v_fallback IS NOT NULL AND v_fallback IS DISTINCT FROM v_club THEN
        PERFORM public.fn_ensure_club_wallet(p_user_id, v_fallback);
        UPDATE club_members
           SET chip_balance = COALESCE(chip_balance, 0) + p_amount, updated_at = NOW()
         WHERE user_id = p_user_id AND club_id = v_fallback
         RETURNING chip_balance INTO v_balance;
        IF v_balance IS NOT NULL THEN RETURN true; END IF;
      END IF;
    END IF;

    SELECT EXISTS (SELECT 1 FROM club_members m WHERE m.user_id = p_user_id)
      INTO v_has_any_club;

    IF v_is_tournament OR v_has_any_club THEN
      INSERT INTO financial_alerts (severity, source, message, context)
      VALUES ('critical','credit_player_wallet',
              'Club Arena credit could not resolve a club wallet - payment refused rather than pooled',
              jsonb_build_object('user_id',p_user_id,'amount',p_amount,
                                 'idempotency_key',p_idempotency_key,'tournament_id',v_tourn));
      RAISE EXCEPTION 'No club wallet resolves for Club Arena credit to player %', p_user_id;
    END IF;

    UPDATE wallets SET balance = balance + p_amount, updated_at = NOW()
      WHERE user_id = p_user_id AND wallet_type = 'PLAYER';
    IF NOT FOUND THEN
        INSERT INTO wallets (user_id, wallet_type, balance, locked_balance, created_at, updated_at)
        VALUES (p_user_id, 'PLAYER', p_amount, 0, NOW(), NOW());
    END IF;

    RETURN true;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ensure_club_wallet(p_user_id uuid, p_club_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.user_id = p_user_id AND cm.club_id = p_club_id
       AND cm.status IN ('active', 'approved')
  );
$function$
;
CREATE OR REPLACE FUNCTION public.fn_get_leaderboard_reward_plan(p_club_id uuid, p_period text, p_period_start date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_period_start date := p_period_start;
  v_program public.leaderboard_reward_program_versions%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL AND auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Not Authenticated' USING ERRCODE = '42501';
  END IF;
  IF p_period NOT IN ('weekly', 'monthly') THEN
    RAISE EXCEPTION 'Only Weekly And Monthly Reward Programs Are Supported'
      USING ERRCODE = '22023';
  END IF;
  IF v_period_start IS NULL THEN
    SELECT bounds.start_date INTO v_period_start
      FROM public.fn_leaderboard_period_window(p_period, 0) bounds;
  END IF;
  IF (p_period = 'weekly' AND EXTRACT(DOW FROM v_period_start)::integer <> 0)
     OR (p_period = 'monthly' AND EXTRACT(DAY FROM v_period_start)::integer <> 1) THEN
    RAISE EXCEPTION 'Reward Programs Require A Canonical UTC Period Start'
      USING ERRCODE = '22023';
  END IF;

  SELECT program.* INTO v_program
    FROM public.leaderboard_reward_program_versions program
   WHERE program.club_id = p_club_id
     AND CASE p_period
       WHEN 'weekly' THEN program.weekly_effective_from <= v_period_start
       ELSE program.monthly_effective_from <= v_period_start
     END
   ORDER BY program.version DESC
   LIMIT 1;

  IF v_program.id IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'program_id', v_program.id,
    'program_version', v_program.version,
    'program_hash', v_program.program_hash,
    'status', v_program.status,
    'rewards_enabled', v_program.rewards_enabled,
    'period', p_period,
    'period_start', v_period_start,
    'payout_metric', v_program.payout_metric,
    'prizes', CASE p_period
      WHEN 'weekly' THEN v_program.weekly_prizes
      ELSE v_program.monthly_prizes
    END,
    'funding_owner_type', v_program.funding_owner_type,
    'funding_union_id', v_program.funding_union_id,
    'published_at', v_program.published_at
  );
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_get_leaderboard_settlement_status(p_club_id uuid, p_period text, p_period_start date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_club record;
  v_is_member boolean := false;
  v_can_manage boolean := false;
  v_is_platform_admin boolean := false;
  v_period_end date;
  v_plan jsonb;
  v_batch public.leaderboard_payout_batches%ROWTYPE;
  v_failure public.leaderboard_payout_failures%ROWTYPE;
  v_receipts jsonb := '[]'::jsonb;
  v_state text;
  v_planned_total numeric(18,2) := 0;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Authentication Required' USING ERRCODE = '42501';
  END IF;
  IF p_period NOT IN ('weekly', 'monthly') OR p_period_start IS NULL THEN
    RAISE EXCEPTION 'A Canonical Weekly Or Monthly Period Is Required' USING ERRCODE = '22023';
  END IF;

  SELECT club.id, club.owner_id, club.union_id
  INTO v_club
  FROM public.clubs club
  WHERE club.id = p_club_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Club Not Found' USING ERRCODE = 'P0002';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.club_members member
    WHERE member.club_id = p_club_id AND member.user_id = v_actor
  ) OR (COALESCE((SELECT house.is_union FROM public.clubs house WHERE house.id = p_club_id), false)
        AND COALESCE(public.fn_poker_can_read_games(p_club_id), false)) INTO v_is_member;
  SELECT EXISTS (
    SELECT 1 FROM public.profiles profile
    WHERE profile.id = v_actor AND profile.role IN ('admin', 'superadmin', 'god')
  ) INTO v_is_platform_admin;

  v_can_manage := v_is_platform_admin
    OR v_club.owner_id = v_actor
    OR EXISTS (
      SELECT 1 FROM public.club_members member
      WHERE member.club_id = p_club_id
        AND member.user_id = v_actor
        AND member.role IN ('owner', 'co_owner')
    )
    OR (
      v_club.union_id IS NOT NULL
      AND public.fn_union_can_manage_wallets(v_club.union_id, v_actor)
    );

  IF NOT v_is_member AND NOT v_can_manage THEN
    RAISE EXCEPTION 'Leaderboard Access Denied' USING ERRCODE = '42501';
  END IF;

  v_period_end := CASE p_period
    WHEN 'weekly' THEN p_period_start + 7
    ELSE (p_period_start + interval '1 month')::date
  END;
  IF (p_period = 'weekly' AND EXTRACT(DOW FROM p_period_start) <> 0)
     OR (p_period = 'monthly' AND EXTRACT(DAY FROM p_period_start) <> 1) THEN
    RAISE EXCEPTION 'A Canonical Weekly Or Monthly Period Is Required' USING ERRCODE = '22023';
  END IF;

  v_plan := public.fn_get_leaderboard_reward_plan(p_club_id, p_period, p_period_start);
  IF v_plan IS NOT NULL THEN
    SELECT COALESCE(sum((prize ->> 'amount')::numeric), 0)
    INTO v_planned_total
    FROM jsonb_array_elements(COALESCE(v_plan -> 'prizes', '[]'::jsonb)) prize;
  END IF;

  SELECT batch.* INTO v_batch
  FROM public.leaderboard_payout_batches batch
  WHERE batch.club_id = p_club_id
    AND batch.period = p_period
    AND batch.period_start = p_period_start;

  IF v_batch.id IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', payout.id,
      'batch_id', payout.batch_id,
      'user_id', payout.user_id,
      'rank', payout.rank,
      'payout_amount', payout.payout_amount,
      'payout_currency', payout.payout_currency,
      'awarded_at', payout.awarded_at
    ) ORDER BY payout.rank, payout.user_id), '[]'::jsonb)
    INTO v_receipts
    FROM public.leaderboard_payouts payout
    WHERE payout.batch_id = v_batch.id;
  END IF;

  SELECT failure.* INTO v_failure
  FROM public.leaderboard_payout_failures failure
  WHERE failure.club_id = p_club_id
    AND failure.period = p_period
    AND failure.period_start = p_period_start
    AND failure.resolved_at IS NULL;

  v_state := CASE
    WHEN v_batch.id IS NOT NULL THEN 'paid'
    WHEN v_plan IS NULL THEN 'not_published'
    WHEN NOT COALESCE((v_plan ->> 'rewards_enabled')::boolean, false) THEN 'disabled'
    WHEN v_period_end > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date THEN 'open'
    WHEN v_failure.id IS NOT NULL THEN 'failed'
    ELSE 'pending'
  END;

  RETURN jsonb_build_object(
    'club_id', p_club_id,
    'period', p_period,
    'period_start', p_period_start,
    'period_end', v_period_end,
    'state', v_state,
    'can_manage', v_can_manage,
    'planned_total', round(v_planned_total, 2),
    'program', v_plan,
    'batch', CASE WHEN v_batch.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id', v_batch.id,
      'program_id', v_batch.program_id,
      'program_version', v_batch.program_version,
      'program_hash', v_batch.program_hash,
      'metric', v_batch.metric,
      'funding_owner_type', CASE WHEN EXISTS(SELECT 1 FROM public.leaderboard_payout_corrections c WHERE c.batch_id=v_batch.id) THEN 'union' ELSE v_batch.funding_owner_type END,
      'funding_union_id', COALESCE((SELECT c.funding_union_id FROM public.leaderboard_payout_corrections c WHERE c.batch_id=v_batch.id),v_batch.funding_union_id),
      'total_paid', v_batch.total_paid+COALESCE((SELECT c.total_paid FROM public.leaderboard_payout_corrections c WHERE c.batch_id=v_batch.id),0),
      'seed_funded', v_batch.seed_funded,
      'promo_funded', v_batch.promo_funded+COALESCE((SELECT c.total_paid FROM public.leaderboard_payout_corrections c WHERE c.batch_id=v_batch.id),0),
      'overlay_funded', v_batch.overlay_funded,
      'winner_count', v_batch.winner_count+COALESCE((SELECT c.winner_count FROM public.leaderboard_payout_corrections c WHERE c.batch_id=v_batch.id),0),
      'correction', (SELECT to_jsonb(c)-'basis' FROM public.leaderboard_payout_corrections c WHERE c.batch_id=v_batch.id),
      'tie_policy', v_batch.tie_policy,
      'settled_at', v_batch.settled_at
    ) END,
    'failure', CASE WHEN v_failure.id IS NULL THEN NULL ELSE jsonb_build_object(
      'error_code', v_failure.error_code,
      'attempt_count', v_failure.attempt_count,
      'first_failed_at', v_failure.first_failed_at,
      'last_failed_at', v_failure.failed_at,
      'automatic_retry', true,
      'owner_message', CASE WHEN v_can_manage THEN CASE v_failure.error_code
        WHEN 'promo_wallet_underfunded' THEN 'Add Promo Chips To Cover The Published Prize Pool. Automatic Retry Is Active.'
        WHEN 'promo_wallet_missing' THEN 'The Recorded Promo Wallet Could Not Be Found. Automatic Retry Is Active.'
        WHEN 'credit_conflict' THEN 'A Payout Receipt Conflict Needs Platform Review. No Duplicate Credit Was Issued.'
        ELSE 'Settlement Needs Platform Review. Automatic Retry Is Active.'
      END ELSE NULL END
    ) END,
    'receipts', v_receipts
  );
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_leaderboard_funding_summary(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_union_id uuid;
  v_owner_type text;
  v_balance numeric := 0;
  v_total numeric := 0;
  v_current numeric := 0;
  v_other numeric := 0;
  v_committed_clubs integer := 0;
  v_current_exists boolean := false;
  v_current_enabled boolean := false;
BEGIN
  v_union_id := public.fn_leaderboard_funding_union_id(p_club_id);
  v_owner_type := CASE WHEN v_union_id IS NULL THEN 'club' ELSE 'union' END;

  IF v_owner_type = 'union' THEN
    SELECT COALESCE(wallet.promo_wallet, 0)
      INTO v_balance
      FROM public.union_wallets wallet
     WHERE wallet.union_id = v_union_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Leaderboard Funding Union Has No Promo Wallet'
        USING ERRCODE = '55000';
    END IF;
  ELSE
    SELECT COALESCE(club.promo_balance, 0)
      INTO v_balance
      FROM public.clubs club
     WHERE club.id = p_club_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Club Not Found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  WITH latest AS MATERIALIZED (
    SELECT DISTINCT ON (program.club_id)
      program.club_id,
      program.rewards_enabled,
      program.weekly_prizes,
      program.monthly_prizes,
      program.funding_owner_type,
      program.funding_union_id
    FROM public.leaderboard_reward_program_versions program
    ORDER BY program.club_id, program.version DESC
  ), scoped AS (
    SELECT
      latest.club_id,
      latest.rewards_enabled,
      public.fn_leaderboard_program_commitment(
        latest.rewards_enabled,
        latest.weekly_prizes,
        latest.monthly_prizes
      ) AS commitment
    FROM latest
    WHERE (
      v_owner_type = 'union'
      AND latest.funding_owner_type = 'union'
      AND latest.funding_union_id = v_union_id
    ) OR (
      v_owner_type = 'club'
      AND latest.funding_owner_type = 'club'
      AND latest.club_id = p_club_id
    )
  )
  SELECT
    COALESCE(sum(scoped.commitment), 0),
    COALESCE(sum(scoped.commitment) FILTER (WHERE scoped.club_id = p_club_id), 0),
    count(*) FILTER (WHERE scoped.rewards_enabled),
    COALESCE(bool_or(scoped.club_id = p_club_id), false),
    COALESCE(bool_or(scoped.club_id = p_club_id AND scoped.rewards_enabled), false)
  INTO v_total, v_current, v_committed_clubs, v_current_exists, v_current_enabled
  FROM scoped;

  v_other := GREATEST(v_total - v_current, 0);
  RETURN jsonb_build_object(
    'funding_owner_type', v_owner_type,
    'funding_union_id', v_union_id,
    'wallet_balance', round(v_balance, 2),
    'committed_balance', round(v_total, 2),
    'current_program_commitment', round(v_current, 2),
    'other_program_commitments', round(v_other, 2),
    'publication_capacity', round(GREATEST(v_balance - v_other, 0), 2),
    'available_uncommitted_balance', round(GREATEST(v_balance - v_total, 0), 2),
    'committed_club_count', v_committed_clubs,
    'funding_status', CASE
      WHEN NOT v_current_exists THEN 'not_published'
      WHEN NOT v_current_enabled THEN 'disabled'
      WHEN v_balance >= v_total THEN 'funded'
      ELSE 'underfunded'
    END
  );
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_leaderboard_funding_union_id(p_club_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pointer_union_id uuid;
  v_membership_union_id uuid;
  v_membership_count integer;
  v_is_union boolean;
BEGIN
  SELECT club.union_id, COALESCE(club.is_union, false)
    INTO v_pointer_union_id, v_is_union
    FROM public.clubs club
   WHERE club.id = p_club_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Club Not Found' USING ERRCODE = 'P0002';
  END IF;

  -- A union's own house club is its wallet identity. Ordinary member clubs use
  -- union_clubs as the authoritative relationship and only accept the mirror
  -- pointer when it agrees exactly.
  IF v_is_union THEN RETURN p_club_id; END IF;

  SELECT count(DISTINCT membership.union_id),
         (array_agg(DISTINCT membership.union_id))[1]
    INTO v_membership_count, v_membership_union_id
    FROM public.union_clubs membership
   WHERE membership.club_id = p_club_id;

  IF v_membership_count > 1
     OR (v_membership_count = 1
         AND v_pointer_union_id IS DISTINCT FROM v_membership_union_id)
     OR (v_membership_count = 0 AND v_pointer_union_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Conflicting Union Affiliation For Leaderboard Funding'
      USING ERRCODE = '55000';
  END IF;

  RETURN v_membership_union_id;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_leaderboard_payout_due_at(p_period text, p_period_end date)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 IMMUTABLE STRICT
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_period NOT IN ('weekly', 'monthly') THEN
    RAISE EXCEPTION 'Unsupported Leaderboard Payout Period' USING ERRCODE = '22023';
  END IF;
  RETURN ((p_period_end + ((8 - extract(isodow FROM p_period_end)::integer) % 7))
          + time '02:00') AT TIME ZONE 'America/Chicago';
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_leaderboard_period_window(p_period text, p_period_offset integer DEFAULT 0, p_reference timestamp with time zone DEFAULT now())
 RETURNS TABLE(period text, period_offset integer, timezone text, start_date date, end_date date, start_at timestamp with time zone, end_at timestamp with time zone, is_current boolean, label text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_timezone constant text := 'UTC';
  v_offset integer := COALESCE(p_period_offset, 0);
  v_today date := (COALESCE(p_reference, now()) AT TIME ZONE v_timezone)::date;
  v_current_start date;
  v_start date;
  v_end date;
BEGIN
  IF p_period NOT IN ('daily', 'weekly', 'monthly', 'all_time') THEN
    RAISE EXCEPTION 'Unsupported Leaderboard Period' USING ERRCODE = '22023';
  END IF;
  IF v_offset > 0 THEN
    RAISE EXCEPTION 'Future Leaderboard Periods Are Not Available' USING ERRCODE = '22023';
  END IF;
  IF p_period = 'all_time' AND v_offset <> 0 THEN
    RAISE EXCEPTION 'All-Time Leaderboards Do Not Have Period Offsets' USING ERRCODE = '22023';
  END IF;

  v_current_start := CASE p_period
    WHEN 'daily' THEN v_today
    WHEN 'weekly' THEN v_today - EXTRACT(DOW FROM v_today)::integer
    WHEN 'monthly' THEN date_trunc('month', v_today)::date
    ELSE DATE '1970-01-01'
  END;

  v_start := CASE p_period
    WHEN 'daily' THEN v_current_start + v_offset
    WHEN 'weekly' THEN v_current_start + (v_offset * 7)
    WHEN 'monthly' THEN (v_current_start + make_interval(months => v_offset))::date
    ELSE v_current_start
  END;
  v_end := CASE p_period
    WHEN 'daily' THEN v_start + 1
    WHEN 'weekly' THEN v_start + 7
    WHEN 'monthly' THEN (v_start + interval '1 month')::date
    ELSE v_today + 1
  END;

  RETURN QUERY SELECT
    p_period,
    v_offset,
    v_timezone,
    v_start,
    v_end,
    v_start::timestamp AT TIME ZONE v_timezone,
    v_end::timestamp AT TIME ZONE v_timezone,
    v_offset = 0,
    CASE
      WHEN p_period = 'all_time' THEN 'All Time'
      WHEN p_period = 'daily' THEN to_char(v_start, 'Mon FMDD, YYYY')
      ELSE to_char(v_start, 'Mon FMDD') || ' - ' || to_char(v_end - 1, 'Mon FMDD, YYYY')
    END;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_leaderboard_program_commitment(p_rewards_enabled boolean, p_weekly_prizes jsonb, p_monthly_prizes jsonb)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN COALESCE(p_rewards_enabled, false) THEN
    COALESCE((
      SELECT sum((prize ->> 'amount')::numeric)
      FROM jsonb_array_elements(COALESCE(p_weekly_prizes, '[]'::jsonb)) prize
    ), 0)
    + COALESCE((
      SELECT sum((prize ->> 'amount')::numeric)
      FROM jsonb_array_elements(COALESCE(p_monthly_prizes, '[]'::jsonb)) prize
    ), 0)
  ELSE 0 END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_payout_leaderboard(p_club_id uuid, p_period text, p_metric text, p_start_date timestamp with time zone, p_end_date timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_start date := (p_start_date AT TIME ZONE 'UTC')::date;
  v_end date := (p_end_date AT TIME ZONE 'UTC')::date;
  v_plan jsonb;
  v_basis jsonb;
  v_board jsonb;
  v_existing public.leaderboard_payout_batches%ROWTYPE;
  v_winners jsonb := '[]'::jsonb;
  v_winner jsonb;
  v_total numeric(18,2) := 0;
  v_promo_available numeric(18,2) := 0;
  v_promo_debit numeric(18,2) := 0;
  v_union_id uuid;
  v_batch_id uuid;
  v_credited boolean;
BEGIN
  IF p_period NOT IN ('weekly', 'monthly') THEN
    RAISE EXCEPTION 'LEADERBOARD_PROGRAM_INVALID|Only Weekly And Monthly Leaderboards Can Be Settled';
  END IF;
  IF v_start IS NULL OR v_end IS NULL OR v_end <= v_start THEN
    RAISE EXCEPTION 'LEADERBOARD_PROGRAM_INVALID|Leaderboard Settlement Requires A Closed Date Range';
  END IF;
  IF v_end > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date THEN
    RAISE EXCEPTION 'LEADERBOARD_PROGRAM_INVALID|An Open Leaderboard Round Cannot Be Paid';
  END IF;
  IF (p_period = 'weekly' AND (EXTRACT(DOW FROM v_start) <> 0 OR v_end <> v_start + 7))
     OR (p_period = 'monthly' AND (
       EXTRACT(DAY FROM v_start) <> 1
       OR v_end <> (v_start + interval '1 month')::date
     )) THEN
    RAISE EXCEPTION 'LEADERBOARD_PROGRAM_INVALID|Leaderboard Settlement Must Use A Canonical UTC Round';
  END IF;

  -- Serialize the exact historical round identity BEFORE replay lookup.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    format('leaderboard-round:%s:%s:%s', p_club_id, p_period, v_start), 0));

  SELECT batch.* INTO v_existing
  FROM public.leaderboard_payout_batches batch
  WHERE batch.club_id = p_club_id
    AND batch.period = p_period
    AND batch.period_start = v_start;
  IF v_existing.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_settled', true,
      'batch_id', v_existing.id,
      'total_paid', v_existing.total_paid+COALESCE((SELECT c.total_paid FROM public.leaderboard_payout_corrections c WHERE c.batch_id=v_existing.id),0),
      'seed_funded', v_existing.seed_funded,
      'promo_funded', v_existing.promo_funded+COALESCE((SELECT c.total_paid FROM public.leaderboard_payout_corrections c WHERE c.batch_id=v_existing.id),0),
      'overlay_funded', v_existing.overlay_funded,
      'winner_count', v_existing.winner_count+COALESCE((SELECT c.winner_count FROM public.leaderboard_payout_corrections c WHERE c.batch_id=v_existing.id),0),
      'correction', (SELECT to_jsonb(c)-'basis' FROM public.leaderboard_payout_corrections c WHERE c.batch_id=v_existing.id),
      'tie_policy', v_existing.tie_policy
    );
  END IF;

  v_plan := public.fn_get_leaderboard_reward_plan(p_club_id, p_period, v_start);
  IF v_plan IS NULL OR NOT COALESCE((v_plan ->> 'rewards_enabled')::boolean, false) THEN
    RAISE EXCEPTION 'LEADERBOARD_PROGRAM_INVALID|No Paid Leaderboard Program Applies To This Round';
  END IF;
  IF p_metric IS DISTINCT FROM v_plan ->> 'payout_metric' THEN
    RAISE EXCEPTION 'LEADERBOARD_PROGRAM_INVALID|Leaderboard Metric Does Not Match The Published Program';
  END IF;

  v_basis := public.fn_leaderboard_complete_round_basis(p_club_id, p_period, v_start, v_end);
  IF NOT (v_basis ->> 'basis_version' = 'legacy_v1'
    OR (v_basis ->> 'basis_version' = 'complete_capture_v2'
      AND v_basis -> 'complete' = 'true'::jsonb)) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='LEADERBOARD_COMPLETE_BASIS_REQUIRED';
  END IF;
  -- The public club board and settlement use ONE maintained ranking owner.
  -- That owner selects the same complete basis for closed canonical V2 rounds;
  -- existing promised legacy rounds retain their unchanged selection.
  SELECT COALESCE(jsonb_agg(to_jsonb(ranked) ORDER BY ranked.rank, ranked.user_id), '[]'::jsonb)
    INTO v_board
  FROM public.fn_club_leaderboard_by_dates(p_club_id, p_metric, v_start, v_end, 1000000, 0) ranked;

  WITH board AS MATERIALIZED (
    SELECT ranked.user_id, ranked.rank
    FROM jsonb_to_recordset(v_board) AS ranked(user_id uuid, rank integer, qualified boolean)
    WHERE ranked.qualified
  ), tied AS MATERIALIZED (
    SELECT
      board.user_id,
      board.rank,
      count(*) OVER (PARTITION BY board.rank)::integer AS tie_count,
      row_number() OVER (PARTITION BY board.rank ORDER BY board.user_id)::integer AS tie_order
    FROM board
  ), prizes AS MATERIALIZED (
    SELECT prize.rank, round(prize.amount, 2) AS amount
    FROM jsonb_to_recordset(COALESCE(v_plan -> 'prizes', '[]'::jsonb))
      AS prize(rank integer, amount numeric)
    WHERE prize.amount > 0
  ), pooled AS MATERIALIZED (
    SELECT
      tied.user_id,
      tied.rank,
      tied.tie_count,
      tied.tie_order,
      COALESCE(sum(prizes.amount), 0)::numeric(18,2) AS pool_amount
    FROM tied
    LEFT JOIN prizes
      ON prizes.rank >= tied.rank
     AND prizes.rank < tied.rank + tied.tie_count
    GROUP BY tied.user_id, tied.rank, tied.tie_count, tied.tie_order
  ), winners AS (
    SELECT
      pooled.user_id,
      pooled.rank,
      (
        trunc(pooled.pool_amount / pooled.tie_count, 2)
        + CASE
            WHEN pooled.tie_order <= mod((pooled.pool_amount * 100)::bigint, pooled.tie_count)
              THEN 0.01
            ELSE 0
          END
      )::numeric(18,2) AS amount
    FROM pooled
    WHERE pooled.pool_amount > 0
  )
  SELECT
    COALESCE(jsonb_agg(jsonb_build_object(
      'user_id', winners.user_id,
      'rank', winners.rank,
      'amount', winners.amount
    ) ORDER BY winners.rank, winners.user_id), '[]'::jsonb),
    COALESCE(round(sum(winners.amount), 2), 0)
  INTO v_winners, v_total
  FROM winners
  WHERE winners.amount > 0;

  -- Freeze the exact resolved program, selected inputs and awards before funds.
  -- A failed settlement rolls this receipt back; no historical row is rewritten.
  INSERT INTO public.leaderboard_round_basis_receipts (
    club_id, period, period_start, period_end, metric,
    program_id, program_version, program_hash, basis_version,
    basis, basis_hash, selected_board, selected_board_hash, winners, winners_hash
  ) VALUES (
    p_club_id, p_period, v_start, v_end, p_metric,
    (v_plan ->> 'program_id')::uuid, (v_plan ->> 'program_version')::integer,
    v_plan ->> 'program_hash', v_basis ->> 'basis_version',
    v_basis, md5(v_basis::text), v_board, md5(v_board::text), v_winners, md5(v_winners::text)
  );

  IF v_plan ->> 'funding_owner_type' = 'union' THEN
    v_union_id := (v_plan ->> 'funding_union_id')::uuid;
    SELECT COALESCE(wallet.promo_wallet, 0) INTO v_promo_available
    FROM public.union_wallets wallet WHERE wallet.union_id = v_union_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'LEADERBOARD_PROMO_WALLET_MISSING|Leaderboard Funding Union Has No Promo Wallet';
    END IF;
  ELSE
    SELECT COALESCE(club.promo_balance, 0) INTO v_promo_available
    FROM public.clubs club WHERE club.id = p_club_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'LEADERBOARD_PROMO_WALLET_MISSING|Leaderboard Club Not Found';
    END IF;
  END IF;
  IF v_promo_available < v_total THEN
    RAISE EXCEPTION
      'LEADERBOARD_PROMO_UNDERFUNDED|Leaderboard Requires % Promo Chips But The Recorded Promo Wallet Holds %',
      v_total, v_promo_available;
  END IF;
  v_promo_debit := v_total;

  PERFORM set_config('app.ledger_category', 'leaderboard_payout', true);
  PERFORM set_config('app.ledger_counterparty', 'leaderboard_round', true);
  PERFORM set_config('app.ledger_counterparty_entity', p_club_id::text, true);

  IF v_plan ->> 'funding_owner_type' = 'union' THEN
    UPDATE public.union_wallets
    SET promo_wallet = promo_wallet - v_promo_debit,
        updated_at = now()
    WHERE union_id = v_union_id;
  ELSE
    UPDATE public.clubs
    SET promo_balance = promo_balance - v_promo_debit,
        updated_at = now()
    WHERE id = p_club_id;
  END IF;

  INSERT INTO public.leaderboard_payout_batches (
    club_id, period, period_start, period_end, metric,
    program_id, program_version, program_hash,
    funding_owner_type, funding_union_id,
    total_paid, seed_funded, promo_funded, overlay_funded, winner_count, tie_policy
  ) VALUES (
    p_club_id, p_period, v_start, v_end, p_metric,
    (v_plan ->> 'program_id')::uuid,
    (v_plan ->> 'program_version')::integer,
    v_plan ->> 'program_hash',
    v_plan ->> 'funding_owner_type', v_union_id,
    v_total, 0, v_promo_debit, 0, jsonb_array_length(v_winners),
    'split_occupied_places'
  ) RETURNING id INTO v_batch_id;

  FOR v_winner IN SELECT value FROM jsonb_array_elements(v_winners)
  LOOP
    v_credited := public.fn_credit_and_log(
      (v_winner ->> 'user_id')::uuid,
      (v_winner ->> 'amount')::numeric,
      format('leaderboard:%s:%s:%s:%s', p_club_id, p_period, v_start, v_winner ->> 'user_id'),
      'leaderboard_payout',
      format('%s Leaderboard, Rank %s', initcap(p_period), v_winner ->> 'rank'),
      (v_plan ->> 'program_id')::uuid
    );
    IF NOT v_credited THEN
      RAISE EXCEPTION 'LEADERBOARD_CREDIT_CONFLICT|Leaderboard Credit Key Already Exists Without A Batch Receipt';
    END IF;

    INSERT INTO public.leaderboard_payouts (
      club_id, period, metric, start_date, end_date, user_id, rank,
      payout_amount, payout_currency, awarded_at, batch_id
    ) VALUES (
      p_club_id, p_period, p_metric, v_start, v_end,
      (v_winner ->> 'user_id')::uuid,
      (v_winner ->> 'rank')::integer,
      (v_winner ->> 'amount')::numeric,
      'chips', now(), v_batch_id
    );
  END LOOP;

  UPDATE public.leaderboard_payout_failures
  SET resolved_at = now(),
      resolution = 'Settlement Completed Automatically'
  WHERE club_id = p_club_id
    AND period = p_period
    AND period_start = v_start
    AND resolved_at IS NULL;

  RETURN jsonb_build_object(
    'success', true,
    'already_settled', false,
    'batch_id', v_batch_id,
    'total_paid', v_total,
    'seed_funded', 0,
    'promo_funded', v_promo_debit,
    'overlay_funded', 0,
    'winner_count', jsonb_array_length(v_winners),
    'tie_policy', 'split_occupied_places'
  );
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_player_home_club(p_user_id uuid, p_club_hint uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_club uuid;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_club_hint IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.user_id = p_user_id
       AND cm.club_id = p_club_hint
       AND cm.status IN ('active', 'approved')
  ) THEN
    RETURN p_club_hint;
  END IF;
  SELECT cm.club_id INTO v_club
    FROM public.club_members cm
   WHERE cm.user_id = p_user_id
     AND cm.status IN ('active', 'approved')
   ORDER BY (COALESCE(cm.chip_balance, 0) > 0) DESC,
            COALESCE(cm.chip_balance, 0) DESC,
            cm.joined_at ASC NULLS LAST,
            cm.club_id
   LIMIT 1;
  RETURN v_club;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_settle_due_leaderboards()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_candidate record;
  v_plan jsonb;
  v_result jsonb;
  v_end date;
  v_error_message text;
  v_error_code text;
  v_settled integer := 0;
  v_failed integer := 0;
  v_skipped_disabled integer := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('settle-due-leaderboards')) THEN
    RETURN jsonb_build_object('success', true, 'skipped', 'Already Running');
  END IF;

  FOR v_candidate IN
    WITH latest_closed AS MATERIALIZED (
      SELECT 'weekly'::text AS period, bounds.start_date AS period_start
      FROM public.fn_leaderboard_period_window('weekly', -1) bounds
      UNION ALL
      SELECT 'monthly'::text, bounds.start_date
      FROM public.fn_leaderboard_period_window('monthly', -1) bounds
    ), first_effective AS MATERIALIZED (
      SELECT program.club_id, 'weekly'::text AS period,
             min(program.weekly_effective_from) AS period_start
      FROM public.leaderboard_reward_program_versions program
      GROUP BY program.club_id
      UNION ALL
      SELECT program.club_id, 'monthly'::text,
             min(program.monthly_effective_from)
      FROM public.leaderboard_reward_program_versions program
      GROUP BY program.club_id
    ), due AS (
      SELECT first_effective.club_id, first_effective.period,
             generated.period_start::date AS period_start
      FROM first_effective
      JOIN latest_closed USING (period)
      CROSS JOIN LATERAL generate_series(
        first_effective.period_start::timestamp,
        latest_closed.period_start::timestamp,
        CASE first_effective.period
          WHEN 'weekly' THEN interval '7 days'
          ELSE interval '1 month'
        END
      ) generated(period_start)
    )
    SELECT due.club_id, due.period, due.period_start
    FROM due
    WHERE public.fn_leaderboard_payout_due_at(due.period,
      CASE due.period WHEN 'weekly' THEN due.period_start + 7
      ELSE (due.period_start + interval '1 month')::date END) <= now()
    AND NOT EXISTS (
      SELECT 1
      FROM public.leaderboard_payout_batches batch
      WHERE batch.club_id = due.club_id
        AND batch.period = due.period
        AND batch.period_start = due.period_start
    )
    ORDER BY due.period_start, due.club_id, due.period
  LOOP
    BEGIN
      v_plan := public.fn_get_leaderboard_reward_plan(
        v_candidate.club_id,
        v_candidate.period,
        v_candidate.period_start
      );

      IF v_plan IS NULL
         OR NOT COALESCE((v_plan ->> 'rewards_enabled')::boolean, false) THEN
        v_skipped_disabled := v_skipped_disabled + 1;
        CONTINUE;
      END IF;

      v_end := CASE v_candidate.period
        WHEN 'weekly' THEN v_candidate.period_start + 7
        ELSE (v_candidate.period_start + interval '1 month')::date
      END;

      v_result := public.fn_payout_leaderboard(
        v_candidate.club_id,
        v_candidate.period,
        v_plan ->> 'payout_metric',
        v_candidate.period_start::timestamp AT TIME ZONE 'UTC',
        v_end::timestamp AT TIME ZONE 'UTC'
      );
      v_settled := v_settled + CASE
        WHEN COALESCE((v_result ->> 'already_settled')::boolean, false) THEN 0
        ELSE 1
      END;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_error_message = MESSAGE_TEXT;
      v_error_code := CASE
        WHEN v_error_message LIKE 'LEADERBOARD_PROMO_UNDERFUNDED|%' THEN 'promo_wallet_underfunded'
        WHEN v_error_message LIKE 'LEADERBOARD_PROMO_WALLET_MISSING|%' THEN 'promo_wallet_missing'
        WHEN v_error_message LIKE 'LEADERBOARD_PROGRAM_INVALID|%' THEN 'program_invalid'
        WHEN v_error_message LIKE 'LEADERBOARD_CREDIT_CONFLICT|%' THEN 'credit_conflict'
        ELSE 'settlement_error'
      END;
      v_error_message := regexp_replace(v_error_message, '^LEADERBOARD_[A-Z_]+\\|', '');
      v_failed := v_failed + 1;

      INSERT INTO public.leaderboard_payout_failures (
        club_id, period, period_start, error_message, error_code,
        failed_at, first_failed_at, attempt_count, resolved_at, resolution
      ) VALUES (
        v_candidate.club_id, v_candidate.period, v_candidate.period_start,
        left(v_error_message, 500), v_error_code, now(), now(), 1, NULL, NULL
      )
      ON CONFLICT (club_id, period, period_start) DO UPDATE
        SET error_message = EXCLUDED.error_message,
            error_code = EXCLUDED.error_code,
            failed_at = now(),
            attempt_count = public.leaderboard_payout_failures.attempt_count + 1,
            resolved_at = NULL,
            resolution = NULL;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'success', v_failed = 0,
    'settled', v_settled,
    'failed', v_failed,
    'skipped_disabled', v_skipped_disabled
  );
END;
$function$
;

create table tournaments(id uuid,club_id uuid,name text,tournament_type text,prize_pool numeric,payout_structure jsonb,created_at timestamptz,started_at timestamptz);
create table chip_transactions(club_id uuid,from_user_id uuid,transaction_type text,notes text,created_at timestamptz);create table tournament_payouts(x int);create table tournament_players(tournament_id uuid,user_id uuid,club_id uuid);create table wallets(user_id uuid,wallet_type text,balance numeric);
create function fn_poker_diamond_tournament(uuid) returns boolean language sql as $$select false$$;
create table wtx(u uuid,amt numeric,note text);
create function log_wallet_transaction(uuid,text,numeric,text,text,text,uuid,uuid,uuid) returns void language sql as $$insert into wtx values($1,$3,$6)$$;
create function fn_platform_frozen() returns boolean language sql as $$select false$$;
create function fn_union_can_manage_wallets(uuid,uuid) returns boolean language sql as $$select false$$;
create function fn_ca_listed_player(uuid) returns boolean language sql stable as $$select exists(select 1 from profiles where id=$1)$$;
create function fn_poker_can_read_games(uuid) returns boolean language sql stable as $$select true$$;
create function fn_can_read_club_leaderboard(uuid) returns boolean language sql stable as $$select true$$;
create function smarter_private.notification_producer_id(text,text) returns uuid language sql immutable as $$select md5($1||$2)::uuid$$;
create table npf(a text,b text,c jsonb,d text,e text);
create function smarter_private.notification_producer_failed(text,text,jsonb,text,text) returns void language sql as $$insert into npf values($1,$2,$3,$4,$5)$$;
create table stub(club uuid,wk date,usr uuid,hands numeric);
create function fn_leaderboard_complete_round_basis(uuid,text,date,date) returns jsonb language sql as $$select '{"basis_version":"complete_capture_v2","complete":true}'::jsonb$$;
create function fn_club_leaderboard_by_dates(p_club_id uuid,p_metric text,s date,e date,l int,o int) returns table(user_id uuid,hands_played numeric,total_winnings numeric,total_losses numeric,tournaments_won numeric,total_rake numeric,sum_big_blind numeric,rank_change integer,qualified boolean,rank integer,total_ranked integer,baseline_date date) language sql stable as $$select usr,hands,0::numeric,0::numeric,0::numeric,0::numeric,0::numeric,0,true,rank() over(order by hands desc)::int,1,s from stub where club=p_club_id and wk=s and hands>0$$;
create function fn_club_leaderboard_period_v2(p_club_id uuid,p_metric text,p text,l int,o int) returns table(user_id uuid,hands_played numeric,total_winnings numeric,total_losses numeric,tournaments_won numeric,total_rake numeric,sum_big_blind numeric,rank_change integer,qualified boolean,rank integer,total_ranked integer,baseline_date date) language sql stable as $$select * from fn_club_leaderboard_by_dates(p_club_id,p_metric,(select start_date from fn_leaderboard_period_window(p,0)),null,l,o)$$;
