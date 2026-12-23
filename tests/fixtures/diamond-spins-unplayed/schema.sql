-- WHAT LIES AROUND THE LIVE DOORS, FOR THE ISOLATED TEST ONLY.
--
-- Loaded before live-doors.sql by
-- tests/unit/anUnplayedDiamondSpinsGameSettlesAfterADay.pg.test.ts. The Diamond
-- Spins tables carry production's columns and the constraints the rule depends
-- on. Behind the doors, the chip ledger (fn_diamond_game_pay_chips) and the
-- diamond ledger (fn_wheel_finance_prize) are recording stand-ins: each writes
-- one row per settlement key, so a double payment is a unique violation, and
-- the chip stand-in refuses funding with production's PMW01 detail on request.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA extensions;
CREATE SCHEMA cron;

CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, not_after timestamptz);

-- The rounding draw of a cash-out is an HMAC. pgcrypto when the server has it;
-- otherwise a digest of the same inputs (the tests use whole-cent prizes, so
-- the draw never decides an amount).
DO $$
BEGIN
  CREATE EXTENSION pgcrypto SCHEMA extensions;
EXCEPTION WHEN OTHERS THEN
  CREATE FUNCTION extensions.hmac(text, text, text) RETURNS bytea LANGUAGE sql IMMUTABLE AS
    $f$ SELECT sha256(convert_to($2 || ':' || $1, 'UTF8')) $f$;
END $$;

CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text, command text);
CREATE FUNCTION cron.schedule(p_name text, p_schedule text, p_command text) RETURNS bigint LANGUAGE sql AS
  $$ INSERT INTO cron.job (jobname, schedule, command) VALUES (p_name, p_schedule, p_command) RETURNING jobid $$;

CREATE TABLE public.ca_guard_inventory (id serial PRIMARY KEY, kind text, object_a text, object_b text, note text, active boolean DEFAULT true);
CREATE TABLE public.test_switch (name text PRIMARY KEY, is_on boolean NOT NULL);
CREATE TABLE public.test_chip_payments (prize_key text PRIMARY KEY, category text, host uuid, club uuid, player uuid, amount numeric, note text);
CREATE TABLE public.test_diamond_payments (award_id uuid PRIMARY KEY, player uuid, diamonds bigint);
CREATE TABLE public.test_incidents (rule text, detail jsonb);

CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean NOT NULL DEFAULT false, diamonds numeric NOT NULL DEFAULT 0);
CREATE TABLE public.club_members (club_id uuid NOT NULL, user_id uuid NOT NULL, status text, chip_balance numeric NOT NULL DEFAULT 0,
  held_chips numeric, locked_chips numeric, promo_balance numeric, credit_used numeric, diamonds numeric,
  membership_lifecycle_status text NOT NULL DEFAULT 'active', PRIMARY KEY (club_id, user_id));
CREATE TABLE public.wheel_spins (id uuid PRIMARY KEY, diamonds_per_chip integer NOT NULL DEFAULT 100, receipt_v2 jsonb, created_at timestamptz NOT NULL DEFAULT now(),
  host_id uuid, is_welcome boolean NOT NULL DEFAULT false, prize_value_chips numeric NOT NULL DEFAULT 0);
CREATE TABLE public.wheel_configs (host_id uuid PRIMARY KEY, welcome_budget_period_days integer NOT NULL DEFAULT 0);
CREATE TABLE public.diamond_game_configs (host_id uuid NOT NULL, game text NOT NULL, PRIMARY KEY (host_id, game));
CREATE TABLE public.diamond_game_pools (host_id uuid NOT NULL, game text NOT NULL, rounds bigint NOT NULL DEFAULT 0,
  intake_diamonds numeric NOT NULL DEFAULT 0, chips_minted numeric NOT NULL DEFAULT 0, chips_paid numeric NOT NULL DEFAULT 0,
  reserved_chips numeric NOT NULL DEFAULT 0 CHECK (reserved_chips >= 0), constrained_rounds bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(), wheel_allocated_diamonds numeric NOT NULL DEFAULT 0,
  PRIMARY KEY (host_id, game), FOREIGN KEY (host_id, game) REFERENCES public.diamond_game_configs(host_id, game));

