-- Objects the 2026-12-10 atomic-function migrations touch, with the columns,
-- keys and grants read from production's catalog on 2026-12-10 (no user
-- rows). Loaded after the 2026-12-08 fixtures and their two migrations, so
-- fn_ca_can_read_tournament_roster is the one production runs. Stubs stand in
-- for functions outside this change and say so.

-- ---- promo codes (World Hub) -------------------------------------------------
CREATE TABLE public.promo_codes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE, description text,
  reward_type text NOT NULL, reward_value integer NOT NULL DEFAULT 0, max_uses integer, times_used integer NOT NULL DEFAULT 0,
  expires_at timestamptz, is_active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.promo_code_redemptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  promo_code_id uuid NOT NULL REFERENCES public.promo_codes(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  redeemed_at timestamptz NOT NULL DEFAULT now(), reward_applied jsonb NOT NULL DEFAULT '{}'::jsonb, UNIQUE (promo_code_id, user_id));
ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY; ALTER TABLE public.promo_code_redemptions ENABLE ROW LEVEL SECURITY;
INSERT INTO public.promo_codes (code, reward_type, reward_value, max_uses, expires_at, is_active) VALUES
 ('ONEUSE', 'diamonds', 50, 1, NULL, true), ('TWOUSE', 'diamonds', 50, 2, NULL, true), ('OPEN', 'vip_days', 7, NULL, NULL, true),
 ('EXPIRED', 'diamonds', 50, NULL, now() - interval '1 day', true), ('OFF', 'diamonds', 50, NULL, NULL, false), ('RACE', 'diamonds', 50, 1, NULL, true),
 ('ROUTE', 'diamonds', 50, 1, NULL, true);

-- ---- Commander desk value and tournament payouts -----------------------------
ALTER TABLE public.commander_venue_settings ADD COLUMN desk_customization jsonb DEFAULT '{}'::jsonb,
  ADD COLUMN updated_at timestamptz DEFAULT now(), ADD COLUMN updated_by uuid;
UPDATE public.commander_venue_settings SET desk_customization = '{"vault":{"cash":100},"markers":[]}', updated_at = '2026-12-01 10:00:00+00' WHERE venue_id = 1;
INSERT INTO public.commander_venue_settings (venue_id, desk_customization, updated_at) VALUES (5, '{}', '2026-12-01 10:00:00+00');
ALTER TABLE public.commander_tournament_entries ADD COLUMN finish_position integer, ADD COLUMN payout_position integer;
ALTER TABLE public.commander_tournament_entries ADD CONSTRAINT commander_tournament_entries_payout_amount_nonneg CHECK (payout_amount IS NULL OR payout_amount >= 0);
ALTER TABLE public.commander_tournament_entries ADD CONSTRAINT commander_tournament_entries_status_check CHECK (status = ANY (ARRAY['registered','seated','active','eliminated','winner','bagged','alternate','cashed','cancelled']));
-- Tournament P: a 1,000 pool the route computes; three finishers so far unpaid, one cancelled entry.
INSERT INTO public.commander_tournaments (id, venue_id) VALUES ('34000000-0000-0000-0000-000000000000', 1), ('34000000-0000-0000-0000-000000000001', 1);
INSERT INTO public.commander_tournament_entries (id, tournament_id, status, payout_amount) VALUES
 ('35000000-0000-0000-0000-000000000001', '34000000-0000-0000-0000-000000000000', 'eliminated', NULL),
 ('35000000-0000-0000-0000-000000000002', '34000000-0000-0000-0000-000000000000', 'eliminated', NULL),
 ('35000000-0000-0000-0000-000000000003', '34000000-0000-0000-0000-000000000000', 'eliminated', NULL),
 ('35000000-0000-0000-0000-000000000004', '34000000-0000-0000-0000-000000000000', 'cancelled', 900),
 ('35000000-0000-0000-0000-000000000011', '34000000-0000-0000-0000-000000000001', 'eliminated', NULL),
 ('35000000-0000-0000-0000-000000000012', '34000000-0000-0000-0000-000000000001', 'eliminated', NULL);

