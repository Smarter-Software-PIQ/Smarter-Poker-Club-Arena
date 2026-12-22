-- 20261222191837_promo_engine_and_first_deposit_bonus.sql
--
-- THE PROMO ENGINE, AND THE 25% FIRST DEPOSIT BONUS IT PAYS.
--
-- Dan, 2026-12-22: "WE NEED TO ADD A 25% FIRST TIME DEPOSIT BONUS AS THE FIRST
-- BANNER", "CREATE A 'PROMO GENERATING ENGINE' TO EASILY CREATE, USE THESE
-- IMAGES, AND AUTO CREATE THE PROMO'S", and a Micro Tasks box "THAT WILL HAVE
-- THE NEW PAY WALL PROMOTIONS FOR OTHER SITES".
--
-- ROOT CAUSE OF WHAT WAS THERE. public.promotions could be shown and "claimed",
-- but no claim ever moved a chip, no club could create one (only service_role
-- may write it), and its type check forbids the deposit_match the client
-- offered. An offer and its payment lived in different places. Here one row is
-- the offer, one verdict decides what the player sees AND what the claim pays,
-- and one function moves the chips.
--
-- FOUR KINDS:
--   deposit_match  a percent of a player's first deposit, once in a lifetime
--   chip_drop      a set number of chips, once, daily or weekly, with an
--                  optional weekday and hour window (Chicago)
--   micro_task     a task on another site; an operator approves, then it pays
--   spotlight      a banner that opens a page of the club; pays nothing
--
-- A DEPOSIT is a send of cashable chips by an agent or the club bank into a
-- player's wallet (agents are the only chip path, Dan 2026-09-04). An agent may
-- take a send back for its first minutes, so the bonus opens when that window
-- closes and is a percent of what the player kept. Nothing pays on a timer: the
-- player's own claim pays it.
--
-- MONEY: every payment is fn_promo_disburse, from the Union promo fund or the
-- club's own promo wallet, so it lands as promo chips with the standing play
-- through. Per offer: a weekly budget, a limit on claims, one per player, phone
-- and (except on a deposit) device. No table, trigger or lock on a hot table.
--
-- FIRST DEPOSIT BONUS SETTINGS (the owner changes them in the engine): 25%, up
-- to 250 chips a player, 2,500 a week, Midway Union promo fund.
--
-- ROLLBACK (a new migration): set every campaign to 'paused', restore
-- fn_club_promo_ready from 20261222012853, drop the two public functions.
-- @live-proof: to_regprocedure('public.fn_club_promo_claim(uuid,uuid,text)') IS NOT NULL AND to_regprocedure('public.fn_club_promo_engine(uuid,text,jsonb)') IS NOT NULL AND position('promo_campaigns_for' IN pg_get_functiondef('public.fn_club_promo_ready(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('anon','public.fn_club_promo_claim(uuid,uuid,text)','execute') AND NOT has_function_privilege('authenticated','smarter_private.promo_campaign_pay(uuid)','execute')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $precheck$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_promo_ready(uuid)'::regprocedure)) IS DISTINCT FROM '6a6521716803e4e4c2cb757d87dddb1c' THEN
    RAISE EXCEPTION 'pre-flight failed: fn_club_promo_ready changed since it was read';
  END IF;
END
$precheck$;

CREATE TABLE smarter_private.promo_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  union_id uuid,
  club_id uuid,
  kind text NOT NULL CHECK (kind IN ('deposit_match', 'chip_drop', 'micro_task', 'spotlight')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 48),
  blurb text NOT NULL DEFAULT '' CHECK (length(blurb) <= 160),
  banner text NOT NULL CHECK (banner ~ '^[a-z][a-z-]{1,39}$'),
  icon text NOT NULL CHECK (icon ~ '^[a-z][a-z-]{1,39}$'),
  destination text CHECK (destination IN ('tournaments', 'cash', 'wheel', 'bonuses', 'challenges', 'leaderboard', 'rakeback', 'jackpot', 'cashier')),
  match_percent numeric CHECK (match_percent BETWEEN 1 AND 100),
  min_deposit numeric CHECK (min_deposit BETWEEN 1 AND 100000 AND min_deposit = round(min_deposit, 2)),
  max_bonus numeric CHECK (max_bonus BETWEEN 1 AND 10000 AND max_bonus = round(max_bonus, 2)),
  reward numeric CHECK (reward BETWEEN 0.01 AND 1000 AND reward = round(reward, 2)),
  weekly_budget numeric CHECK (weekly_budget BETWEEN 1 AND 100000 AND weekly_budget = round(weekly_budget, 2)),
  cadence text NOT NULL DEFAULT 'once' CHECK (cadence IN ('once', 'daily', 'weekly')),
  max_claims integer CHECK (max_claims BETWEEN 1 AND 100000),
  weekdays smallint[] NOT NULL DEFAULT '{}' CHECK (weekdays <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  from_minute smallint,
  to_minute smallint,
  task_url text CHECK (length(task_url) <= 500 AND task_url ~ '^https://[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z]{2,}([/?#][^[:space:]<>"]*)?$'),
  task_steps text CHECK (length(btrim(task_steps)) BETWEEN 3 AND 400),
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz CHECK (ends_at IS NULL OR ends_at > starts_at),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'paused', 'ended')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT promo_campaign_one_fund CHECK (num_nonnulls(union_id, club_id) = 1),
  CONSTRAINT promo_campaign_hours CHECK (
    (from_minute IS NULL AND to_minute IS NULL)
    OR (from_minute IS NOT NULL AND to_minute IS NOT NULL AND from_minute >= 0 AND to_minute <= 1440 AND from_minute < to_minute)),
  -- Each kind carries everything it needs to be paid, and nothing it cannot honour.
  CONSTRAINT promo_campaign_is_complete CHECK (CASE kind
    WHEN 'deposit_match' THEN num_nulls(match_percent, min_deposit, max_bonus, weekly_budget) = 0 AND max_bonus <= weekly_budget
      AND num_nonnulls(reward, task_url, max_claims, ends_at, from_minute) = 0 AND cadence = 'once' AND weekdays = '{}'
    WHEN 'chip_drop' THEN num_nulls(reward, weekly_budget) = 0 AND reward <= weekly_budget
      AND num_nonnulls(match_percent, max_bonus, min_deposit, task_url) = 0
    WHEN 'micro_task' THEN num_nulls(reward, weekly_budget, task_url, task_steps) = 0 AND reward <= weekly_budget
      AND num_nonnulls(match_percent, max_bonus, min_deposit) = 0
    ELSE destination IS NOT NULL AND num_nonnulls(match_percent, max_bonus, min_deposit, reward, weekly_budget, max_claims, task_url) = 0 END)
);
CREATE INDEX promo_campaigns_union ON smarter_private.promo_campaigns (union_id);
CREATE INDEX promo_campaigns_club ON smarter_private.promo_campaigns (club_id);
CREATE UNIQUE INDEX promo_campaigns_one_deposit_match ON smarter_private.promo_campaigns (COALESCE(union_id, club_id))
  WHERE kind = 'deposit_match' AND status IN ('live', 'paused');