CREATE TABLE public.wheel_bonus_awards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), spin_id uuid NOT NULL UNIQUE, user_id uuid NOT NULL, club_id uuid NOT NULL,
  host_id uuid NOT NULL, host_kind text NOT NULL, game text NOT NULL, entry_diamonds bigint NOT NULL, boost_multiplier integer NOT NULL,
  base_diamonds bigint NOT NULL, cap_cents integer NOT NULL, reserved_chips numeric NOT NULL CHECK (reserved_chips >= 0),
  status text NOT NULL DEFAULT 'pending', commit_id uuid UNIQUE, request jsonb, result jsonb,
  created_at timestamptz NOT NULL DEFAULT transaction_timestamp(), run_id uuid, play_rules_version smallint,
  CONSTRAINT wheel_bonus_awards_status_check CHECK (status = ANY (ARRAY['pending'::text, 'starting'::text, 'redeemed'::text])),
  CONSTRAINT wheel_bonus_awards_check2 CHECK ((((status = 'pending'::text) AND (commit_id IS NULL) AND (request IS NULL) AND (result IS NULL)) OR ((status = 'starting'::text) AND (commit_id IS NOT NULL) AND (request IS NOT NULL) AND (result IS NULL)) OR ((status = 'redeemed'::text) AND (commit_id IS NOT NULL) AND (request IS NOT NULL) AND (result IS NOT NULL)))));

CREATE TABLE public.diamond_choice_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), host_id uuid NOT NULL, host_kind text NOT NULL, club_id uuid NOT NULL, user_id uuid NOT NULL,
  game text NOT NULL CHECK (game = ANY (ARRAY['crossing'::text, 'mines'::text])), mode text NOT NULL, bet_diamonds bigint NOT NULL,
  bet_chips numeric NOT NULL, diamonds_per_chip integer NOT NULL, commit_id uuid NOT NULL UNIQUE, server_seed text NOT NULL,
  server_seed_hash text NOT NULL, client_seed text NOT NULL, nonce bigint NOT NULL, mine_cells integer[] NOT NULL DEFAULT '{}'::integer[],
  road_roll bigint NOT NULL DEFAULT 0, picked integer[] NOT NULL DEFAULT '{}'::integer[], max_steps integer NOT NULL, prizes numeric[] NOT NULL,
  reserved_chips numeric NOT NULL CHECK (reserved_chips >= 0), is_fixture boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'open' CHECK (status = ANY (ARRAY['open'::text, 'cashed'::text, 'lost'::text])),
  payout_chips numeric NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), settled_at timestamptz,
  minimum_payout_chips numeric NOT NULL DEFAULT 0, payout_version integer,
  FOREIGN KEY (host_id, game) REFERENCES public.diamond_game_configs(host_id, game));
CREATE TABLE public.crash_rounds (commit_id uuid, status text, reserved_chips numeric, payout_chips numeric);

CREATE TABLE public.wheel_plinko_sessions (award_id uuid PRIMARY KEY REFERENCES public.wheel_bonus_awards(id), user_id uuid NOT NULL,
  club_id uuid NOT NULL, commit_id uuid NOT NULL UNIQUE, sealed_result jsonb, released_count integer NOT NULL DEFAULT 0,
  released_chips numeric NOT NULL DEFAULT 0 CHECK (released_chips >= 0), complete boolean NOT NULL DEFAULT false);
CREATE TABLE public.wheel_plinko_releases (award_id uuid REFERENCES public.wheel_plinko_sessions(award_id), request_id uuid, drop_all boolean, receipt jsonb,
  PRIMARY KEY (award_id, request_id));
CREATE TABLE public.wheel_midway_prize_claims (prize_key text PRIMARY KEY, club_id uuid, player_id uuid, category text,
  amount numeric CHECK (amount > 0), uncovered numeric, decision jsonb, created_at timestamptz DEFAULT now(), paid_at timestamptz);