-- ---- NIT check ---------------------------------------------------------------
-- fn_nit_check is production's definition (from the schema capture). Its policy
-- and sample helpers are stubs: table 20..01 runs NIT with a 20 percent career
-- floor, and a_member has 200 tight hands on record.
ALTER TABLE public.tables ADD COLUMN career_percent_min integer;
UPDATE public.tables SET career_percent_min = 20 WHERE id = '20000000-0000-0000-0000-000000000001';
CREATE TABLE public.ca_hand_facts (user_id uuid, table_id uuid, vpip boolean);
INSERT INTO public.ca_hand_facts SELECT 'a0000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', g % 10 = 0 FROM generate_series(1, 200) g;
CREATE FUNCTION public.fn_nit_policy(p_table_id uuid, OUT nit_on boolean, OUT floor_pct numeric, OUT window_hands integer, OUT rolling boolean,
  OUT grace_hands integer, OUT game_id uuid) LANGUAGE sql STABLE AS
  $f$ SELECT CASE WHEN EXISTS (SELECT 1 FROM public.tables t WHERE t.id = p_table_id) THEN true END, 0::numeric, 10, false, 0, NULL::uuid $f$;
CREATE FUNCTION public.fn_nit_sitting_since(uuid, uuid, timestamptz) RETURNS timestamptz LANGUAGE sql STABLE AS 'SELECT $3';
CREATE FUNCTION public.fn_nit_sample(uuid, uuid, uuid, timestamptz, boolean, integer, OUT hands integer, OUT vpip numeric) LANGUAGE sql STABLE AS 'SELECT 0, NULL::numeric';
-- The two server-only definer callers, in their production shape (loop over seats, call the check).
CREATE FUNCTION public.fn_nit_evictions(p_table_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE r record; v jsonb; out jsonb := '[]'::jsonb;
BEGIN
  FOR r IN SELECT DISTINCT f.user_id AS uid, NULL::timestamptz AS joined_at FROM public.ca_hand_facts f WHERE f.table_id = p_table_id LOOP
    v := public.fn_nit_check(p_table_id, r.uid, r.joined_at);
    IF NOT (v->>'ok')::boolean THEN out := out || jsonb_build_array(r.uid); END IF;
  END LOOP;
  RETURN out;
END $f$;
REVOKE ALL ON FUNCTION public.fn_nit_evictions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_nit_evictions(uuid) TO service_role;

-- ---- Mystery bounty readers --------------------------------------------------
ALTER TABLE public.tournaments ADD COLUMN mystery_bounty_pool_cents bigint, ADD COLUMN mystery_bounty_stage text, ADD COLUMN mystery_bounty_profile text,
  ADD COLUMN mystery_bounty_activation text, ADD COLUMN mystery_bounty_activation_value numeric, ADD COLUMN mystery_bounty_activated_players integer,
  ADD COLUMN mystery_bounty_activated_at timestamptz, ADD COLUMN mystery_bounty_regular_pool_percent numeric;
UPDATE public.tournaments SET mystery_bounty_pool_cents = 500000, mystery_bounty_stage = 'live'
 WHERE id IN ('10000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000004');
UPDATE public.tables SET tournament_id = '10000000-0000-0000-0000-000000000004' WHERE id = '20000000-0000-0000-0000-000000000001';
CREATE TABLE public.tournament_bounty_awards (id uuid PRIMARY KEY, tournament_id uuid, table_id uuid, hand_id text, eliminated_user_id uuid,
  amount_cents bigint, tier text, status text, reserved_at timestamptz DEFAULT now(), reveal_deadline_at timestamptz, revealed_at timestamptz);
CREATE TABLE public.tournament_bounty_award_recipients (award_id uuid, user_id uuid, amount_cents bigint, is_designated_revealer boolean DEFAULT false);
CREATE TABLE public.tournament_bounty_award_offers (award_id uuid PRIMARY KEY, companions jsonb DEFAULT '[]'::jsonb, picked_slot integer);
CREATE TABLE public.tournament_bounty_chests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, tier text, amount_cents bigint, status text);
CREATE TABLE public.tournament_mystery_sealed_ladders (tournament_id uuid PRIMARY KEY, pool_cents bigint, sealed_at timestamptz, chests jsonb);
-- tournament_players_public is the 2026-12-08 fixture's view (its roster rule installed by 20261208170417).
-- A1: T4 (Club A private), revealed, on table 20..01 (a_member knocked out the horse). A2: T4, reserved on table 20..01.
-- A3: T2 (platform), revealed.
INSERT INTO public.tournament_bounty_awards (id, tournament_id, table_id, eliminated_user_id, amount_cents, tier, status, revealed_at) VALUES
 ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000004', '20000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001', 250000, 'jackpot', 'revealed', now()),
 ('40000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000004', '20000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003', 1000, 'low', 'reserved', NULL),
 ('40000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000001', 500, 'low', 'revealed', now());