CREATE TABLE smarter_private.promo_campaign_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES smarter_private.promo_campaigns(id),
  user_id uuid NOT NULL,
  club_id uuid NOT NULL,
  period text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending', 'paid', 'declined')),
  amount numeric NOT NULL CHECK (amount > 0 AND amount = round(amount, 2)),
  phone_hash text NOT NULL,
  deposit_id uuid,
  deposit_kept numeric,
  proof text CHECK (length(proof) <= 500),
  note text CHECK (length(note) <= 200),
  transaction_id uuid,
  reviewed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  CONSTRAINT promo_claim_paid_has_receipt CHECK ((state = 'paid') = (transaction_id IS NOT NULL AND paid_at IS NOT NULL))
);
CREATE UNIQUE INDEX promo_claims_once_per_player ON smarter_private.promo_campaign_claims (campaign_id, user_id, period) WHERE state <> 'declined';
CREATE UNIQUE INDEX promo_claims_once_per_phone ON smarter_private.promo_campaign_claims (campaign_id, phone_hash, period) WHERE state <> 'declined';
CREATE UNIQUE INDEX promo_claims_once_per_deposit ON smarter_private.promo_campaign_claims (deposit_id);
CREATE INDEX promo_claims_paid ON smarter_private.promo_campaign_claims (campaign_id, paid_at) INCLUDE (amount) WHERE state = 'paid';

CREATE TABLE smarter_private.promo_campaign_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campaign_id uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by uuid NOT NULL,
  action text NOT NULL,
  before jsonb,
  after jsonb
);
ALTER TABLE smarter_private.promo_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.promo_campaign_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.promo_campaign_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.promo_campaigns, smarter_private.promo_campaign_claims, smarter_private.promo_campaign_log
  FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.ca_money_rpc_registry(proname, status, notes)
VALUES ('promo_campaign_pay', 'system', 'The only caller of fn_promo_disburse for promo engine campaigns. The claim id is the retry key; one per player, phone and period; weekly budget per campaign.');