CREATE TABLE public.wheel_card_awards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), spin_id uuid NOT NULL UNIQUE, run_id uuid, user_id uuid NOT NULL, club_id uuid NOT NULL,
  host_id uuid NOT NULL, host_kind text NOT NULL, owner_id uuid NOT NULL, is_welcome boolean NOT NULL DEFAULT false,
  risk_diamonds bigint NOT NULL, half_diamonds bigint NOT NULL, permutation smallint NOT NULL, roll numeric NOT NULL, nonce bigint NOT NULL,
  server_seed text NOT NULL, server_seed_hash text NOT NULL, client_seed text NOT NULL, status text NOT NULL DEFAULT 'pending',
  picked_card smallint, paid_diamonds bigint, created_at timestamptz NOT NULL DEFAULT transaction_timestamp(), picked_at timestamptz,
  CONSTRAINT wheel_card_awards_check1 CHECK ((((status = 'pending'::text) AND (picked_card IS NULL) AND (paid_diamonds IS NULL) AND (picked_at IS NULL)) OR ((status = 'picked'::text) AND (picked_card IS NOT NULL) AND (paid_diamonds IS NOT NULL) AND (picked_at IS NOT NULL)))));
CREATE TABLE public.wheel_pools (host_id uuid PRIMARY KEY, diamond_float numeric NOT NULL DEFAULT 0, diamonds_paid numeric NOT NULL DEFAULT 0, updated_at timestamptz);
CREATE TABLE public.ca_payout_freeze (scope text, cleared_at timestamptz);

-- What the horse club split's departure check reads.
CREATE TABLE public.weekly_accounting_payout_pauses (period_end timestamptz, phase text, result jsonb);
CREATE TABLE public.ca_horse_fleet_policy (scope text, enabled boolean);
CREATE TABLE public.tables (id uuid, tournament_id uuid);
CREATE TABLE public.table_seats (user_id uuid, table_id uuid, left_at timestamptz);
CREATE TABLE public.tournaments (id uuid, status text);
CREATE TABLE public.tournament_players (user_id uuid, tournament_id uuid, status text);
CREATE TABLE public.cashout_requests (player_id uuid, status text);
CREATE TABLE public.chip_escrow_holds (user_id uuid, status text);
CREATE TABLE public.tournament_tickets (holder_id uuid, status text);
CREATE TABLE public.agents (user_id uuid, player_wallet_balance numeric, player_balance numeric, promo_balance numeric, credit_used numeric);
CREATE TABLE public.ca_horse_club_split_state (singleton boolean PRIMARY KEY, phase text);
CREATE TABLE public.ca_horse_club_assignments (horse_id uuid PRIMARY KEY, club_id uuid NOT NULL);

CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS
  $$ SELECT EXISTS (SELECT 1 FROM public.test_switch WHERE name = 'frozen' AND is_on) $$;
CREATE FUNCTION public.fn_diamond_game_cover_lock(p_host uuid, p_kind text, OUT o_promo numeric, OUT o_bank numeric, OUT o_cover numeric)
  RETURNS record LANGUAGE plpgsql AS $$ BEGIN o_promo := 0; o_bank := 0; o_cover := 0; END $$;
CREATE FUNCTION public.fn_diamond_game_pay_chips(p_category text, p_host uuid, p_kind text, p_club uuid, p_user uuid, p_amount numeric,
  p_key text, p_note text, p_meta jsonb, OUT promo_after numeric, OUT bank_after numeric, OUT cover_after numeric,
  OUT member_after numeric, OUT from_promo numeric, OUT from_bank numeric)
  RETURNS record LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.test_switch WHERE name = 'refuse_funding' AND is_on) THEN
    RAISE EXCEPTION 'Midway Prize Funding Unavailable' USING ERRCODE = 'PMW01',
      DETAIL = jsonb_build_object('source', 'midway_wheel', 'category', p_category, 'club_id', p_club, 'player_id', p_user,
        'paid', false, 'prize_key', p_key, 'prize_chips', p_amount, 'platform_required', p_amount,
        'platform_available', 0, 'uncovered_chips', p_amount)::text;
  END IF;
  INSERT INTO public.test_chip_payments VALUES (p_key, p_category, p_host, p_club, p_user, p_amount, p_note);
  UPDATE public.club_members SET chip_balance = chip_balance + p_amount WHERE club_id = p_club AND user_id = p_user
    RETURNING chip_balance INTO member_after;
  IF NOT FOUND THEN RAISE EXCEPTION 'Join The Club Before You Play'; END IF;
END $$;
CREATE FUNCTION public.fn_ca_diamond_incident(p_rule text, p_severity text, p_user_id uuid, p_amount numeric, p_writer text, p_detail jsonb DEFAULT '{}'::jsonb)
  RETURNS void LANGUAGE sql AS $$ INSERT INTO public.test_incidents VALUES (p_rule, p_detail) $$;
