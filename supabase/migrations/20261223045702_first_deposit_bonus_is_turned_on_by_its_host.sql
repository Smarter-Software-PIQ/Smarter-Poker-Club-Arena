-- 20261223045702_first_deposit_bonus_is_turned_on_by_its_host.sql
--
-- THE FIRST DEPOSIT BONUS IS OFF UNTIL ITS HOST TURNS IT ON, AND A PLAYER'S
-- PRESS TEXTS THAT HOST.
--
-- Dan, 2026-12-22: "THE 25% FIRST TIME BONUS NEEDS TO LINK TO THE CLUB OWNERS
-- PHONE NUMBER. SO WHEN THEY CLICK, IT AUTO CREATES THE TEXT MESSAGE. THIS
-- SHOULD BE 'HIDDEN' UNTIL APPROVED BY THE CLUB OWNER. AGENTS SHOULD BE ALLOWED
-- TO 'ACTIVATE THIS AS WELL' AND ADJUST THE 'TOTAL BONUS AWARD' TO THERE
-- DOWNLINES AS WELL. SAME THING, SHOULDN'T BE ACTIVE OR SHOWING UNTIL THEY TURN
-- IT ON. (MAKE SURE THEY KNOW THEY NEED TO TURN IT ON AND LINK THERE NUMBER)."
--
-- ROOT CAUSE OF WHAT WAS THERE. 20261222191837 seeded the offer 'live' for every
-- club of the Union and sent the player to the cashier, but a deposit is a send
-- of chips by an agent or the club bank: the player had nobody to ask, and no
-- owner or agent had agreed to take the request.
--
-- WHAT CHANGES:
--   * smarter_private.promo_deposit_hosts: one switch for a club (its owner or
--     co-owner) and one for each agent in it. On needs a mobile number.
--   * The one verdict hides a deposit_match until the club's switch is on, and
--     from an agent's own players until that agent's is on too. The owner and
--     the agents always see the card, saying whether theirs is on.
--   * A player who has not deposited gets the host's number with the card, and
--     the client opens a text to it. A player with an agent texts the agent.
--   * The most one player can get is the least of the offer's, the club's and
--     the agent's figure, so a host can lower the award and never raise it.
--   * public.fn_club_promo_deposit_host is the host's own door. It moves no
--     chips; every change is logged in promo_campaign_log.
--   * Each owner, co-owner and agent of a club that can run the offer is told
--     once where the switch is.
--
-- MONEY: nothing new pays. A claim still goes through promo_campaign_pay and
-- fn_promo_disburse, under the same weekly budget and once-only indexes. No
-- claim existed when this was written (read 2026-12-23), so hiding the offer
-- takes nothing from anyone.
--
-- No table, trigger, foreign key or lock on a hot table.
--
-- ROLLBACK (a new migration): restore promo_campaign_verdict and
-- promo_campaigns_for from 20261222191837 and drop fn_club_promo_deposit_host.
-- @live-proof: to_regprocedure('public.fn_club_promo_deposit_host(uuid,jsonb)') IS NOT NULL AND to_regclass('smarter_private.promo_deposit_hosts') IS NOT NULL AND position('promo_deposit_host(' IN pg_get_functiondef('smarter_private.promo_campaign_verdict(smarter_private.promo_campaigns,uuid,uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('anon','public.fn_club_promo_deposit_host(uuid,jsonb)','execute') AND NOT has_function_privilege('authenticated','smarter_private.promo_deposit_host(uuid,numeric,uuid,uuid,text)','execute')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $precheck$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.promo_campaign_verdict(smarter_private.promo_campaigns,uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'ef68216d487cbfadf1bee6edba800007' THEN
    RAISE EXCEPTION 'pre-flight failed: promo_campaign_verdict changed since it was read';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.promo_campaigns_for(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '76bc6b4ac93e1b15950f714c55e4ae3b' THEN
    RAISE EXCEPTION 'pre-flight failed: promo_campaigns_for changed since it was read';
  END IF;
END
$precheck$;

CREATE TABLE smarter_private.promo_deposit_hosts (
  campaign_id uuid NOT NULL,
  club_id uuid NOT NULL,
  scope text NOT NULL CHECK (scope IN ('club', 'agent')),
  -- The club itself for the owner's switch, the agent's own id for an agent's.
  host_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  phone text CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  max_bonus numeric CHECK (max_bonus BETWEEN 1 AND 10000 AND max_bonus = round(max_bonus, 2)),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, club_id, scope, host_id),
  CONSTRAINT promo_deposit_host_on_has_a_number CHECK (NOT enabled OR phone IS NOT NULL),
  CONSTRAINT promo_deposit_host_club_key CHECK (scope <> 'club' OR host_id = club_id)
);
ALTER TABLE smarter_private.promo_deposit_hosts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.promo_deposit_hosts FROM PUBLIC, anon, authenticated, service_role;

-- Who hosts this player's first deposit in this club, and whether it is on.
--   on    the bonus shows: the club's switch is on, and the agent's for a downline player
--   mine  the caller's own switch is on (an owner's is the club's)
--   cap   the most one player can get: the offer's, the club's and the agent's, whichever is least
CREATE FUNCTION smarter_private.promo_deposit_host(p_campaign uuid, p_max numeric, p_user uuid, p_club uuid, p_role text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_club smarter_private.promo_deposit_hosts%ROWTYPE;
  v_agent smarter_private.promo_deposit_hosts%ROWTYPE;
  v_agent_id uuid;
BEGIN
  SELECT * INTO v_club FROM smarter_private.promo_deposit_hosts h
   WHERE h.campaign_id = p_campaign AND h.club_id = p_club AND h.scope = 'club' AND h.host_id = p_club;
  IF p_role IN ('owner', 'co_owner') THEN
    RETURN jsonb_build_object('on', COALESCE(v_club.enabled, false), 'mine', COALESCE(v_club.enabled, false),
      'phone', v_club.phone, 'cap', LEAST(p_max, COALESCE(v_club.max_bonus, p_max)));
  END IF;
  IF p_role IN ('agent', 'super_agent', 'sub_agent') THEN
    v_agent_id := p_user;
  ELSE
    SELECT m.agent_id INTO v_agent_id FROM public.club_members m
      JOIN public.club_members a ON a.club_id = m.club_id AND a.user_id = m.agent_id
       AND a.role IN ('agent', 'super_agent', 'sub_agent') AND COALESCE(a.is_active, true)
       AND COALESCE(a.status, 'active') IN ('active', 'approved')
     WHERE m.club_id = p_club AND m.user_id = p_user;
  END IF;
  IF v_agent_id IS NULL THEN
    RETURN jsonb_build_object('on', COALESCE(v_club.enabled, false), 'mine', false,
      'phone', v_club.phone, 'cap', LEAST(p_max, COALESCE(v_club.max_bonus, p_max)));
  END IF;
  SELECT * INTO v_agent FROM smarter_private.promo_deposit_hosts h
   WHERE h.campaign_id = p_campaign AND h.club_id = p_club AND h.scope = 'agent' AND h.host_id = v_agent_id;
  RETURN jsonb_build_object('on', COALESCE(v_club.enabled, false) AND COALESCE(v_agent.enabled, false),
    'mine', COALESCE(v_agent.enabled, false), 'phone', v_agent.phone,
    'cap', LEAST(p_max, COALESCE(v_club.max_bonus, p_max), COALESCE(v_agent.max_bonus, p_max)));
END
$fn$;

CREATE OR REPLACE FUNCTION smarter_private.promo_campaign_verdict(c smarter_private.promo_campaigns, p_user uuid, p_club uuid)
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
  -- THE HOST TURNS IT ON (Dan, 2026-12-22). A first deposit is a text to the
  -- club owner or to the player's own agent, so the bonus is hidden in a club
  -- until its owner turns it on and links a number, and hidden from an agent's
  -- players until that agent does. The host sees it either way, so they know.
  IF c.kind = 'deposit_match' THEN
    v_host := smarter_private.promo_deposit_host(c.id, c.max_bonus, p_user, p_club, v_role);
    IF v_role IN ('owner', 'co_owner', 'agent', 'super_agent', 'sub_agent') THEN
      RETURN jsonb_build_object('state', 'blocked', 'amount', v_amount, 'reason', CASE
        WHEN NOT (v_host ->> 'mine')::boolean THEN 'setup'
        WHEN NOT (v_host ->> 'on')::boolean THEN 'club_off'
        WHEN v_role IN ('owner', 'co_owner') THEN 'staff' ELSE 'host_on' END);
    END IF;
    IF NOT (v_host ->> 'on')::boolean THEN RETURN jsonb_build_object('state', 'hidden'); END IF;
    v_cap := (v_host ->> 'cap')::numeric;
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
      RETURN jsonb_build_object('state', CASE WHEN v_left >= v_cap THEN 'deposit' ELSE 'hidden' END,
        'contact_phone', v_host ->> 'phone', 'max_bonus', v_cap);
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

CREATE OR REPLACE FUNCTION smarter_private.promo_campaigns_for(p_user uuid, p_club uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', c.id, 'kind', c.kind, 'title', c.title, 'blurb', c.blurb, 'banner', c.banner, 'icon', c.icon,
      'destination', c.destination, 'cadence', c.cadence, 'match_percent', c.match_percent,
      'max_bonus', COALESCE((v.j ->> 'max_bonus')::numeric, c.max_bonus), 'contact_phone', v.j ->> 'contact_phone',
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

-- THE HOST'S SWITCH: a club's owner or co-owner for the club, an agent for
-- their own downline. NULL reads. A switch cannot be on without a number, and
-- nobody can set an award above the offer's own (or, for an agent, the club's).
-- It moves no chips: the claim still pays through promo_campaign_pay.
CREATE FUNCTION public.fn_club_promo_deposit_host(p_club_id uuid, p_payload jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET lock_timeout TO '3s'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_role text;
  v_scope text;
  v_host uuid;
  c smarter_private.promo_campaigns%ROWTYPE;
  h smarter_private.promo_deposit_hosts%ROWTYPE;
  v_old jsonb;
  v_ceiling numeric;
  v_club_on boolean;
  v_digits text;
  v_phone text;
  v_enabled boolean;
  v_max numeric;
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  SELECT CASE WHEN b.owner_id = v_actor THEN 'owner' ELSE m.role END INTO v_role
    FROM public.clubs b
    LEFT JOIN public.club_members m ON m.club_id = b.id AND m.user_id = v_actor AND COALESCE(m.is_active, true)
     AND COALESCE(m.status, 'active') IN ('active', 'approved')
     AND COALESCE(m.membership_lifecycle_status::text, 'active') = 'active'
   WHERE b.id = p_club_id;
  v_scope := CASE WHEN v_role IN ('owner', 'co_owner') THEN 'club'
                  WHEN v_role IN ('agent', 'super_agent', 'sub_agent') THEN 'agent' END;
  IF v_scope IS NULL THEN RETURN jsonb_build_object('allowed', false); END IF;
  v_host := CASE v_scope WHEN 'club' THEN p_club_id ELSE v_actor END;

  SELECT * INTO c FROM smarter_private.promo_campaigns p
   WHERE p.kind = 'deposit_match' AND p.status = 'live'
     AND (p.club_id = p_club_id OR p.union_id IN (SELECT uc.union_id FROM public.union_clubs uc WHERE uc.club_id = p_club_id))
   ORDER BY p.club_id IS NULL, p.created_at LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('allowed', true); END IF;

  SELECT COALESCE(k.enabled, false), LEAST(c.max_bonus, COALESCE(k.max_bonus, c.max_bonus)) INTO v_club_on, v_ceiling
    FROM (SELECT 1) one LEFT JOIN smarter_private.promo_deposit_hosts k
      ON k.campaign_id = c.id AND k.club_id = p_club_id AND k.scope = 'club' AND k.host_id = p_club_id;
  IF v_scope = 'club' THEN v_ceiling := c.max_bonus; END IF;

  IF p_payload IS NOT NULL THEN
    PERFORM public.fn_ca_require_second_factor();
    v_enabled := (p_payload ->> 'enabled')::boolean;
    v_max := (p_payload ->> 'max_bonus')::numeric;
    v_digits := regexp_replace(COALESCE(p_payload ->> 'phone', ''), '[^0-9]', '', 'g');
    v_phone := CASE WHEN length(v_digits) = 10 THEN '+1' || v_digits
                    WHEN length(v_digits) = 11 AND left(v_digits, 1) = '1' THEN '+' || v_digits
                    WHEN btrim(p_payload ->> 'phone') LIKE '+%' AND length(v_digits) BETWEEN 8 AND 15 THEN '+' || v_digits END;
    IF v_enabled IS NULL THEN
      RAISE EXCEPTION 'Turn The Bonus On Or Off' USING ERRCODE = '22023';
    END IF;
    IF v_phone IS NULL AND (v_enabled OR v_digits <> '') THEN
      RAISE EXCEPTION 'Enter Your Mobile Number With Its Area Code' USING ERRCODE = '22023';
    END IF;
    IF v_max IS NOT NULL AND (v_max < 1 OR v_max > v_ceiling OR v_max <> round(v_max, 2)) THEN
      RAISE EXCEPTION 'Set The Most Bonus From 1 To %', trim_scale(v_ceiling) USING ERRCODE = '22023';
    END IF;
    SELECT * INTO h FROM smarter_private.promo_deposit_hosts k
     WHERE k.campaign_id = c.id AND k.club_id = p_club_id AND k.scope = v_scope AND k.host_id = v_host FOR UPDATE;
    v_old := CASE WHEN FOUND THEN to_jsonb(h) END;
    INSERT INTO smarter_private.promo_deposit_hosts AS k (campaign_id, club_id, scope, host_id, enabled, phone, max_bonus, updated_by)
    VALUES (c.id, p_club_id, v_scope, v_host, v_enabled, v_phone, v_max, v_actor)
    ON CONFLICT (campaign_id, club_id, scope, host_id) DO UPDATE
      SET enabled = EXCLUDED.enabled, phone = COALESCE(EXCLUDED.phone, k.phone), max_bonus = EXCLUDED.max_bonus,
          updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp()
    RETURNING * INTO h;
    INSERT INTO smarter_private.promo_campaign_log(campaign_id, changed_by, action, before, after)
    VALUES (c.id, v_actor, 'deposit_host', v_old, to_jsonb(h));
    IF v_scope = 'club' THEN v_club_on := h.enabled; END IF;
  ELSE
    SELECT * INTO h FROM smarter_private.promo_deposit_hosts k
     WHERE k.campaign_id = c.id AND k.club_id = p_club_id AND k.scope = v_scope AND k.host_id = v_host;
  END IF;

  RETURN jsonb_build_object('allowed', true, 'scope', v_scope, 'title', c.title, 'match_percent', c.match_percent,
    'ceiling', v_ceiling, 'enabled', COALESCE(h.enabled, false), 'phone', h.phone,
    'max_bonus', LEAST(h.max_bonus, v_ceiling), 'club_on', v_club_on);
END
$fn$;

REVOKE ALL ON FUNCTION smarter_private.promo_deposit_host(uuid, numeric, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_campaign_verdict(smarter_private.promo_campaigns, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_campaigns_for(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_club_promo_deposit_host(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_promo_deposit_host(uuid, jsonb) TO authenticated;

-- EVERY HOST IS TOLD ONCE. The bonus is now off in every club until its owner
-- turns it on, so each owner, co-owner and agent of a club that can run it gets
-- one notice saying where the switch is. The notice never decides the install.
DO $tell$
BEGIN
  INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
  SELECT DISTINCT ON (m.user_id) m.user_id, 'bonus', 'Turn On The ' || trim_scale(c.match_percent)::text || '% ' || c.title,
         'Your Players Do Not See The ' || trim_scale(c.match_percent)::text || '% ' || c.title
           || ' Until You Turn It On And Link Your Mobile Number. Open Promotions To Switch It On.',
         jsonb_build_object('source', 'promo_deposit_host', 'campaign_id', c.id, 'club_id', m.club_id),
         '/hub/club-arena/clubs/' || m.club_id::text || '/promotions'
    FROM smarter_private.promo_campaigns c
    JOIN public.union_clubs uc ON uc.union_id = c.union_id
    JOIN public.club_members m ON m.club_id = uc.club_id AND m.role IN ('owner', 'co_owner', 'agent', 'super_agent', 'sub_agent')
     AND COALESCE(m.is_active, true) AND COALESCE(m.status, 'active') IN ('active', 'approved')
   WHERE c.kind = 'deposit_match' AND c.status = 'live'
   ORDER BY m.user_id, m.role NOT IN ('owner', 'co_owner'), m.club_id;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
  RAISE WARNING 'promo deposit host notices failed: %', SQLERRM;
END
$tell$;

DO $postcheck$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.promo_campaign_verdict(smarter_private.promo_campaigns,uuid,uuid)'::regprocedure)) IS DISTINCT FROM '9d27c4e86a188837d3bde72af562b64e' THEN
    RAISE EXCEPTION 'post-image mismatch: promo_campaign_verdict';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.promo_campaigns_for(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '66df8014959d1d79a40428e54b594797' THEN
    RAISE EXCEPTION 'post-image mismatch: promo_campaigns_for';
  END IF;
END
$postcheck$;

-- @probe-for: smarter_private.promo_deposit_host
DO $probe$
BEGIN
  IF (smarter_private.promo_deposit_host(gen_random_uuid(), 250, gen_random_uuid(), gen_random_uuid(), 'player') ->> 'on')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'A Club With No Switch Reads As On';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.promo_campaign_verdict
-- Read for a real member where the database has one: with no switch on, a
-- player is shown nothing.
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
  IF v ->> 'state' IS DISTINCT FROM 'hidden' AND v ->> 'state' IS DISTINCT FROM 'claimed' THEN
    RAISE EXCEPTION 'A Player Is Shown A Bonus No Host Turned On: %', v ->> 'state';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.promo_campaigns_for
DO $probe$
BEGIN
  IF jsonb_typeof(smarter_private.promo_campaigns_for(gen_random_uuid(), gen_random_uuid())) <> 'array' THEN
    RAISE EXCEPTION 'The Campaign List Is Not A List';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_promo_deposit_host
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_club_promo_deposit_host(gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