-- The window that is open now, or the next one within two weeks. A repeating
-- promo opens itself from its own days and hours: there is no schedule to miss.
CREATE FUNCTION smarter_private.promo_campaign_window(c smarter_private.promo_campaigns, p_now timestamptz)
RETURNS TABLE (opens_at timestamptz, closes_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT x.o, x.e FROM (
    SELECT c.starts_at AS o, c.ends_at AS e WHERE c.weekdays = '{}' AND c.from_minute IS NULL
    UNION ALL
    SELECT GREATEST(w.o, c.starts_at), LEAST(w.e, c.ends_at)
      FROM generate_series(0, 14) n
      CROSS JOIN LATERAL (SELECT (GREATEST(p_now, c.starts_at) AT TIME ZONE 'America/Chicago')::date + n AS d) day
      CROSS JOIN LATERAL (SELECT
        (day.d::timestamp + make_interval(mins => COALESCE(c.from_minute, 0)::integer)) AT TIME ZONE 'America/Chicago' AS o,
        (day.d::timestamp + make_interval(mins => COALESCE(c.to_minute, 1440)::integer)) AT TIME ZONE 'America/Chicago' AS e) w
     WHERE (c.weekdays <> '{}' OR c.from_minute IS NOT NULL)
       AND (c.weekdays = '{}' OR extract(dow FROM day.d)::smallint = ANY (c.weekdays))
  ) x
  WHERE (x.e IS NULL OR (x.e > p_now AND x.e > x.o))
  ORDER BY x.o LIMIT 1;
$fn$;

CREATE FUNCTION smarter_private.promo_campaign_period(p_cadence text, p_now timestamptz)
RETURNS text LANGUAGE sql STABLE
SET search_path TO 'pg_catalog'
AS $fn$
  SELECT CASE p_cadence
    WHEN 'daily' THEN to_char(p_now AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD')
    WHEN 'weekly' THEN to_char(p_now AT TIME ZONE 'America/Chicago', 'IYYY-"W"IW')
    ELSE 'once' END;
$fn$;

-- What this campaign can still pay this week: its fund or its budget, whichever is less.
CREATE FUNCTION smarter_private.promo_campaign_left(c smarter_private.promo_campaigns)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT LEAST(
    COALESCE(CASE WHEN c.union_id IS NOT NULL
      THEN (SELECT w.promo_wallet FROM public.union_wallets w WHERE w.union_id = c.union_id)
      ELSE (SELECT b.promo_balance FROM public.clubs b WHERE b.id = c.club_id) END, 0),
    COALESCE(c.weekly_budget, 0) - (SELECT COALESCE(sum(p.amount), 0) FROM smarter_private.promo_campaign_claims p
       WHERE p.campaign_id = c.id AND p.state = 'paid' AND p.paid_at >= date_trunc('week', now(), 'America/Chicago')));
$fn$;

-- ONE VERDICT. The card a player sees and the payment their claim makes both
-- come from here, so the page can never promise what the claim refuses.
CREATE FUNCTION smarter_private.promo_campaign_verdict(c smarter_private.promo_campaigns, p_user uuid, p_club uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_role text;
  v_open timestamptz;
  v_period text := smarter_private.promo_campaign_period(c.cadence, now());
  v_claim text;
  v_dep record;
  v_kept numeric;
  v_ready timestamptz;
  v_amount numeric := c.reward;
  v_left numeric;
  v_phone text;
BEGIN
  SELECT cm.role INTO v_role FROM public.club_members cm
   WHERE cm.club_id = p_club AND cm.user_id = p_user AND COALESCE(cm.is_active, true)
     AND COALESCE(cm.status, 'active') IN ('active', 'approved')
     AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active';
  IF v_role IS NULL OR c.status <> 'live'
     OR NOT (COALESCE(c.club_id = p_club, false) OR EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.union_id = c.union_id AND uc.club_id = p_club)) THEN
    RETURN jsonb_build_object('state', 'hidden');
  END IF;
  SELECT w.opens_at INTO v_open FROM smarter_private.promo_campaign_window(c, now()) w;
  IF v_open IS NULL THEN RETURN jsonb_build_object('state', 'hidden'); END IF;
  IF c.kind = 'spotlight' THEN
    RETURN jsonb_build_object('state', CASE WHEN v_open > now() THEN 'soon' ELSE 'info' END);
  END IF;

  v_left := smarter_private.promo_campaign_left(c);
  IF v_open > now() THEN
    -- Never advertise what the fund cannot pay.
    RETURN jsonb_build_object('state', CASE WHEN v_left >= COALESCE(c.reward, c.max_bonus) THEN 'soon' ELSE 'hidden' END, 'amount', v_amount);
  END IF;

  SELECT p.state INTO v_claim FROM smarter_private.promo_campaign_claims p
   WHERE p.campaign_id = c.id AND p.user_id = p_user AND p.period = v_period AND p.state <> 'declined';
  IF v_claim IS NOT NULL THEN
    RETURN jsonb_build_object('state', CASE v_claim WHEN 'paid' THEN 'claimed' ELSE 'pending' END,
      'amount', (SELECT p.amount FROM smarter_private.promo_campaign_claims p
                  WHERE p.campaign_id = c.id AND p.user_id = p_user AND p.period = v_period AND p.state <> 'declined'));
  END IF;
  -- An owner does not claim from the fund they run, and a test login is not a player.
  IF v_role IN ('owner', 'co_owner') OR public.fn_ca_is_fixture_account(p_user) THEN
    RETURN jsonb_build_object('state', 'blocked', 'reason', 'staff', 'amount', v_amount);
  END IF;

  IF c.kind = 'deposit_match' THEN
    IF v_role <> 'player' THEN RETURN jsonb_build_object('state', 'hidden'); END IF;
    -- The first deposit this player ever kept, in any club. A send that was
    -- taken back in full never happened.
    SELECT t.id, t.club_id, t.amount, t.created_at, t.transaction_type, t.reversible_until INTO v_dep
      FROM public.chip_transactions t
     WHERE t.to_user_id = p_user AND t.transaction_type IN ('agent_wallet_send', 'club_bank_send')
       AND COALESCE(t.metadata ->> 'destination', 'player_wallet') = 'player_wallet'
       AND t.from_user_id IS DISTINCT FROM p_user AND t.amount >= c.min_deposit
       AND t.is_reversed IS NOT TRUE AND t.clawed_back IS NOT TRUE
       AND COALESCE((t.metadata ->> 'claimed_back')::numeric, 0) < t.amount
     ORDER BY t.created_at, t.id LIMIT 1;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('state', CASE WHEN v_left >= c.max_bonus THEN 'deposit' ELSE 'hidden' END);
    END IF;
    IF v_dep.created_at < c.starts_at OR v_dep.club_id IS DISTINCT FROM p_club
       OR EXISTS (SELECT 1 FROM smarter_private.promo_campaign_claims p WHERE p.deposit_id = v_dep.id) THEN
      RETURN jsonb_build_object('state', 'hidden');
    END IF;
    -- What they kept: the deposit less anything handed back or cashed out since.
    SELECT v_dep.amount - GREATEST(COALESCE(sum(CASE WHEN l.from_type = 'player_wallet' THEN l.amount ELSE -l.amount END), 0), 0) INTO v_kept
      FROM public.chip_ledger l
     WHERE l.club_id = p_club AND l.created_at > v_dep.created_at AND COALESCE(l.status, 'posted') = 'posted'
       AND ((l.from_entity_id = p_user AND l.from_type = 'player_wallet'
             AND (l.to_type IN ('agent_wallet', 'club_treasury') OR (l.to_type = 'escrow' AND l.category = 'escrow_hold')))
         OR (l.to_entity_id = p_user AND l.to_type = 'player_wallet' AND l.from_type = 'escrow' AND l.category = 'escrow_release'));
    v_amount := LEAST(round(GREATEST(v_kept, 0) * c.match_percent / 100, 2), c.max_bonus);
    IF v_amount < 0.01 THEN RETURN jsonb_build_object('state', 'blocked', 'reason', 'returned'); END IF;
    v_ready := CASE v_dep.transaction_type WHEN 'agent_wallet_send' THEN COALESCE(v_dep.reversible_until, v_dep.created_at)
                    ELSE v_dep.created_at + interval '15 minutes' END;
    IF v_ready > now() THEN
      RETURN jsonb_build_object('state', 'waiting', 'amount', v_amount, 'ready_at', v_ready);
    END IF;
  END IF;

  IF c.max_claims IS NOT NULL AND (SELECT count(*) FROM smarter_private.promo_campaign_claims p
       WHERE p.campaign_id = c.id AND p.period = v_period AND p.state <> 'declined') >= c.max_claims THEN
    RETURN jsonb_build_object('state', 'gone', 'reason', 'all_claimed', 'amount', v_amount);
  END IF;
  IF v_left < v_amount THEN
    RETURN jsonb_build_object('state', 'gone', 'reason', 'budget', 'amount', v_amount);
  END IF;
  SELECT b.phone_hash INTO v_phone FROM public.ca_signup_promo_verified_phones b
    JOIN public.profiles p ON p.id = b.user_id AND p.phone_verified WHERE b.user_id = p_user;
  IF v_phone IS NULL THEN
    RETURN jsonb_build_object('state', 'verify_phone', 'amount', v_amount);
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.promo_campaign_claims p
              WHERE p.campaign_id = c.id AND p.phone_hash = v_phone AND p.period = v_period AND p.state <> 'declined') THEN
    RETURN jsonb_build_object('state', 'blocked', 'reason', 'phone_used', 'amount', v_amount);
  END IF;
  -- A household shares a device. That never costs a player who deposited
  -- (Dan, 2026-12-17); a free drop is one per device.
  IF c.kind <> 'deposit_match' AND EXISTS (
       SELECT 1 FROM public.anti_cheat_device_sightings mine
         JOIN public.anti_cheat_device_sightings s ON s.device_id = mine.device_id AND s.user_id <> p_user
         JOIN smarter_private.promo_campaign_claims p ON p.user_id = s.user_id AND p.campaign_id = c.id
              AND p.period = v_period AND p.state <> 'declined'
        WHERE mine.user_id = p_user) THEN
    RETURN jsonb_build_object('state', 'blocked', 'reason', 'device_used', 'amount', v_amount);
  END IF;
  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user) THEN
    RETURN jsonb_build_object('state', 'blocked', 'reason', 'review', 'amount', v_amount);
  END IF;
  -- Any promo credit ends an active 25 To 1K run, so it waits for the run.
  IF EXISTS (SELECT 1 FROM public.ca_bankroll_challenge_entries e
              WHERE e.user_id = p_user AND e.status = 'active' AND e.started_at > now() - interval '45 days') THEN
    RETURN jsonb_build_object('state', 'blocked', 'reason', 'bankroll_challenge', 'amount', v_amount);
  END IF;
  RETURN jsonb_build_object('state', 'open', 'amount', v_amount, 'period', v_period, 'phone_hash', v_phone,
    'deposit_id', CASE WHEN c.kind = 'deposit_match' THEN v_dep.id END, 'deposit_kept', v_kept);