CREATE FUNCTION public.fn_choice_result(r public.diamond_choice_rounds) RETURNS jsonb LANGUAGE sql STABLE AS
  $$ SELECT jsonb_build_object('ok', true, 'id', r.id, 'status', r.status, 'picked', to_jsonb(r.picked), 'payout_chips', r.payout_chips) $$;
CREATE FUNCTION public.fn_choice_road_coin_v8(p_server text, p_client text, p_nonce bigint, p_step integer) RETURNS boolean LANGUAGE sql IMMUTABLE AS
  $$ SELECT true $$;
-- Read by fn_choice_immutable's Mines clause when a sealed column is rewritten; no test here deals a Mines board.
CREATE FUNCTION public.fn_choice_board_v4(p_server text, p_client text, p_nonce bigint, p_mines integer, p_first integer) RETURNS integer[] LANGUAGE sql IMMUTABLE AS
  $$ SELECT '{}'::integer[] $$;
CREATE FUNCTION public.fn_wheel_plinko_progress(p_award_id uuid DEFAULT NULL, p_club_id uuid DEFAULT NULL) RETURNS jsonb LANGUAGE sql STABLE AS
  $$ SELECT jsonb_build_object('ok', true, 'released_count', s.released_count, 'released_chips', s.released_chips, 'complete', s.complete)
       FROM public.wheel_plinko_sessions s WHERE s.award_id = p_award_id $$;
-- The promo notice fn_wheel_plinko_release sends when the last ball drops (20261223012628): recorded, not sent.
CREATE TABLE public.test_plinko_notices (award_id uuid, milestone text);
CREATE FUNCTION public.fn_ca_promo_plinko_notice(p_award uuid, p_milestone text) RETURNS boolean LANGUAGE sql AS
  $$ INSERT INTO public.test_plinko_notices VALUES (p_award, p_milestone) RETURNING true $$;
CREATE FUNCTION public.fn_ca_bridge_rate() RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 100 $$;
CREATE FUNCTION public.fn_wheel_finance_prize(a public.wheel_card_awards, p_prize bigint) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_prize <= 0 OR a.status <> 'picked' OR a.paid_diamonds IS DISTINCT FROM p_prize THEN
    RAISE EXCEPTION 'A funded prize must match its picked card'; END IF;
  INSERT INTO public.test_diamond_payments VALUES (a.id, a.user_id, p_prize);
  UPDATE public.profiles SET diamonds = diamonds + p_prize WHERE id = a.user_id;
END $$;

-- What fn_wheel_bonus_state quotes around an award: the test reads which awards it serves, not the quote.
CREATE FUNCTION public.fn_wheel_bonus_current_result(a public.wheel_bonus_awards) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT a.result $$;
CREATE FUNCTION public.fn_choice_mode(p_game text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'normal' $$;
CREATE FUNCTION public.fn_choice_state(p_club_id uuid, p_game text, p_mode text, p_bet integer) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"ok":true}'::jsonb $$;
CREATE FUNCTION public.fn_diamond_game_state(p_club_id uuid, p_game text) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"ok":true}'::jsonb $$;
CREATE FUNCTION public.fn_wheel_v2_enabled() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE FUNCTION public.fn_diamond_bonus_floor(p_bet numeric, p_boost integer, p_paid_diamonds bigint, p_rate integer) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$ SELECT 0.5 $$;
CREATE FUNCTION public.fn_plinko_table_for_floor(p_bet numeric, p_floor numeric) RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 4 $$;
CREATE FUNCTION public.fn_crash_v7_terms(p_bet numeric, p_minimum numeric, p_guarantee numeric, OUT bet_cents bigint, OUT loss_cents bigint, OUT return_cents bigint)
  RETURNS record LANGUAGE sql IMMUTABLE AS $$ SELECT 100::bigint, 50::bigint, 126::bigint $$;
CREATE FUNCTION public.fn_choice_prizes_v9(p_game text, p_mode text, p_bet numeric, p_floor numeric, p_wheel_floor numeric) RETURNS numeric[] LANGUAGE sql IMMUTABLE AS $$ SELECT ARRAY[2.00, 3.00]::numeric[] $$;
