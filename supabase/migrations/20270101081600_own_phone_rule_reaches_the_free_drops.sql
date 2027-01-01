-- The own-phone rule reaches the free-drop campaigns.
--
-- Dan, 2027-01-01 01:34 America/Chicago: "the rule one phone one device, if its
-- its own phone, and phone number... it should never be flagged." A free drop
-- was one per device; a player with their own phone and number now gets theirs
-- even when somebody else in the house claimed on the same computer. One per
-- phone number still holds.
--
-- @replaces-md5: smarter_private.promo_campaign_rules(smarter_private.promo_campaigns,uuid,uuid)=a453ffb370d79df6f2d630272049a73c
-- @live-proof: position('OWN_PHONE_OWN_NUMBER_20270101' in pg_get_functiondef('smarter_private.promo_campaign_rules(smarter_private.promo_campaigns,uuid,uuid)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION smarter_private.promo_campaign_rules(c smarter_private.promo_campaigns, p_user uuid, p_club uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_role text;
  v_staff boolean;
  v_open timestamptz;
  v_period text := smarter_private.promo_campaign_period(c.cadence, now());
  v_deposit boolean := c.kind IN ('deposit_match', 'deposit_reload');
  v_claim record;
  v_dep record;
  v_out numeric;
  v_kept numeric;
  v_ready timestamptz;
  v_amount numeric := c.reward;
  v_left numeric;
  v_phone text;
  v_host jsonb;
  v_cap numeric := c.max_bonus;
BEGIN
  SELECT cm.role INTO v_role FROM public.club_members cm
   WHERE cm.club_id = p_club AND cm.user_id = p_user AND COALESCE(cm.is_active, true)
     AND COALESCE(cm.status, 'active') IN ('active', 'approved')
     AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active';
  IF v_role IS NULL OR c.status <> 'live'
     OR NOT (COALESCE(c.club_id = p_club, false) OR EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.union_id = c.union_id AND uc.club_id = p_club)) THEN
    RETURN jsonb_build_object('state', 'hidden');
  END IF;
  v_staff := v_role IN ('owner', 'co_owner') OR (v_deposit AND v_role IN ('agent', 'super_agent', 'sub_agent'));
  SELECT w.opens_at INTO v_open FROM smarter_private.promo_campaign_window(c, now()) w;
  IF v_open IS NULL THEN RETURN jsonb_build_object('state', 'hidden'); END IF;
  IF (c.kind = 'spotlight' OR v_open > now()) AND NOT v_staff AND NOT smarter_private.promo_in_audience(c, p_user, now()) THEN
    RETURN jsonb_build_object('state', 'hidden');
  END IF;
  IF c.kind = 'spotlight' THEN
    RETURN jsonb_build_object('state', CASE WHEN v_open > now() THEN 'soon' ELSE 'info' END);
  END IF;

  v_left := smarter_private.promo_campaign_left(c);
  IF v_open > now() THEN
    -- Never advertise what the fund cannot pay.
    RETURN jsonb_build_object('state', CASE WHEN v_left >= COALESCE(c.reward, c.max_bonus) THEN 'soon' ELSE 'hidden' END, 'amount', v_amount);
  END IF;

  -- THE DEPOSIT THIS OFFER MATCHES.
  SELECT NULL::uuid AS id, NULL::timestamptz AS created_at INTO v_dep;
  IF c.kind = 'deposit_match' THEN
    -- The first deposit this player ever kept, in any club.
    SELECT d.* INTO v_dep FROM smarter_private.promo_deposits(p_user) d
     WHERE d.amount >= c.min_deposit ORDER BY d.created_at, d.id LIMIT 1;
  ELSIF c.kind = 'deposit_reload' THEN
    -- Their next one: made here in the last 7 days, after an earlier deposit,
    -- in a week whose reload bonus they have not had.
    SELECT d.* INTO v_dep FROM smarter_private.promo_deposits(p_user) d
     WHERE d.club_id = p_club AND d.amount >= c.min_deposit
       AND d.created_at >= GREATEST(c.starts_at, now() - interval '7 days')
       AND EXISTS (SELECT 1 FROM smarter_private.promo_deposits(p_user) f
                    WHERE f.amount >= 1 AND (f.created_at, f.id) < (d.created_at, d.id))
       AND NOT EXISTS (SELECT 1 FROM smarter_private.promo_campaign_claims p WHERE p.deposit_id = d.id)
       AND NOT EXISTS (SELECT 1 FROM smarter_private.promo_campaign_claims p WHERE p.campaign_id = c.id AND p.user_id = p_user
                         AND p.period = smarter_private.promo_campaign_period(c.cadence, d.created_at) AND p.state <> 'declined')
     ORDER BY d.created_at, d.id LIMIT 1;
    IF FOUND THEN v_period := smarter_private.promo_campaign_period(c.cadence, v_dep.created_at); END IF;
  END IF;

  SELECT p.state, p.amount INTO v_claim FROM smarter_private.promo_campaign_claims p
   WHERE p.campaign_id = c.id AND p.user_id = p_user AND p.period = v_period AND p.state <> 'declined';
  IF FOUND THEN
    RETURN jsonb_build_object('state', CASE v_claim.state WHEN 'paid' THEN 'claimed' ELSE 'pending' END, 'amount', v_claim.amount);
  END IF;

  IF v_deposit THEN
    v_host := smarter_private.promo_deposit_host(c.id, c.max_bonus, p_user, p_club, v_role);
    v_cap := (v_host ->> 'cap')::numeric;
    -- The host sees it on or off, so they know where the switch is.
    IF v_staff THEN
      RETURN jsonb_build_object('state', 'blocked', 'amount', v_amount, 'reason', CASE
        WHEN NOT (v_host ->> 'mine')::boolean THEN 'setup'
        WHEN NOT (v_host ->> 'on')::boolean THEN 'club_off'
        WHEN v_role IN ('owner', 'co_owner') THEN 'staff' ELSE 'host_on' END);
    END IF;
  END IF;
  -- An owner does not claim from the fund they run, and a test login is not a player.
  IF v_staff OR public.fn_ca_is_fixture_account(p_user) THEN
    RETURN jsonb_build_object('state', 'blocked', 'reason', 'staff', 'amount', v_amount);
  END IF;
  IF NOT smarter_private.promo_in_audience(c, p_user, CASE WHEN v_deposit THEN COALESCE(v_dep.created_at, now()) ELSE now() END) THEN
    RETURN jsonb_build_object('state', 'hidden');
  END IF;
  SELECT b.phone_hash INTO v_phone FROM public.ca_signup_promo_verified_phones b
    JOIN public.profiles p ON p.id = b.user_id AND p.phone_verified WHERE b.user_id = p_user;

  IF v_deposit THEN
    IF v_role <> 'player' THEN RETURN jsonb_build_object('state', 'hidden'); END IF;
    IF v_dep.id IS NULL THEN
      -- A reload is for a player who has already made a first deposit.
      IF c.kind = 'deposit_reload' AND NOT EXISTS (SELECT 1 FROM smarter_private.promo_deposits(p_user) f WHERE f.amount >= 1) THEN
        RETURN jsonb_build_object('state', 'hidden');
      END IF;
      IF v_left < v_cap THEN RETURN smarter_private.promo_campaign_gone(c, v_cap, NULL) || jsonb_build_object('max_bonus', v_cap); END IF;
      RETURN jsonb_build_object('state', 'deposit', 'contact_phone', v_host ->> 'phone', 'max_bonus', v_cap,
        'needs_phone', v_phone IS NULL);
    END IF;
    IF v_dep.created_at < c.starts_at OR v_dep.club_id IS DISTINCT FROM p_club
       OR EXISTS (SELECT 1 FROM smarter_private.promo_campaign_claims p WHERE p.deposit_id = v_dep.id) THEN
      RETURN jsonb_build_object('state', 'hidden');
    END IF;
    -- What they kept: this deposit, less anything handed back or cashed out. A
    -- first deposit counts here, from the deposit. A reload counts in every club,
    -- from 7 days before it, so chips cashed out and sent back in are not new
    -- money; and an earlier deposit never makes up for them.
    IF c.kind = 'deposit_reload' THEN
      v_out := smarter_private.promo_cashed_out(p_user, v_dep.created_at - interval '7 days');
    ELSE
      SELECT GREATEST(COALESCE(sum(CASE WHEN l.from_type = 'player_wallet' THEN l.amount ELSE -l.amount END), 0), 0) INTO v_out
        FROM public.chip_ledger l
       WHERE l.club_id = p_club AND l.created_at > v_dep.created_at AND COALESCE(l.status, 'posted') = 'posted'
         AND ((l.from_entity_id = p_user AND l.from_type = 'player_wallet'
               AND (l.to_type IN ('agent_wallet', 'club_treasury') OR (l.to_type = 'escrow' AND l.category = 'escrow_hold')))
           OR (l.to_entity_id = p_user AND l.to_type = 'player_wallet' AND l.from_type = 'escrow' AND l.category = 'escrow_release'));
    END IF;
    v_kept := v_dep.amount - v_out;
    v_amount := LEAST(round(GREATEST(v_kept, 0) * c.match_percent / 100, 2), c.max_bonus, v_cap);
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
  IF v_left < v_amount THEN RETURN smarter_private.promo_campaign_gone(c, v_amount, v_amount); END IF;
  IF v_phone IS NULL THEN
    RETURN jsonb_build_object('state', 'verify_phone', 'amount', v_amount);
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.promo_campaign_claims p
              WHERE p.campaign_id = c.id AND p.phone_hash = v_phone AND p.period = v_period AND p.state <> 'declined') THEN
    RETURN jsonb_build_object('state', 'blocked', 'reason', 'phone_used', 'amount', v_amount);
  END IF;
  -- A household shares a device. That never costs a player who deposited
  -- (Dan, 2026-12-17); a free drop is one per device.
  -- OWN_PHONE_OWN_NUMBER_20270101: nor one with their own phone and number.
  IF NOT v_deposit AND NOT smarter_private.fn_ca_has_own_phone_and_number(p_user) AND EXISTS (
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
    'deposit_id', v_dep.id, 'deposit_kept', v_kept);
END
$fn$;

REVOKE ALL ON FUNCTION smarter_private.promo_campaign_rules(smarter_private.promo_campaigns,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.promo_campaign_rules
DO $probe$
DECLARE
  v_nobody uuid := gen_random_uuid();
BEGIN
  PERFORM smarter_private.promo_campaign_rules(c, v_nobody, v_nobody)
    FROM smarter_private.promo_campaigns c LIMIT 1;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