END
$fn$;

-- The only place a campaign moves chips. The claim id is the retry key, and the
-- caller holds the campaign row, so budgets and limits are read one at a time.
CREATE FUNCTION smarter_private.promo_campaign_pay(p_claim_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  k smarter_private.promo_campaign_claims%ROWTYPE;
  c smarter_private.promo_campaigns%ROWTYPE;
  v_pay jsonb;
  v_multiplier numeric;
  v_role text := current_setting('request.jwt.claim.role', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_claims text := current_setting('request.jwt.claims', true);
BEGIN
  SELECT * INTO STRICT k FROM smarter_private.promo_campaign_claims p WHERE p.id = p_claim_id FOR UPDATE;
  SELECT * INTO STRICT c FROM smarter_private.promo_campaigns p WHERE p.id = k.campaign_id FOR UPDATE;
  IF k.state <> 'pending' THEN RAISE EXCEPTION 'Promo Claim Is Already Settled'; END IF;
  IF public.fn_platform_frozen() IS NOT FALSE OR public.fn_entry_purchases_frozen() IS NOT FALSE THEN
    RAISE EXCEPTION 'Promo Payments Are Paused' USING ERRCODE = 'PPT03';
  END IF;
  IF smarter_private.promo_campaign_left(c) < k.amount THEN
    RAISE EXCEPTION 'Promo Budget Is Used Up' USING ERRCODE = 'PPT04';
  END IF;
  -- Service context for this one internal transfer; an exception rolls it back.
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_pay := public.fn_promo_disburse(CASE WHEN c.union_id IS NOT NULL THEN 'union' ELSE 'club' END,
    COALESCE(c.union_id, c.club_id), 'player', k.user_id, k.amount, 'Promotion: ' || c.title, k.club_id, k.id);
  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  IF NOT COALESCE((v_pay ->> 'success')::boolean, false) OR COALESCE((v_pay ->> 'replayed')::boolean, true)
     OR (v_pay ->> 'amount')::numeric IS DISTINCT FROM k.amount THEN
    RAISE EXCEPTION 'Promo Credit Unavailable' USING DETAIL = COALESCE(v_pay ->> 'error', 'unconfirmed');
  END IF;
  UPDATE smarter_private.promo_campaign_claims p
     SET state = 'paid', paid_at = clock_timestamp(), transaction_id = (v_pay ->> 'transaction_id')::uuid
   WHERE p.id = k.id;
  -- The notice never decides whether the chips move.
  BEGIN
    SELECT s.multiplier INTO v_multiplier FROM public.ca_promo_play_through_settings s WHERE s.id;
    INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
    VALUES (k.user_id, 'bonus', trim_scale(k.amount)::text || ' Promo Chips Added',
      c.title || ': ' || trim_scale(k.amount)::text || ' Promo Chips Are In Your Club Wallet'
        || CASE WHEN v_multiplier > 0 THEN ' With A ' || trim_scale(v_multiplier)::text || 'x Play Through.' ELSE '.' END,
      jsonb_build_object('source', 'promo_campaign', 'campaign_id', c.id, 'club_id', k.club_id, 'amount', k.amount, 'op_id', k.id),
      '/hub/club-arena/clubs/' || k.club_id::text || '/promotions');
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
    RAISE WARNING 'promo notice for claim % failed: %', k.id, SQLERRM;
  END;
END
$fn$;

CREATE FUNCTION public.fn_club_promo_claim(p_club_id uuid, p_campaign_id uuid, p_proof text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  c smarter_private.promo_campaigns%ROWTYPE;
  v jsonb;
  v_id uuid;
  v_proof text := NULLIF(btrim(p_proof), '');
  v_deadline timestamptz := clock_timestamp() + interval '3 seconds';
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  LOOP
    BEGIN
      SELECT * INTO c FROM smarter_private.promo_campaigns p WHERE p.id = p_campaign_id FOR UPDATE NOWAIT;
      IF NOT FOUND THEN RETURN jsonb_build_object('state', 'hidden'); END IF;
      v := smarter_private.promo_campaign_verdict(c, v_actor, p_club_id);
      IF v ->> 'state' <> 'open' THEN RETURN v - 'phone_hash'; END IF;
      IF c.kind = 'micro_task' AND (v_proof IS NULL OR length(v_proof) NOT BETWEEN 3 AND 500) THEN
        RETURN jsonb_build_object('state', 'open', 'reason', 'proof_needed', 'amount', v -> 'amount');
      END IF;
      INSERT INTO smarter_private.promo_campaign_claims
        (campaign_id, user_id, club_id, period, state, amount, phone_hash, deposit_id, deposit_kept, proof)
      VALUES (c.id, v_actor, p_club_id, v ->> 'period', 'pending', (v ->> 'amount')::numeric, v ->> 'phone_hash',
              (v ->> 'deposit_id')::uuid, (v ->> 'deposit_kept')::numeric, CASE WHEN c.kind = 'micro_task' THEN v_proof END)
      RETURNING id INTO v_id;
      IF c.kind = 'micro_task' THEN
        RETURN jsonb_build_object('state', 'pending', 'amount', v -> 'amount');
      END IF;
      PERFORM smarter_private.promo_campaign_pay(v_id);
      RETURN jsonb_build_object('state', 'claimed', 'paid', true, 'amount', v -> 'amount');
    EXCEPTION
      -- Every refusal undoes the claim row with it, so the offer stays open.
      WHEN lock_not_available OR deadlock_detected OR serialization_failure THEN
        IF clock_timestamp() >= v_deadline THEN
          RETURN jsonb_build_object('state', 'open', 'reason', 'busy', 'amount', v -> 'amount');
        END IF;
      WHEN SQLSTATE 'PPT03' THEN
        RETURN jsonb_build_object('state', 'open', 'reason', 'frozen', 'amount', v -> 'amount');
      WHEN SQLSTATE 'PPT04' THEN
        RETURN jsonb_build_object('state', 'gone', 'reason', 'budget', 'amount', v -> 'amount');
    END;
    PERFORM pg_sleep(0.15);
  END LOOP;
END
$fn$;

-- What this player sees in this club: what is open first, then what opens next.
CREATE FUNCTION smarter_private.promo_campaigns_for(p_user uuid, p_club uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', c.id, 'kind', c.kind, 'title', c.title, 'blurb', c.blurb, 'banner', c.banner, 'icon', c.icon,
      'destination', c.destination, 'cadence', c.cadence, 'match_percent', c.match_percent, 'max_bonus', c.max_bonus,
      'reward', c.reward, 'task_url', c.task_url, 'task_steps', c.task_steps,
      'opens_at', w.opens_at, 'closes_at', w.closes_at,
      'play_through', (SELECT s.multiplier FROM public.ca_promo_play_through_settings s
                        WHERE s.id AND s.enforced_from IS NOT NULL AND s.enforced_from <= now()),
      'state', v.j ->> 'state', 'reason', v.j ->> 'reason', 'amount', v.j -> 'amount', 'ready_at', v.j -> 'ready_at')
      ORDER BY c.kind <> 'deposit_match', w.opens_at > now(), w.closes_at NULLS LAST, c.created_at, c.id), '[]'::jsonb)
    FROM smarter_private.promo_campaigns c
    CROSS JOIN LATERAL smarter_private.promo_campaign_window(c, now()) w
    CROSS JOIN LATERAL (SELECT smarter_private.promo_campaign_verdict(c, p_user, p_club) AS j) v
   WHERE c.status = 'live'
     AND (c.club_id = p_club OR c.union_id IN (SELECT uc.union_id FROM public.union_clubs uc WHERE uc.club_id = p_club))
     AND v.j ->> 'state' <> 'hidden';
$fn$;

-- THE ENGINE: one door for the operator. NULL action reads; every change is
-- logged with who made it. The Union owner runs Union offers from the Union
-- promo fund; a club's owner runs that club's offers from its promo wallet.
CREATE FUNCTION public.fn_club_promo_engine(p_club_id uuid, p_action text DEFAULT NULL, p_payload jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET lock_timeout TO '3s'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_union uuid;
  v_club uuid;
  c smarter_private.promo_campaigns%ROWTYPE;
  v_old jsonb;
  v_item jsonb;
  k smarter_private.promo_campaign_claims%ROWTYPE;
  v_ids uuid[] := '{}';
  v_status text;
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  SELECT u.id INTO v_union FROM public.union_clubs uc JOIN public.unions u ON u.id = uc.union_id
   WHERE uc.club_id = p_club_id AND u.owner_id = v_actor;
  SELECT b.id INTO v_club FROM public.clubs b WHERE b.id = p_club_id AND (b.owner_id = v_actor OR EXISTS (
    SELECT 1 FROM public.club_members m WHERE m.club_id = b.id AND m.user_id = v_actor AND m.role IN ('owner', 'co_owner')
       AND COALESCE(m.status, 'active') IN ('active', 'approved') AND COALESCE(m.membership_lifecycle_status::text, 'active') = 'active'));
  IF v_union IS NULL AND v_club IS NULL THEN RETURN jsonb_build_object('allowed', false); END IF;

  IF p_action IS NOT NULL THEN
    PERFORM public.fn_ca_require_second_factor();
    IF p_payload IS NULL OR p_action NOT IN ('save', 'status', 'review') THEN
      RAISE EXCEPTION 'Unknown Promo Action' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_action = 'save' THEN
    -- One promo, or a whole generated set: all of them are saved, or none.
    IF jsonb_typeof(p_payload) <> 'array' OR jsonb_array_length(p_payload) NOT BETWEEN 1 AND 12 THEN
      RAISE EXCEPTION 'Send Between 1 And 12 Promos' USING ERRCODE = '22023';
    END IF;
    FOR v_item IN SELECT x FROM jsonb_array_elements(p_payload) x LOOP
      v_old := NULL;
      IF v_item ->> 'id' IS NOT NULL THEN
        SELECT * INTO c FROM smarter_private.promo_campaigns p
         WHERE p.id = (v_item ->> 'id')::uuid AND (p.union_id = v_union OR p.club_id = v_club) AND p.status <> 'ended' FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Promo Not Found' USING ERRCODE = '22023'; END IF;
        v_old := to_jsonb(c);
      ELSE
        c := NULL;
        c.id := gen_random_uuid(); c.status := 'draft'; c.created_by := v_actor; c.created_at := now();
        c.kind := v_item ->> 'kind';
        IF v_item ->> 'fund' = 'union' THEN c.union_id := v_union; ELSE c.club_id := v_club; END IF;
        IF num_nonnulls(c.union_id, c.club_id) <> 1 THEN
          RAISE EXCEPTION 'You Cannot Use That Promo Fund' USING ERRCODE = '42501';
        END IF;
        IF (SELECT count(*) FROM smarter_private.promo_campaigns p
             WHERE p.status <> 'ended' AND (p.union_id = c.union_id OR p.club_id = c.club_id)) >= 40 THEN
          RAISE EXCEPTION 'End Some Promos First' USING ERRCODE = '22023';
        END IF;
      END IF;
      c.title := btrim(v_item ->> 'title'); c.blurb := COALESCE(btrim(v_item ->> 'blurb'), '');
      c.banner := v_item ->> 'banner'; c.icon := v_item ->> 'icon'; c.destination := v_item ->> 'destination';
      c.match_percent := (v_item ->> 'match_percent')::numeric; c.min_deposit := (v_item ->> 'min_deposit')::numeric;
      c.max_bonus := (v_item ->> 'max_bonus')::numeric; c.reward := (v_item ->> 'reward')::numeric;
      c.weekly_budget := (v_item ->> 'weekly_budget')::numeric; c.cadence := COALESCE(v_item ->> 'cadence', 'once');
      c.max_claims := (v_item ->> 'max_claims')::integer;
      c.weekdays := ARRAY(SELECT DISTINCT d::smallint FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(v_item -> 'weekdays') = 'array' THEN v_item -> 'weekdays' ELSE '[]'::jsonb END) d ORDER BY 1);
      c.from_minute := (v_item ->> 'from_minute')::smallint; c.to_minute := (v_item ->> 'to_minute')::smallint;
      c.task_url := v_item ->> 'task_url'; c.task_steps := NULLIF(btrim(v_item ->> 'task_steps'), '');
      -- A deposit offer's start decides who is a first depositor, so it never moves once set.
      IF v_old IS NULL OR c.kind <> 'deposit_match' THEN
        c.starts_at := COALESCE((v_item ->> 'starts_at')::timestamptz, c.starts_at, now());
      END IF;
      c.ends_at := (v_item ->> 'ends_at')::timestamptz; c.updated_at := clock_timestamp();
      BEGIN
        IF v_old IS NULL THEN
          INSERT INTO smarter_private.promo_campaigns SELECT c.*;
        ELSE
          UPDATE smarter_private.promo_campaigns p SET
            title = c.title, blurb = c.blurb, banner = c.banner, icon = c.icon, destination = c.destination,
            match_percent = c.match_percent, min_deposit = c.min_deposit, max_bonus = c.max_bonus, reward = c.reward,
            weekly_budget = c.weekly_budget, cadence = c.cadence, max_claims = c.max_claims, weekdays = c.weekdays,
            from_minute = c.from_minute, to_minute = c.to_minute, task_url = c.task_url, task_steps = c.task_steps,
            starts_at = c.starts_at, ends_at = c.ends_at, updated_at = c.updated_at
           WHERE p.id = c.id;
        END IF;
      EXCEPTION WHEN check_violation OR not_null_violation THEN
        RAISE EXCEPTION 'This Promo Is Missing Something Or Out Of Range' USING ERRCODE = '22023', DETAIL = SQLERRM;
      END;
      INSERT INTO smarter_private.promo_campaign_log(campaign_id, changed_by, action, before, after)
      VALUES (c.id, v_actor, 'save', v_old, to_jsonb(c));
      v_ids := v_ids || c.id;
    END LOOP;

  ELSIF p_action = 'status' THEN
    v_status := p_payload ->> 'status';
    SELECT * INTO c FROM smarter_private.promo_campaigns p
     WHERE p.id = (p_payload ->> 'id')::uuid AND (p.union_id = v_union OR p.club_id = v_club) FOR UPDATE;
    IF NOT FOUND OR c.status = 'ended' OR v_status IS NULL OR v_status NOT IN ('live', 'paused', 'ended')
       OR (c.status = 'draft' AND v_status = 'paused') THEN
      RAISE EXCEPTION 'That Change Is Not Available' USING ERRCODE = '22023';
    END IF;
    v_old := to_jsonb(c);
    IF v_status = 'live' THEN
      IF c.kind <> 'spotlight' AND smarter_private.promo_campaign_left(c) < COALESCE(c.reward, c.max_bonus) THEN
        RAISE EXCEPTION 'Fund The Promo Wallet First' USING ERRCODE = '22023';
      END IF;
      IF c.status = 'draft' AND c.starts_at < now() THEN c.starts_at := now(); END IF;
    END IF;
    IF v_status = 'ended' AND EXISTS (SELECT 1 FROM smarter_private.promo_campaign_claims p WHERE p.campaign_id = c.id AND p.state = 'pending') THEN
      RAISE EXCEPTION 'Review The Waiting Tasks First' USING ERRCODE = '22023';
    END IF;
    c.status := v_status; c.updated_at := clock_timestamp();
    BEGIN
      UPDATE smarter_private.promo_campaigns p SET status = c.status, starts_at = c.starts_at, updated_at = c.updated_at WHERE p.id = c.id;
    EXCEPTION
      WHEN unique_violation THEN RAISE EXCEPTION 'A Deposit Bonus Is Already Running' USING ERRCODE = '22023';
      WHEN check_violation THEN RAISE EXCEPTION 'This Promo Has Already Finished. Change Its Dates First' USING ERRCODE = '22023';
    END;
    INSERT INTO smarter_private.promo_campaign_log(campaign_id, changed_by, action, before, after)
    VALUES (c.id, v_actor, v_status, v_old, to_jsonb(c));

  ELSIF p_action = 'review' THEN
    SELECT p.* INTO k FROM smarter_private.promo_campaign_claims p WHERE p.id = (p_payload ->> 'id')::uuid;
    SELECT * INTO c FROM smarter_private.promo_campaigns p
     WHERE p.id = k.campaign_id AND (p.union_id = v_union OR p.club_id = v_club) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'That Task Is Not Yours To Review' USING ERRCODE = '42501'; END IF;
    SELECT p.* INTO k FROM smarter_private.promo_campaign_claims p WHERE p.id = k.id FOR UPDATE;
    IF k.state <> 'pending' THEN RAISE EXCEPTION 'That Task Was Already Reviewed' USING ERRCODE = '22023'; END IF;
    IF k.user_id = v_actor THEN RAISE EXCEPTION 'You Cannot Review Your Own Task' USING ERRCODE = '42501'; END IF;
    IF (p_payload ->> 'approve')::boolean IS TRUE THEN
      IF EXISTS (SELECT 1 FROM public.ca_bankroll_challenge_entries e
                  WHERE e.user_id = k.user_id AND e.status = 'active' AND e.started_at > now() - interval '45 days') THEN
        RAISE EXCEPTION 'This Player Is In A Bankroll Challenge. Approve It When The Run Ends' USING ERRCODE = '22023';
      END IF;
      UPDATE smarter_private.promo_campaign_claims p SET reviewed_by = v_actor WHERE p.id = k.id;
      PERFORM smarter_private.promo_campaign_pay(k.id);
    ELSIF (p_payload ->> 'approve')::boolean IS FALSE THEN
      UPDATE smarter_private.promo_campaign_claims p
         SET state = 'declined', reviewed_by = v_actor, note = NULLIF(left(btrim(p_payload ->> 'note'), 200), '') WHERE p.id = k.id;
      INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
      VALUES (k.user_id, 'bonus', 'Your Task Was Not Approved',
        c.title || ' Could Not Be Confirmed. ' || COALESCE(NULLIF(left(btrim(p_payload ->> 'note'), 200), '') || ' ', '') || 'You Can Send It Again.',
        jsonb_build_object('source', 'promo_campaign', 'campaign_id', c.id, 'club_id', k.club_id),
        '/hub/club-arena/clubs/' || k.club_id::text || '/promotions');
    ELSE
      RAISE EXCEPTION 'Approve Or Decline The Task' USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN jsonb_build_object('allowed', true, 'saved', to_jsonb(v_ids),
    'funds', jsonb_strip_nulls(jsonb_build_object(
      'union', CASE WHEN v_union IS NOT NULL THEN (SELECT round(COALESCE(w.promo_wallet, 0), 2) FROM public.union_wallets w WHERE w.union_id = v_union) END,
      'club', CASE WHEN v_club IS NOT NULL THEN (SELECT round(COALESCE(b.promo_balance, 0), 2) FROM public.clubs b WHERE b.id = v_club) END)),
    'campaigns', (SELECT COALESCE(jsonb_agg(to_jsonb(p) - ARRAY['created_by', 'union_id', 'club_id']
        || jsonb_build_object('fund', CASE WHEN p.union_id IS NOT NULL THEN 'union' ELSE 'club' END,
             'opens_at', (SELECT w.opens_at FROM smarter_private.promo_campaign_window(p, now()) w),
             'can_pay', p.kind = 'spotlight' OR smarter_private.promo_campaign_left(p) >= COALESCE(p.reward, p.max_bonus),
             'claims', s.n, 'chips_paid', s.paid, 'paid_this_week', s.week)
        ORDER BY array_position(ARRAY['live', 'paused', 'draft', 'ended'], p.status), p.created_at DESC), '[]'::jsonb)
      FROM (SELECT q.* FROM smarter_private.promo_campaigns q WHERE (q.union_id = v_union OR q.club_id = v_club)
             AND (q.status <> 'ended' OR q.updated_at > now() - interval '30 days')) p
      CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE x.state = 'paid') AS n, COALESCE(sum(x.amount) FILTER (WHERE x.state = 'paid'), 0) AS paid,
          COALESCE(sum(x.amount) FILTER (WHERE x.state = 'paid' AND x.paid_at >= date_trunc('week', now(), 'America/Chicago')), 0) AS week
          FROM smarter_private.promo_campaign_claims x WHERE x.campaign_id = p.id) s),
    'reviews', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'amount', r.amount, 'proof', r.proof,
          'player', COALESCE(public.fn_player_display_name(r.user_id), 'Player'), 'sent_at', r.created_at) ORDER BY r.created_at), '[]'::jsonb)
      FROM (SELECT x.id, x.amount, x.proof, x.user_id, x.created_at, p.title FROM smarter_private.promo_campaign_claims x
              JOIN smarter_private.promo_campaigns p ON p.id = x.campaign_id AND (p.union_id = v_union OR p.club_id = v_club)
             WHERE x.state = 'pending' ORDER BY x.created_at LIMIT 50) r));