INSERT INTO public.tournament_bounty_award_recipients VALUES
 ('40000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 250000, true),
 ('40000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000002', 1000, true),
 ('40000000-0000-0000-0000-000000000003', 'e0000000-0000-0000-0000-000000000001', 500, true);
INSERT INTO public.tournament_bounty_chests (tournament_id, tier, amount_cents, status) VALUES
 ('10000000-0000-0000-0000-000000000004', 'jackpot', 250000, 'revealed'), ('10000000-0000-0000-0000-000000000004', 'low', 1000, 'available'),
 ('10000000-0000-0000-0000-000000000002', 'low', 500, 'revealed');

-- ---- Club funding and the mint policy ----------------------------------------
ALTER TABLE public.clubs ADD COLUMN chip_treasury numeric DEFAULT 0;
UPDATE public.clubs SET chip_treasury = 1000;
CREATE TABLE public.ca_mint_policy (id integer PRIMARY KEY, per_operation_cap_chips numeric, rolling_24h_cap_chips numeric,
  per_operation_cap_diamonds numeric, rolling_24h_cap_diamonds numeric, note text, updated_at timestamptz, updated_by uuid);
INSERT INTO public.ca_mint_policy VALUES (1, 10000000, 25000000, 1000000, 102000000, NULL, '2026-10-06 15:26:41+00', NULL);
CREATE TABLE public.chip_ledger (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), amount numeric, from_type text, to_type text, to_entity_id uuid,
  category text, idempotency_key text UNIQUE, created_at timestamptz DEFAULT now());
CREATE TABLE public.ca_mint_ledger (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), op_id text, action text, asset text, holder_type text, holder_id uuid,
  holder_label text, amount numeric, balance_before numeric, balance_after numeric, supply_after numeric, reason text, performed_by uuid,
  performed_by_label text, chip_ledger_id uuid, diamond_tx_id uuid, origin text DEFAULT 'door', created_at timestamptz DEFAULT now());
-- Stub of the journal declaration and the treasury journal trigger: a declared
-- write of clubs.chip_treasury journals one keyed leg, as production's does.
CREATE FUNCTION public.fn_ca_declare_ledger(p_category text, p_counterparty text, p_a uuid, p_b uuid, p_key text) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('app.ledger_category', p_category, true), set_config('app.ledger_counterparty', p_counterparty, true),
         set_config('app.ledger_idempotency_key', COALESCE(p_key, ''), true) $f$;
CREATE FUNCTION public.t_journal_treasury() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF NEW.chip_treasury IS DISTINCT FROM OLD.chip_treasury AND COALESCE(current_setting('app.ledger_category', true), '') <> '' THEN
    INSERT INTO public.chip_ledger (amount, from_type, to_type, to_entity_id, category, idempotency_key)
    VALUES (NEW.chip_treasury - COALESCE(OLD.chip_treasury, 0), current_setting('app.ledger_counterparty', true), 'club_treasury', NEW.id,
            current_setting('app.ledger_category', true), NULLIF(current_setting('app.ledger_idempotency_key', true), ''));
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER t_journal_treasury AFTER UPDATE OF chip_treasury ON public.clubs FOR EACH ROW EXECUTE FUNCTION public.t_journal_treasury();
CREATE FUNCTION public.fn_ca_launch_is_retirement_reversal(uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
-- Production's definition (read 2026-12-10).
CREATE FUNCTION public.fn_ca_mint_issued_24h(p_asset text, p_except_leg uuid DEFAULT NULL::uuid) RETURNS numeric
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT COALESCE(sum(m.amount), 0)
    FROM public.ca_mint_ledger m
   WHERE m.asset = p_asset AND m.action = 'mint'
     AND m.origin <> 'baseline' AND NOT public.fn_ca_launch_is_retirement_reversal(m.chip_ledger_id)
     AND m.created_at > now() - interval '24 hours'
     AND (p_except_leg IS NULL OR m.chip_ledger_id IS DISTINCT FROM p_except_leg);
$function$;

-- ---- Second factor -------------------------------------------------------------
-- Production's grants: the service role holds the table; authenticated holds
-- SELECT on six named columns only; one policy (users_read_own_mfa).
REVOKE ALL ON public.user_mfa_factors FROM anon, authenticated;
GRANT SELECT (id, user_id, enabled, disabled_at, created_at, updated_at) ON public.user_mfa_factors TO authenticated;
DROP POLICY IF EXISTS users_read_own_mfa ON public.user_mfa_factors;
CREATE POLICY users_read_own_mfa ON public.user_mfa_factors FOR SELECT TO public USING ((SELECT auth.uid()) = user_id);
INSERT INTO public.user_mfa_factors (user_id, secret, enabled) VALUES ('a0000000-0000-0000-0000-000000000001', 'not-a-real-secret', true)
  ON CONFLICT (user_id) DO NOTHING;

GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;

-- ---- Grants as production holds them (read 2026-12-10) ------------------------
REVOKE ALL ON FUNCTION public.fn_nit_check(uuid, uuid, timestamptz), public.fn_mystery_bounty_awards(uuid, integer, integer),
  public.fn_mystery_bounty_inventory(uuid), public.fn_mystery_bounty_leaderboard(uuid), public.fn_mystery_bounty_offer(uuid),
  public.fn_mystery_bounty_table_state(uuid), public.fn_ca_fund_club(uuid, numeric, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_nit_check(uuid, uuid, timestamptz), public.fn_mystery_bounty_awards(uuid, integer, integer),
  public.fn_mystery_bounty_inventory(uuid), public.fn_mystery_bounty_leaderboard(uuid), public.fn_mystery_bounty_offer(uuid),
  public.fn_mystery_bounty_table_state(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_fund_club(uuid, numeric, text, text) TO service_role;

-- Scratch only: run several statements in order as one caller, each answer
-- joined with '|', all of it rolled back (as t.run_as does for one).
CREATE OR REPLACE FUNCTION t.run_many(p_role text, p_uid uuid, p_sqls text[]) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_out text; v_one text; s text; v_parts text[] := '{}';
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    FOREACH s IN ARRAY p_sqls LOOP
      EXECUTE s INTO v_one;
      v_parts := v_parts || COALESCE(v_one, '<null>');
    END LOOP;
    RAISE EXCEPTION USING ERRCODE = 'TRUNW', MESSAGE = array_to_string(v_parts, '|');
  EXCEPTION WHEN SQLSTATE 'TRUNW' THEN
    v_out := SQLERRM;
  WHEN OTHERS THEN
    v_out := array_to_string(v_parts || ('ERROR ' || SQLSTATE), '|');
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v_out;
END $f$;
GRANT EXECUTE ON FUNCTION t.run_many(text, uuid, text[]) TO PUBLIC;