END
$fn$;

-- The one read behind the lobby count and the page now carries the campaigns.
CREATE OR REPLACE FUNCTION public.fn_club_promo_ready(p_club_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_out jsonb := '{}'::jsonb;
  v_failed text[] := '{}';
  v_wheel jsonb; v_part jsonb;
  v_phone boolean; v_email boolean; v_entry text;
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  SELECT p.phone_verified IS TRUE,
         p.email_verified IS TRUE OR (u.email_confirmed_at IS NOT NULL
           AND COALESCE(u.raw_app_meta_data ->> 'provider', '') IN ('google', 'apple'))
    INTO v_phone, v_email FROM public.profiles p JOIN auth.users u ON u.id = p.id WHERE p.id = v_actor;
  IF FOUND THEN
    v_out := v_out || jsonb_build_object('verify_phone', NOT v_phone, 'verify_email', v_phone AND NOT v_email);
  ELSE v_failed := v_failed || 'profile'::text; END IF;

  SELECT e.status INTO v_entry FROM public.ca_bankroll_challenge_entries e WHERE e.user_id = v_actor;
  v_out := v_out || jsonb_build_object('bankroll_challenge', v_entry IS NULL OR v_entry = 'active');

  BEGIN
    v_out := v_out || jsonb_build_object('referral', public.fn_ca_promo_referral_status(p_club_id));
  EXCEPTION WHEN OTHERS THEN v_failed := v_failed || 'referral'::text; END;

  BEGIN
    v_out := v_out || jsonb_build_object('campaigns', smarter_private.promo_campaigns_for(v_actor, p_club_id));
  EXCEPTION WHEN OTHERS THEN v_failed := v_failed || 'campaigns'::text; END;

  BEGIN
    v_wheel := public.fn_wheel_state_v2(p_club_id, 100);
    v_part := public.fn_wheel_welcome_state(p_club_id);
    v_out := v_out || jsonb_build_object('welcome_spin',
      COALESCE((v_wheel ->> 'available')::boolean, false)
      AND COALESCE((v_part ->> 'ok')::boolean, false) AND COALESCE((v_part ->> 'enabled')::boolean, false)
      AND NOT COALESCE((v_part ->> 'used')::boolean, true)
      AND COALESCE((v_wheel #>> '{welcome,available}')::boolean, (v_part ->> 'available')::boolean, false));
    v_part := public.fn_wheel_daily_bonus_state(p_club_id);
    v_out := v_out || jsonb_build_object('bonus_spin',
      COALESCE((v_wheel ->> 'available')::boolean, false)
      AND COALESCE((v_part ->> 'available')::boolean, false) AND COALESCE((v_part ->> 'ticket_count')::integer, 0) > 0);
  EXCEPTION WHEN OTHERS THEN v_failed := v_failed || 'wheel'::text; END;

  RETURN v_out || jsonb_build_object('failed', to_jsonb(v_failed));
END
$fn$;

REVOKE ALL ON FUNCTION smarter_private.promo_campaign_window(smarter_private.promo_campaigns, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_campaign_period(text, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_campaign_left(smarter_private.promo_campaigns) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_campaign_verdict(smarter_private.promo_campaigns, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_campaign_pay(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_campaigns_for(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_club_promo_ready(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_promo_ready(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.fn_club_promo_claim(uuid, uuid, text), public.fn_club_promo_engine(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_promo_claim(uuid, uuid, text), public.fn_club_promo_engine(uuid, text, jsonb) TO authenticated;

-- THE FIRST DEPOSIT BONUS, live from this moment for every club of the Union.
INSERT INTO smarter_private.promo_campaigns
  (union_id, kind, title, blurb, banner, icon, match_percent, min_deposit, max_bonus, weekly_budget, status, created_by)
SELECT u.id, 'deposit_match', 'First Deposit Bonus', '25% More Chips On Your First Deposit', 'first-deposit', 'first-deposit',
       25, 1, 250, 2500, 'live', u.owner_id
  FROM public.unions u WHERE u.id = 'fade0000-0000-0000-0000-000000000001' AND u.owner_id IS NOT NULL;

DO $postcheck$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_promo_ready(uuid)'::regprocedure)) IS DISTINCT FROM '19f7b630d7d87b219c8eea1d1a23e8af' THEN
    RAISE EXCEPTION 'post-image mismatch: fn_club_promo_ready';
  END IF;
END
$postcheck$;

-- @probe-for: smarter_private.promo_campaign_verdict
-- Read for a real member where the database has one: the whole deposit path runs.
DO $probe$
DECLARE
  c smarter_private.promo_campaigns%ROWTYPE;
  v_member record;
  v jsonb;
BEGIN
  SELECT * INTO c FROM smarter_private.promo_campaigns p WHERE p.kind = 'deposit_match' LIMIT 1;
  SELECT cm.user_id, cm.club_id INTO v_member FROM public.club_members cm
    JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = c.union_id
   WHERE cm.role = 'player' AND cm.status = 'active' LIMIT 1;
  v := smarter_private.promo_campaign_verdict(c, COALESCE(v_member.user_id, gen_random_uuid()), COALESCE(v_member.club_id, gen_random_uuid()));
  IF v ->> 'state' IS NULL THEN RAISE EXCEPTION 'The Verdict Answered Nothing'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.promo_campaign_pay
-- A claim that does not exist pays nothing; the paying path is proved on
-- production's schema by the rehearsal and in CI by tests/sql/promo-engine.sql.
DO $probe$
BEGIN
  BEGIN
    PERFORM smarter_private.promo_campaign_pay(gen_random_uuid());
    RAISE EXCEPTION 'Paid A Claim That Does Not Exist';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_promo_claim
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_club_promo_claim(gen_random_uuid(), gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_promo_engine
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_club_promo_engine(gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_promo_ready
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_club_promo_ready(gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
