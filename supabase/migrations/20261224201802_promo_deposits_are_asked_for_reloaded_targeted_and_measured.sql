-- 20261224201802_promo_deposits_are_asked_for_reloaded_targeted_and_measured.sql
--
-- DEPOSIT BONUSES A PLAYER CAN ASK FOR, A HOST CAN SEE, AND AN OWNER CAN MEASURE.
--
-- Dan, 2026-12-24: finish, wire, test and harden everything on the Promotions
-- page. The causes this changes:
--
--   1. BUDGET. The verdict answered 'hidden' when the week could not cover one
--      more bonus, so the offer vanished and nobody knew why. It now answers
--      'gone' with the moment the budget starts again, and the owner is told at
--      80% and when a full bonus no longer fits.
--   2. PHONE. A player learned that a verified phone was needed only after
--      depositing. The 'deposit' answer now says so first.
--   3. REQUESTS. Text Now left no trace: a host could not see who had asked. The
--      press is recorded, the host is told once a day per player, and whether
--      the player deposited is read from the real deposit.
--   4. HOSTS. A bonus hidden because its host is off told nobody. When a player
--      who would have been offered it opens the page, that host is reminded: at
--      most every 7 days, 3 times, and never again once they have turned it on.
--   5. ONE NOTICE, AND IT IS TRUE. A claim sent two: promo_campaign_pay wrote its
--      own beside the play-through grant's. The grant's now names the campaign and
--      is the only one. Every promo notice also still stated the rule from before
--      20261224141921 (winnings unlock at 2x the chips received). They now state
--      the one the cash out check runs, last changed by 20261224194452: the fees
--      for all promo chips in the club first, then 2x on the winnings held. One
--      function writes the sentence for every notice.
--   6. ONE SWITCH. The host's switch was keyed to one campaign, so a second
--      deposit offer would have needed a second switch no screen shows. It is
--      now the host's switch for deposit bonuses in that club.
--
-- NEW: a weekly reload bonus on the same code path as the first deposit bonus;
-- an audience of players who have gone quiet; a held-out group; results; recent
-- payouts without names.
--
-- WHAT "QUIET" MEANS: the last day this player was dealt a hand, in any club and
-- in any game (club_member_daily_stats, UTC days), is 7 or 14 days or more before
-- today. Today does not count against them, so a player who comes back keeps the
-- offer that day. A player who has never been dealt a hand is new, not quiet. A
-- visit cannot be the measure: opening this page is one. An offer once shown
-- stays for 7 days, so playing does not take it away.
--
-- WHAT A RELOAD PAYS ON: the first unclaimed deposit of a week, for a player who
-- already made a first deposit. It is a percent of new money: chips taken out in
-- any club since 7 days before the deposit are taken off, so the same chips
-- cannot go out and back in for a bonus. A deposit keeps the week it was made in and can be
-- claimed for 7 days.
--
-- MONEY: nothing new pays. Every claim still goes verdict -> promo_campaign_pay
-- -> fn_promo_disburse, under a weekly budget and the once-only indexes. This
-- file launches no campaign, pays nobody and notifies nobody. There is no
-- schedule: every notice comes from the press, page view or payment it is about.
--
-- LOCKS: only the promo engine's own small tables. No foreign key to, trigger on
-- or lock of a table the games use.
--
-- ROLLBACK (a new migration): restore the function bodies from 20261222191837,
-- 20261223045702, 20261222012853 and 20261222192437; the added columns and
-- tables may stay.
-- @replaces-md5: smarter_private.promo_campaign_verdict(smarter_private.promo_campaigns,uuid,uuid)=9d27c4e86a188837d3bde72af562b64e
-- @replaces-md5: smarter_private.promo_campaigns_for(uuid,uuid)=66df8014959d1d79a40428e54b594797
-- @replaces-md5: smarter_private.promo_campaign_pay(uuid)=aca6f6c1eb5a559f85fcea34d7639bec
-- @replaces-md5: smarter_private.promo_deposit_host(uuid,numeric,uuid,uuid,text)=a27e5f55c4459624986d4e72eeefcc9e
-- @replaces-md5: public.fn_club_promo_claim(uuid,uuid,text)=28c2ff242ddc46b91f4b590e184eade3
-- @replaces-md5: public.fn_club_promo_deposit_host(uuid,jsonb)=cde1807ba9b8bca8c20dc6071342c9d0
-- @replaces-md5: public.fn_club_promo_engine(uuid,text,jsonb)=c1b0ce84bf2a213c25051d6afc1d2c80
-- @replaces-md5: public.fn_club_promo_offer_tap(uuid,text)=2718d90797a0c12525ac9554fb00057b
-- @replaces-md5: public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)=469ad586bd40056360da73a6d1acb278
-- @replaces-md5: public.fn_ca_promo_notice_profit_unlocked(uuid,timestamptz)=4136696d8b34e0535866a65e402b4e41
-- @replaces-md5: public.fn_ca_promo_plinko_notice(uuid,text)=90cc45e3ff9fd501c8f30634a223fd33
-- @live-proof: to_regprocedure('public.fn_club_promo_deposit_request(uuid,uuid)') IS NOT NULL AND to_regprocedure('public.fn_club_promo_deposit_requests(uuid,uuid)') IS NOT NULL AND to_regprocedure('public.fn_club_promo_results(uuid)') IS NOT NULL AND to_regprocedure('public.fn_club_promo_recent_payouts(uuid)') IS NOT NULL AND position('promo_campaign_rules(' IN pg_get_functiondef('smarter_private.promo_campaign_verdict(smarter_private.promo_campaigns,uuid,uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('anon','public.fn_club_promo_deposit_request(uuid,uuid)','execute') AND NOT has_function_privilege('authenticated','smarter_private.promo_campaign_rules(smarter_private.promo_campaigns,uuid,uuid)','execute')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE smarter_private.promo_campaigns
  ADD COLUMN audience text NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'quiet_7', 'quiet_14')),
  ADD COLUMN holdout_percent smallint NOT NULL DEFAULT 0 CHECK (holdout_percent BETWEEN 0 AND 50),
  DROP CONSTRAINT promo_campaigns_kind_check,
  ADD CONSTRAINT promo_campaigns_kind_check CHECK (kind IN ('deposit_match', 'deposit_reload', 'chip_drop', 'micro_task', 'spotlight')) NOT VALID,
  DROP CONSTRAINT promo_campaign_is_complete,
  ADD CONSTRAINT promo_campaign_is_complete CHECK (CASE
    WHEN kind IN ('deposit_match', 'deposit_reload') THEN num_nulls(match_percent, min_deposit, max_bonus, weekly_budget) = 0 AND max_bonus <= weekly_budget
      AND num_nonnulls(reward, task_url, max_claims, ends_at, from_minute) = 0 AND weekdays = '{}'
      AND cadence = CASE kind WHEN 'deposit_match' THEN 'once' ELSE 'weekly' END
    WHEN kind = 'chip_drop' THEN num_nulls(reward, weekly_budget) = 0 AND reward <= weekly_budget
      AND num_nonnulls(match_percent, max_bonus, min_deposit, task_url) = 0
    WHEN kind = 'micro_task' THEN num_nulls(reward, weekly_budget, task_url, task_steps) = 0 AND reward <= weekly_budget
      AND num_nonnulls(match_percent, max_bonus, min_deposit) = 0
    ELSE destination IS NOT NULL AND num_nonnulls(match_percent, max_bonus, min_deposit, reward, weekly_budget, max_claims, task_url) = 0 END) NOT VALID;
ALTER TABLE smarter_private.promo_campaigns VALIDATE CONSTRAINT promo_campaigns_kind_check;
ALTER TABLE smarter_private.promo_campaigns VALIDATE CONSTRAINT promo_campaign_is_complete;

-- One switch per host per club, whichever deposit bonuses the club is running.
ALTER TABLE smarter_private.promo_deposit_hosts
  DROP CONSTRAINT promo_deposit_hosts_pkey,
  ADD CONSTRAINT promo_deposit_hosts_pkey PRIMARY KEY (club_id, scope, host_id);

-- Each player a campaign reached, once: shown it, opened it, texted about it.
-- A held-out player is written the day they would have been shown it, so both
-- groups are counted from the same moment. offered_at moves at most weekly.
CREATE TABLE smarter_private.promo_campaign_reach (
  campaign_id uuid NOT NULL REFERENCES smarter_private.promo_campaigns(id),
  user_id uuid NOT NULL,
  club_id uuid NOT NULL,
  held_out boolean NOT NULL,
  first_at timestamptz NOT NULL DEFAULT now(),
  offered_at timestamptz NOT NULL DEFAULT now(),
  opened_at timestamptz,
  started_at timestamptz,
  PRIMARY KEY (campaign_id, user_id),
  CONSTRAINT promo_held_out_never_acts CHECK (NOT held_out OR num_nonnulls(opened_at, started_at) = 0)
);

CREATE TABLE smarter_private.promo_deposit_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES smarter_private.promo_campaigns(id),
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  period text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('club', 'agent')),
  host_id uuid NOT NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  last_asked_at timestamptz NOT NULL DEFAULT now(),
  times integer NOT NULL DEFAULT 1 CHECK (times BETWEEN 1 AND 1000),
  notified_at timestamptz,
  dismissed_at timestamptz,
  dismissed_by uuid,
  CONSTRAINT promo_deposit_request_once UNIQUE (campaign_id, club_id, user_id, period, scope, host_id)
);
CREATE INDEX promo_deposit_requests_host ON smarter_private.promo_deposit_requests (club_id, scope, host_id, last_asked_at DESC);

-- Players who opened the page and would have been offered a deposit bonus, but
-- for a switch that is off; and the reminders that host has had about it.
CREATE TABLE smarter_private.promo_host_misses (
  club_id uuid NOT NULL,
  scope text NOT NULL CHECK (scope IN ('club', 'agent')),
  host_id uuid NOT NULL,
  user_id uuid NOT NULL,
  first_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, scope, host_id, user_id)
);
CREATE TABLE smarter_private.promo_host_reminders (
  club_id uuid NOT NULL,
  scope text NOT NULL CHECK (scope IN ('club', 'agent')),
  host_id uuid NOT NULL,
  sent smallint NOT NULL DEFAULT 1 CHECK (sent BETWEEN 1 AND 3),
  last_sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, scope, host_id)
);

-- Each budget level is told once a week.
CREATE TABLE smarter_private.promo_budget_notices (
  campaign_id uuid NOT NULL REFERENCES smarter_private.promo_campaigns(id),
  week date NOT NULL,
  level smallint NOT NULL CHECK (level IN (80, 100)),
  spent numeric NOT NULL,
  told_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, week, level)
);

ALTER TABLE smarter_private.promo_campaign_reach ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.promo_deposit_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.promo_host_misses ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.promo_host_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.promo_budget_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.promo_campaign_reach, smarter_private.promo_deposit_requests, smarter_private.promo_host_misses,
  smarter_private.promo_host_reminders, smarter_private.promo_budget_notices FROM PUBLIC, anon, authenticated, service_role;

-- What fees winnings from promo chips need on top of the chips' own play
-- through: the 2 in fn_ca_promo_shared_fee_state_live (round(held * 2, 2)). It
-- has no settings row; tests/a-deposit-is-asked-for-and-measured.law.test.ts
-- fails if the two ever differ.
CREATE FUNCTION smarter_private.promo_winnings_play_through()
RETURNS numeric LANGUAGE sql IMMUTABLE
SET search_path TO 'pg_catalog'
AS $fn$ SELECT 2::numeric $fn$;

-- The budget week is Monday to Monday in Chicago, as promo_campaign_left counts it.
CREATE FUNCTION smarter_private.promo_week_spent(p_campaign uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT COALESCE(sum(p.amount), 0) FROM smarter_private.promo_campaign_claims p
   WHERE p.campaign_id = p_campaign AND p.state = 'paid' AND p.paid_at >= date_trunc('week', now(), 'America/Chicago');
$fn$;
CREATE FUNCTION smarter_private.promo_budget_resets_at()
RETURNS timestamptz LANGUAGE sql STABLE
SET search_path TO 'pg_catalog'
AS $fn$ SELECT (date_trunc('week', now() AT TIME ZONE 'America/Chicago') + interval '7 days') AT TIME ZONE 'America/Chicago' $fn$;

-- Why a campaign cannot pay p_need. A used-up week comes back by itself, so it
-- carries the time; an empty promo fund does not, so it carries none.
CREATE FUNCTION smarter_private.promo_campaign_gone(c smarter_private.promo_campaigns, p_need numeric, p_amount numeric)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT CASE WHEN c.weekly_budget - smarter_private.promo_week_spent(c.id) < p_need
    THEN jsonb_build_object('state', 'gone', 'reason', 'budget', 'amount', p_amount, 'resets_at', smarter_private.promo_budget_resets_at())
    ELSE jsonb_build_object('state', 'gone', 'reason', 'fund', 'amount', p_amount) END;
$fn$;

-- Every deposit this player kept, in any club. A deposit is a send of cashable
-- chips by an agent or the club bank; one taken back in full never happened.
CREATE FUNCTION smarter_private.promo_deposits(p_user uuid)
RETURNS TABLE (id uuid, club_id uuid, amount numeric, returned numeric, created_at timestamptz, transaction_type text, reversible_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT t.id, t.club_id, t.amount, COALESCE((t.metadata ->> 'claimed_back')::numeric, 0), t.created_at, t.transaction_type::text, t.reversible_until
    FROM public.chip_transactions t
   WHERE t.to_user_id = p_user AND t.transaction_type IN ('agent_wallet_send', 'club_bank_send')
     AND COALESCE(t.metadata ->> 'destination', 'player_wallet') = 'player_wallet'
     AND t.from_user_id IS DISTINCT FROM p_user
     AND t.is_reversed IS NOT TRUE AND t.clawed_back IS NOT TRUE
     AND COALESCE((t.metadata ->> 'claimed_back')::numeric, 0) < t.amount;
$fn$;

-- Chips this player handed back or cashed out in any club since p_since, net of
-- a cash out request that was returned. One pass over the player's own rows in
-- the clubs they have been in, through the ledger's club and player indexes.
CREATE FUNCTION smarter_private.promo_cashed_out(p_user uuid, p_since timestamptz)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT COALESCE(sum(GREATEST(n.net, 0)), 0) FROM (
    SELECT sum(CASE WHEN l.from_type = 'player_wallet' THEN l.amount ELSE -l.amount END) AS net
      FROM public.chip_ledger l
     WHERE l.club_id = ANY (ARRAY(SELECT m.club_id FROM public.club_members m WHERE m.user_id = p_user
                                  UNION SELECT d.club_id FROM smarter_private.promo_deposits(p_user) d))
       AND l.created_at > p_since AND COALESCE(l.status, 'posted') = 'posted'
       AND ((l.from_entity_id = p_user AND l.from_type = 'player_wallet'
             AND (l.to_type IN ('agent_wallet', 'club_treasury') OR (l.to_type = 'escrow' AND l.category = 'escrow_hold')))
         OR (l.to_entity_id = p_user AND l.to_type = 'player_wallet' AND l.from_type = 'escrow' AND l.category = 'escrow_release'))
     GROUP BY l.club_id) n;
$fn$;

-- Is this campaign for this player at p_as_of? See WHAT "QUIET" MEANS above.
CREATE FUNCTION smarter_private.promo_in_audience(c smarter_private.promo_campaigns, p_user uuid, p_as_of timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT c.audience = 'all'
    OR EXISTS (SELECT 1 FROM smarter_private.promo_campaign_reach r
                WHERE r.campaign_id = c.id AND r.user_id = p_user
                  AND r.offered_at <= p_as_of AND r.offered_at > p_as_of - interval '7 days')
    OR COALESCE((SELECT max(s.stat_date) FROM public.club_member_daily_stats s
                  WHERE s.user_id = p_user AND s.stat_date < (p_as_of AT TIME ZONE 'UTC')::date)
                <= (p_as_of AT TIME ZONE 'UTC')::date - CASE c.audience WHEN 'quiet_14' THEN 14 ELSE 7 END, false);
$fn$;

-- Who hosts this player's deposits in this club, and whether that is on.
--   on       the bonus shows: the club's switch is on, and the agent's for a downline player
--   mine     the caller's own switch is on (an owner's is the club's)
--   cap      the most one player can get: the offer's, the club's and the agent's, whichever is least
--   scope, host_id          who the player texts
--   off_scope, off_host_id  whose switch is stopping it: the club's comes first
-- p_campaign is kept for callers that name it; the switch is the host's own.
CREATE OR REPLACE FUNCTION smarter_private.promo_deposit_host(p_campaign uuid, p_max numeric, p_user uuid, p_club uuid, p_role text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_club smarter_private.promo_deposit_hosts%ROWTYPE;
  v_agent smarter_private.promo_deposit_hosts%ROWTYPE;
  v_agent_id uuid;
  v_out jsonb;
BEGIN
  SELECT * INTO v_club FROM smarter_private.promo_deposit_hosts h
   WHERE h.club_id = p_club AND h.scope = 'club' AND h.host_id = p_club;
  v_out := jsonb_build_object('on', COALESCE(v_club.enabled, false), 'mine', false,
    'phone', v_club.phone, 'cap', LEAST(p_max, COALESCE(v_club.max_bonus, p_max)), 'scope', 'club', 'host_id', p_club);
  IF NOT COALESCE(v_club.enabled, false) THEN
    v_out := v_out || jsonb_build_object('off_scope', 'club', 'off_host_id', p_club);
  END IF;
  IF p_role IN ('owner', 'co_owner') THEN
    RETURN v_out || jsonb_build_object('mine', COALESCE(v_club.enabled, false));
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
  IF v_agent_id IS NULL THEN RETURN v_out; END IF;
  SELECT * INTO v_agent FROM smarter_private.promo_deposit_hosts h
   WHERE h.club_id = p_club AND h.scope = 'agent' AND h.host_id = v_agent_id;
  RETURN jsonb_build_object('on', COALESCE(v_club.enabled, false) AND COALESCE(v_agent.enabled, false),
    'mine', COALESCE(v_agent.enabled, false), 'phone', v_agent.phone,
    'cap', LEAST(p_max, COALESCE(v_club.max_bonus, p_max), COALESCE(v_agent.max_bonus, p_max)),
    'scope', 'agent', 'host_id', v_agent_id)
    || CASE WHEN NOT COALESCE(v_club.enabled, false) THEN jsonb_build_object('off_scope', 'club', 'off_host_id', p_club)
            WHEN NOT COALESCE(v_agent.enabled, false) THEN jsonb_build_object('off_scope', 'agent', 'off_host_id', v_agent_id)
            ELSE '{}'::jsonb END;
END
$fn$;

-- THE RULES of every offer. Only promo_campaign_verdict may call this: it is the
-- answer before a host's switch or the held-out group is taken into account.
CREATE FUNCTION smarter_private.promo_campaign_rules(c smarter_private.promo_campaigns, p_user uuid, p_club uuid)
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
  IF NOT v_deposit AND EXISTS (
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

-- ONE VERDICT. The card a player sees and the payment their claim makes both
-- come from here, so the page can never promise what the claim refuses. A
-- hidden answer may say why; that part never leaves the server.
CREATE OR REPLACE FUNCTION smarter_private.promo_campaign_verdict(c smarter_private.promo_campaigns, p_user uuid, p_club uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v jsonb := smarter_private.promo_campaign_rules(c, p_user, p_club);
  v_host jsonb;
BEGIN
  -- What a player already claimed stays theirs, and staff always see their own card.
  IF v ->> 'state' IN ('hidden', 'claimed', 'pending')
     OR COALESCE(v ->> 'reason', '') IN ('setup', 'club_off', 'host_on')
     OR EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = p_club AND m.user_id = p_user AND m.role IN ('owner', 'co_owner')) THEN
    RETURN v;
  END IF;
  -- THE HOST TURNS IT ON (Dan, 2026-12-22). A deposit is a text to the club owner
  -- or to the player's own agent, so the bonus is hidden in a club until its
  -- owner turns it on and links a number, and hidden from an agent's players
  -- until that agent does.
  IF c.kind IN ('deposit_match', 'deposit_reload') THEN
    v_host := smarter_private.promo_deposit_host(c.id, c.max_bonus, p_user, p_club, 'player');
    IF NOT (v_host ->> 'on')::boolean THEN
      RETURN jsonb_build_object('state', 'hidden', 'reason', 'host_off', 'would_be', v ->> 'state');
    END IF;
  END IF;
  -- THE HELD-OUT GROUP: the same players every time, and never one who has
  -- already been shown it.
  IF c.holdout_percent > 0
     AND ('x' || left(md5(c.id::text || ':' || p_user::text), 8))::bit(32)::bigint % 100 < c.holdout_percent
     AND NOT EXISTS (SELECT 1 FROM smarter_private.promo_campaign_reach r
                      WHERE r.campaign_id = c.id AND r.user_id = p_user AND NOT r.held_out) THEN
    RETURN jsonb_build_object('state', 'hidden', 'reason', 'holdout', 'would_be', v ->> 'state');
  END IF;
  RETURN v;
END
$fn$;

-- The owners a campaign's budget matters to: whoever runs it, and for a deposit
-- bonus the owner of every club that has it switched on.
CREATE FUNCTION smarter_private.promo_club_owners(p_club uuid)
RETURNS TABLE (user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT b.owner_id FROM public.clubs b WHERE b.id = p_club AND b.owner_id IS NOT NULL
  UNION
  SELECT m.user_id FROM public.club_members m WHERE m.club_id = p_club AND m.role IN ('owner', 'co_owner')
     AND COALESCE(m.is_active, true) AND COALESCE(m.status, 'active') IN ('active', 'approved');
$fn$;

-- Tells them, once a week per level. "Used up" is when a full bonus no longer
-- fits, because that is when players see the offer as gone.
CREATE FUNCTION smarter_private.promo_budget_tell(c smarter_private.promo_campaigns, p_club uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_spent numeric := smarter_private.promo_week_spent(c.id);
  v_level smallint := CASE WHEN c.weekly_budget - v_spent < COALESCE(c.reward, c.max_bonus) THEN 100
                           WHEN v_spent >= c.weekly_budget * 0.8 THEN 80 END;
BEGIN
  IF v_level IS NULL THEN RETURN; END IF;
  INSERT INTO smarter_private.promo_budget_notices (campaign_id, week, level, spent)
  VALUES (c.id, date_trunc('week', now() AT TIME ZONE 'America/Chicago')::date, v_level, v_spent)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
  SELECT DISTINCT ON (o.user_id) o.user_id, 'bonus',
         c.title || CASE v_level WHEN 100 THEN ' Is Used Up For This Week' ELSE ' Has Used 80% Of Its Budget' END,
         trim_scale(v_spent)::text || ' Of ' || trim_scale(c.weekly_budget)::text || ' Promo Chips Were Paid This Week. '
           || CASE v_level WHEN 100 THEN 'Players Can Get It Again On Monday.' ELSE 'The Budget Starts Again On Monday.' END,
         jsonb_build_object('source', 'promo_budget', 'campaign_id', c.id, 'club_id', o.club_id, 'level', v_level),
         '/hub/club-arena/clubs/' || o.club_id::text || '/promotions'
    FROM (SELECT u.owner_id AS user_id, p_club AS club_id FROM public.unions u WHERE u.id = c.union_id
          UNION ALL
          SELECT w.user_id, c.club_id FROM smarter_private.promo_club_owners(c.club_id) w
          UNION ALL
          SELECT w.user_id, h.club_id FROM smarter_private.promo_deposit_hosts h
            JOIN public.union_clubs uc ON uc.club_id = h.club_id AND uc.union_id = c.union_id
            CROSS JOIN LATERAL smarter_private.promo_club_owners(h.club_id) w
           WHERE c.kind IN ('deposit_match', 'deposit_reload') AND h.scope = 'club' AND h.enabled) o
   WHERE o.user_id IS NOT NULL
   ORDER BY o.user_id, o.club_id <> p_club, o.club_id;
END
$fn$;

-- THE FEE RULE IN WORDS, for every promo notice. The rule is the one the cash
-- out check runs (fn_ca_promo_shared_fee_state_live): one bill for all of a
-- player's promo chips in the club, each lot adding its own fees to it, and then
-- 2x in fees on the winnings still held. It reads no fee history, so a payment
-- that writes a notice never waits for one.
--   received  p_fees is what this lot adds to the bill
--   half, near  p_fees is what is left of the bill for the chips
--   unlocked  the chips' part is paid; held winnings still owe theirs
CREATE FUNCTION smarter_private.promo_rule_words(p_milestone text, p_club uuid, p_user uuid, p_grants uuid[], p_from text, p_chips numeric, p_fees numeric)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_x numeric := smarter_private.promo_winnings_play_through();
  v_held numeric;
  v_others boolean;
BEGIN
  IF p_milestone = 'received' THEN
    -- Another lot still open, or paid off with its winnings still held, is on the same bill.
    SELECT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
      WHERE g.club_id = p_club AND g.user_id = p_user AND NOT g.id = ANY (p_grants)
        AND (g.closed_at IS NULL OR EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
               WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)))) INTO v_others;
    RETURN 'You Got ' || trim_scale(p_chips)::text || ' Free Chips' || COALESCE(' From ' || p_from, '') || '. Pay ' || trim_scale(p_fees)::text || ' In Fees'
      || CASE WHEN v_others THEN ', On Top Of What You Still Owe On Your Other Promo Chips,' ELSE '' END
      || ' To Cash Them Out, Then ' || trim_scale(v_x)::text || 'x In Fees On What You Win With Them.';
  END IF;
  -- The winnings the check holds: every locked lot in this club, wherever the chips are now.
  SELECT COALESCE(sum(c.amount), 0) INTO v_held FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club AND c.user_id = p_user AND c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);
  IF p_milestone = 'unlocked' THEN
    RETURN trim_scale(p_chips)::text || ' Free Chips' || COALESCE(' From ' || p_from, '') || ' Are Now Unlocked.'
      || CASE WHEN v_held > 0 THEN ' The ' || trim_scale(v_held)::text || ' You Won With Your Promo Chips Unlocks After ' || trim_scale(v_x)::text
           || 'x That In Fees, ' || trim_scale(round(v_held * v_x, 2))::text || ' In All. If You Never Made A Deposit, Cash Outs Open Then Too.' ELSE '' END;
  END IF;
  RETURN 'Pay ' || trim_scale(p_fees)::text || ' More In Fees To Cash Out Your Free Chips'
    || CASE WHEN v_held > 0 THEN ', Then ' || trim_scale(round(v_held * v_x, 2))::text || ' To Cash Out The ' || trim_scale(v_held)::text || ' You Won With Them' ELSE '' END || '.';
END
$fn$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_notice(p_grant uuid, p_milestone text, p_principal numeric, p_progress numeric, p_target numeric)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE g public.ca_promo_play_through_grants%ROWTYPE;n uuid:=gen_random_uuid();title text;body text;v_from text:=NULLIF(current_setting('app.promo_campaign_title',true),'');
BEGIN
 -- PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222
 SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id=p_grant;
 -- Orphan grant history and AI Horse accounts preserve the accounting milestone
 -- without writing unread rows into public.notifications.
 IF NOT EXISTS(
   SELECT 1 FROM public.profiles p
    WHERE p.id=g.user_id
      AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false)=false
 ) THEN n:=NULL; END IF;
 IF p_milestone='received' THEN
  title:='Promo Chips Received';
  -- A promo engine claim names its campaign here, so the player gets one notice
  -- for it: promo_campaign_pay sets the title for its own transfer and reads
  -- app.promo_campaign_told back to know that this one was sent.
  body:=smarter_private.promo_rule_words('received',g.club_id,g.user_id,ARRAY[g.id],v_from,p_principal,p_target);
 ELSIF p_milestone='unlocked' THEN
  IF g.closed_at IS NULL OR g.close_reason<>'met' THEN RAISE EXCEPTION 'promo_unlock_notice_requires_completed_grant'; END IF;
  title:='Your Free Chips Are Unlocked';
  body:=smarter_private.promo_rule_words('unlocked',g.club_id,g.user_id,ARRAY[g.id],NULL,p_principal,NULL);
 ELSE
  IF p_milestone NOT IN('half','near') OR g.closed_at IS NOT NULL THEN RETURN false; END IF;
  -- Optional progress snapshots never wait across original money owners.
  -- A busy snapshot is observed by a later actual fee, without a repair task.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-progress-notice:'||p_grant::text,0)) THEN RETURN false; END IF;
  -- A jump to ninety gets one useful push, and a later refund cannot create
  -- an out-of-order fifty-percent message after the near-completion receipt.
  IF p_milestone='half' AND EXISTS(SELECT 1 FROM public.ca_promo_notice_milestones WHERE grant_id=p_grant AND milestone='near') THEN RETURN false; END IF;
  title:=CASE p_milestone WHEN 'near' THEN 'Your Free Chips Are Almost Unlocked' ELSE 'Halfway To Unlocking Your Free Chips' END;
  -- p_target less p_progress is what the whole bill still lacks, whichever lot this is.
  body:=smarter_private.promo_rule_words(p_milestone,g.club_id,g.user_id,ARRAY[g.id],NULL,p_principal,GREATEST(p_target-p_progress,0));
 END IF;
 INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,notification_id,principal_amount,fee_progress,fee_target)
 VALUES(g.id,p_milestone,n,p_principal,p_progress,p_target) ON CONFLICT(grant_id,milestone) DO NOTHING;
 IF NOT FOUND OR n IS NULL THEN RETURN false; END IF;
 INSERT INTO public.notifications(id,user_id,type,title,message,link,action_url,data)
 VALUES(n,g.user_id,'promo_play_through',title,body,'/hub/club-arena/wallet?club='||g.club_id::text,'/hub/club-arena/wallet?club='||g.club_id::text,
  jsonb_build_object('club_id',g.club_id,'grant_id',g.id,'milestone',p_milestone,'principal',p_principal,
   'fee_progress',p_progress,'fee_target',p_target));
 IF p_milestone='received' AND v_from IS NOT NULL THEN PERFORM set_config('app.promo_campaign_told','1',true); END IF;
 RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_notice_profit_unlocked(
  p_grant       uuid,
  p_unlocked_at timestamp with time zone
)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_P2_20261221 / PROMO_PLAIN_WORDS_20261222
  g            public.ca_promo_play_through_grants%ROWTYPE;
  actual_at    timestamptz;
  n            uuid := gen_random_uuid();
  profit       numeric;
  holder_clubs jsonb;
  notice_club  uuid;
  target       numeric;
BEGIN
  IF p_grant IS NULL OR p_unlocked_at IS NULL OR NOT isfinite(p_unlocked_at) THEN
    RAISE EXCEPTION 'original_profit_earned_transition_required' USING ERRCODE = '22023';
  END IF;
  EXECUTE 'SELECT unlocked_at FROM public.ca_promo_profit_gates WHERE grant_id=$1'
    INTO actual_at USING p_grant;
  IF actual_at IS DISTINCT FROM p_unlocked_at THEN
    RAISE EXCEPTION 'original_profit_earned_transition_required' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id = p_grant;
  EXECUTE 'SELECT COALESCE(sum(amount),0),COALESCE(jsonb_agg(DISTINCT club_id),''[]''::jsonb),
 COALESCE(min(club_id::text) FILTER(WHERE kind IN(''player_wallet'',''agent_wallet'')),min(club_id::text))::uuid
 FROM public.ca_promo_profit_custody WHERE grant_id=$1 AND user_id=$2 AND amount>0'
    INTO profit, holder_clubs, notice_club USING p_grant, g.user_id;
  notice_club := COALESCE(notice_club, g.club_id);
  target := g.amount * 2;
  -- Skip inserting unread notifications for AI Horse accounts while still
  -- recording the authoritative profit_unlocked milestone row.
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = g.user_id
       AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = false
  ) THEN
    n := NULL;
  END IF;
  -- This is not released original principal and never enters its digest total.
  INSERT INTO public.ca_promo_notice_milestones (
    grant_id, milestone, notification_id, principal_amount, fee_progress, fee_target
  ) VALUES (
    g.id, 'profit_unlocked', n, 0, target, target
  ) ON CONFLICT (grant_id, milestone) DO NOTHING;
  IF NOT FOUND OR n IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
  VALUES (
    n, g.user_id, 'promo_play_through', 'Your Promo Winnings Are Unlocked',
    -- What was paid is one bill for every promo lot, so no single lot's number is it.
    CASE WHEN profit > 0 THEN 'You Paid The Fees, So The ' || trim_scale(profit)::text || ' You Won With Your Promo Chips Is Unlocked.'
         ELSE 'You Paid The Fees On Your Promo Chips, So What You Win With Them Is Yours To Cash Out.' END || ' Chips Held For Review Stay Locked.',
    '/hub/club-arena/wallet?club=' || notice_club::text,
    '/hub/club-arena/wallet?club=' || notice_club::text,
    jsonb_build_object(
      'club_id', notice_club,
      'source_club_id', g.club_id,
      'holder_club_ids', holder_clubs,
      'grant_id', g.id,
      'milestone', 'profit_unlocked',
      'profit_amount', profit,
      'fee_target', target,
      'earned_at', p_unlocked_at
    )
  );
  RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_plinko_notice(p_award uuid,p_milestone text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s public.wheel_plinko_sessions%ROWTYPE;amount numeric;fees numeric;title text;body text;link text;
BEGIN
 IF p_award IS NULL OR p_milestone IS NULL OR p_milestone NOT IN('received','unlocked') THEN
  RAISE EXCEPTION 'plinko_notice_needs_a_game_and_a_milestone' USING ERRCODE='22023'; END IF;
 SELECT * INTO s FROM public.wheel_plinko_sessions WHERE award_id=p_award;
 -- The end of the game is the only moment that speaks for all of its balls.
 IF NOT FOUND OR NOT s.complete THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=s.user_id
   AND COALESCE((to_jsonb(p)->>'is_horse')::boolean,false)=false) THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.notifications n WHERE n.user_id=s.user_id AND n.type='promo_play_through'
   AND n.data->>'plinko_award_id'=p_award::text AND n.data->>'milestone'=p_milestone) THEN RETURN false; END IF;
 IF p_milestone='received' THEN
  SELECT COALESCE(sum(g.amount),0),COALESCE(sum(g.fee_target),0) INTO amount,fees FROM public.fn_ca_promo_plinko_grants(p_award) g;
 ELSE
  IF EXISTS(SELECT 1 FROM public.fn_ca_promo_plinko_grants(p_award) g WHERE g.closed_at IS NULL) THEN RETURN false; END IF;
  SELECT COALESCE(sum(m.principal_amount),0),COALESCE(sum(m.fee_target),0) INTO amount,fees
   FROM public.fn_ca_promo_plinko_grants(p_award) g
   JOIN public.ca_promo_notice_milestones m ON m.grant_id=g.id AND m.milestone='unlocked' AND m.notification_id IS NULL;
 END IF;
 IF amount<=0 THEN RETURN false; END IF;
 IF p_milestone='received' THEN
  title:='Promo Chips Received';
  body:=smarter_private.promo_rule_words('received',s.club_id,s.user_id,ARRAY(SELECT g.id FROM public.fn_ca_promo_plinko_grants(p_award) g),'Plinko',amount,fees);
 ELSE
  title:='Your Free Chips Are Unlocked';
  body:=smarter_private.promo_rule_words('unlocked',s.club_id,s.user_id,NULL,'Plinko',amount,NULL);
 END IF;
 link:='/hub/club-arena/wallet?club='||s.club_id::text;
 INSERT INTO public.notifications(user_id,type,title,message,link,action_url,data)
 VALUES(s.user_id,'promo_play_through',title,body,link,link,
  jsonb_build_object('club_id',s.club_id,'plinko_award_id',p_award,'milestone',p_milestone,'principal',amount,
   'fee_progress',CASE WHEN p_milestone='unlocked' THEN fees ELSE 0 END,'fee_target',fees));
 RETURN true;
END $function$;

-- The only place a campaign moves chips. The claim id is the retry key, and the
-- caller holds the campaign row, so budgets and limits are read one at a time.
CREATE OR REPLACE FUNCTION smarter_private.promo_campaign_pay(p_claim_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  k smarter_private.promo_campaign_claims%ROWTYPE;
  c smarter_private.promo_campaigns%ROWTYPE;
  v_pay jsonb;
  v_told boolean;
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
  PERFORM set_config('app.promo_campaign_title', c.title, true);
  PERFORM set_config('app.promo_campaign_told', '', true);
  v_pay := public.fn_promo_disburse(CASE WHEN c.union_id IS NOT NULL THEN 'union' ELSE 'club' END,
    COALESCE(c.union_id, c.club_id), 'player', k.user_id, k.amount, 'Promotion: ' || c.title, k.club_id, k.id);
  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  v_told := COALESCE(current_setting('app.promo_campaign_told', true), '') <> '';
  PERFORM set_config('app.promo_campaign_title', '', true);
  PERFORM set_config('app.promo_campaign_told', '', true);
  IF NOT COALESCE((v_pay ->> 'success')::boolean, false) OR COALESCE((v_pay ->> 'replayed')::boolean, true)
     OR (v_pay ->> 'amount')::numeric IS DISTINCT FROM k.amount THEN
    RAISE EXCEPTION 'Promo Credit Unavailable' USING DETAIL = COALESCE(v_pay ->> 'error', 'unconfirmed');
  END IF;
  UPDATE smarter_private.promo_campaign_claims p
     SET state = 'paid', paid_at = clock_timestamp(), transaction_id = (v_pay ->> 'transaction_id')::uuid
   WHERE p.id = k.id;
  -- ONE NOTICE PER CLAIM. The play-through grant this transfer wrote has already
  -- told the player, by name and with the exact fees; this one is only for a
  -- payment that wrote no such notice. Neither decides whether the chips move.
  BEGIN
    IF NOT v_told THEN
      INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
      VALUES (k.user_id, 'bonus', trim_scale(k.amount)::text || ' Promo Chips Added',
        c.title || ': ' || trim_scale(k.amount)::text || ' Promo Chips Are In Your Club Wallet.',
        jsonb_build_object('source', 'promo_campaign', 'campaign_id', c.id, 'club_id', k.club_id, 'amount', k.amount, 'op_id', k.id),
        '/hub/club-arena/clubs/' || k.club_id::text || '/promotions');
    END IF;
    PERFORM smarter_private.promo_budget_tell(c, k.club_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
    RAISE WARNING 'promo notice for claim % failed: %', k.id, SQLERRM;
  END;
END
$fn$;

CREATE OR REPLACE FUNCTION public.fn_club_promo_claim(p_club_id uuid, p_campaign_id uuid, p_proof text DEFAULT NULL)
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
      IF v ->> 'state' = 'hidden' THEN RETURN jsonb_build_object('state', 'hidden'); END IF;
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
        RETURN smarter_private.promo_campaign_gone(c, (v ->> 'amount')::numeric, (v ->> 'amount')::numeric);
    END;
    PERFORM pg_sleep(0.15);
  END LOOP;
END
$fn$;

-- What this player sees in this club: what is open first, then what opens next.
CREATE OR REPLACE FUNCTION smarter_private.promo_campaigns_for(p_user uuid, p_club uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', c.id, 'kind', c.kind, 'title', c.title, 'blurb', c.blurb, 'banner', c.banner, 'icon', c.icon,
      'destination', c.destination, 'cadence', c.cadence, 'match_percent', c.match_percent,
      'max_bonus', COALESCE((v.j ->> 'max_bonus')::numeric, c.max_bonus), 'contact_phone', v.j ->> 'contact_phone',
      'min_deposit', c.min_deposit, 'needs_phone', COALESCE((v.j ->> 'needs_phone')::boolean, false), 'resets_at', v.j -> 'resets_at',
      'reward', c.reward, 'task_url', c.task_url, 'task_steps', c.task_steps,
      'opens_at', w.opens_at, 'closes_at', w.closes_at,
      'play_through', pt.multiplier,
      'winnings_play_through', CASE WHEN pt.multiplier IS NOT NULL THEN smarter_private.promo_winnings_play_through() END,
      'state', v.j ->> 'state', 'reason', v.j ->> 'reason', 'amount', v.j -> 'amount', 'ready_at', v.j -> 'ready_at')
      ORDER BY c.kind <> 'deposit_match', c.kind <> 'deposit_reload', w.opens_at > now(), w.closes_at NULLS LAST, c.created_at, c.id), '[]'::jsonb)
    FROM smarter_private.promo_campaigns c
    CROSS JOIN LATERAL smarter_private.promo_campaign_window(c, now()) w
    CROSS JOIN LATERAL (SELECT smarter_private.promo_campaign_verdict(c, p_user, p_club) AS j) v
    LEFT JOIN public.ca_promo_play_through_settings pt ON pt.id AND pt.enforced_from IS NOT NULL AND pt.enforced_from <= now()
   WHERE c.status = 'live'
     AND (c.club_id = p_club OR c.union_id IN (SELECT uc.union_id FROM public.union_clubs uc WHERE uc.club_id = p_club))
     AND v.j ->> 'state' <> 'hidden';
$fn$;

-- Who may run a club's offers: the Union owner from the Union's promo fund, and
-- the club's owner or co-owner from the club's.
CREATE FUNCTION smarter_private.promo_operator(p_club uuid, p_actor uuid, OUT union_id uuid, OUT club_id uuid)
RETURNS record LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT (SELECT u.id FROM public.union_clubs uc JOIN public.unions u ON u.id = uc.union_id
           WHERE uc.club_id = p_club AND u.owner_id = p_actor LIMIT 1),
         (SELECT b.id FROM public.clubs b WHERE b.id = p_club AND (b.owner_id = p_actor OR EXISTS (
            SELECT 1 FROM public.club_members m WHERE m.club_id = b.id AND m.user_id = p_actor AND m.role IN ('owner', 'co_owner')
               AND COALESCE(m.status, 'active') IN ('active', 'approved') AND COALESCE(m.membership_lifecycle_status::text, 'active') = 'active')));
$fn$;

-- THE ENGINE: one door for the operator. NULL action reads; every change is
-- logged with who made it.
CREATE OR REPLACE FUNCTION public.fn_club_promo_engine(p_club_id uuid, p_action text DEFAULT NULL, p_payload jsonb DEFAULT NULL)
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
  SELECT o.union_id, o.club_id INTO v_union, v_club FROM smarter_private.promo_operator(p_club_id, v_actor) o;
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
      -- Left out means left as it is, so a page from before these existed cannot clear them.
      c.audience := COALESCE(v_item ->> 'audience', c.audience, 'all');
      c.holdout_percent := COALESCE((v_item ->> 'holdout_percent')::smallint, c.holdout_percent, 0);
      -- A deposit offer's start decides which deposits it matches, so it never moves once set.
      IF v_old IS NULL OR c.kind NOT IN ('deposit_match', 'deposit_reload') THEN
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
            audience = c.audience, holdout_percent = c.holdout_percent, starts_at = c.starts_at, ends_at = c.ends_at, updated_at = c.updated_at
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
      -- One reload bonus per fund. This door is the only writer of status, so
      -- launches of one fund take turns here and each sees the one before it.
      IF c.kind = 'deposit_reload' THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('promo-deposit-reload:' || COALESCE(c.union_id, c.club_id)::text, 0));
        IF EXISTS (SELECT 1 FROM smarter_private.promo_campaigns p WHERE p.kind = 'deposit_reload' AND p.id <> c.id
             AND p.status IN ('live', 'paused') AND COALESCE(p.union_id, p.club_id) = COALESCE(c.union_id, c.club_id)) THEN
          RAISE EXCEPTION 'A Reload Bonus Is Already Running' USING ERRCODE = '22023';
        END IF;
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
             'budget', CASE WHEN p.kind <> 'spotlight' THEN jsonb_build_object('spent', s.week, 'left', GREATEST(p.weekly_budget - s.week, 0),
               'used_up', p.weekly_budget - s.week < COALESCE(p.reward, p.max_bonus), 'resets_at', smarter_private.promo_budget_resets_at()) END,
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

-- 'club' for a club's owner or co-owner, 'agent' for an agent in it, else NULL.
CREATE FUNCTION smarter_private.promo_host_scope(p_club uuid, p_actor uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT CASE WHEN b.owner_id = p_actor OR m.role IN ('owner', 'co_owner') THEN 'club'
              WHEN m.role IN ('agent', 'super_agent', 'sub_agent') THEN 'agent' END
    FROM public.clubs b
    LEFT JOIN public.club_members m ON m.club_id = b.id AND m.user_id = p_actor AND COALESCE(m.is_active, true)
     AND COALESCE(m.status, 'active') IN ('active', 'approved')
     AND COALESCE(m.membership_lifecycle_status::text, 'active') = 'active'
   WHERE b.id = p_club;
$fn$;

-- The deposit bonuses live in a club, the first deposit bonus first.
CREATE FUNCTION smarter_private.promo_deposit_campaigns(p_club uuid)
RETURNS SETOF smarter_private.promo_campaigns LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT p.* FROM smarter_private.promo_campaigns p
   WHERE p.kind IN ('deposit_match', 'deposit_reload') AND p.status = 'live'
     AND (p.club_id = p_club OR p.union_id IN (SELECT uc.union_id FROM public.union_clubs uc WHERE uc.club_id = p_club))
   ORDER BY p.kind <> 'deposit_match', p.club_id IS NULL, p.created_at;
$fn$;

-- THE HOST'S SWITCH: a club's owner or co-owner for the club, an agent for
-- their own downline. NULL reads. A switch cannot be on without a number, and
-- nobody can set an award above the offer's own (or, for an agent, the club's).
-- It moves no chips: the claim still pays through promo_campaign_pay.
CREATE OR REPLACE FUNCTION public.fn_club_promo_deposit_host(p_club_id uuid, p_payload jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET lock_timeout TO '3s'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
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
  v_scope := smarter_private.promo_host_scope(p_club_id, v_actor);
  IF v_scope IS NULL THEN RETURN jsonb_build_object('allowed', false); END IF;
  v_host := CASE v_scope WHEN 'club' THEN p_club_id ELSE v_actor END;

  -- One switch for every deposit bonus the club can run. The first deposit bonus names it.
  SELECT * INTO c FROM smarter_private.promo_deposit_campaigns(p_club_id) LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('allowed', true); END IF;
  SELECT max(p.max_bonus) INTO v_ceiling FROM smarter_private.promo_deposit_campaigns(p_club_id) p;
  SELECT COALESCE(k.enabled, false), CASE v_scope WHEN 'club' THEN v_ceiling ELSE LEAST(v_ceiling, COALESCE(k.max_bonus, v_ceiling)) END
    INTO v_club_on, v_ceiling
    FROM (SELECT 1) one LEFT JOIN smarter_private.promo_deposit_hosts k
      ON k.club_id = p_club_id AND k.scope = 'club' AND k.host_id = p_club_id;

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
     WHERE k.club_id = p_club_id AND k.scope = v_scope AND k.host_id = v_host FOR UPDATE;
    v_old := CASE WHEN FOUND THEN to_jsonb(h) END;
    INSERT INTO smarter_private.promo_deposit_hosts AS k (campaign_id, club_id, scope, host_id, enabled, phone, max_bonus, updated_by)
    VALUES (c.id, p_club_id, v_scope, v_host, v_enabled, v_phone, v_max, v_actor)
    ON CONFLICT (club_id, scope, host_id) DO UPDATE
      SET campaign_id = EXCLUDED.campaign_id, enabled = EXCLUDED.enabled, phone = COALESCE(EXCLUDED.phone, k.phone), max_bonus = EXCLUDED.max_bonus,
          updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp()
    RETURNING * INTO h;
    INSERT INTO smarter_private.promo_campaign_log(campaign_id, changed_by, action, before, after)
    VALUES (c.id, v_actor, 'deposit_host', v_old, to_jsonb(h));
    IF v_scope = 'club' THEN v_club_on := h.enabled; END IF;
  ELSE
    SELECT * INTO h FROM smarter_private.promo_deposit_hosts k
     WHERE k.club_id = p_club_id AND k.scope = v_scope AND k.host_id = v_host;
  END IF;

  RETURN jsonb_build_object('allowed', true, 'scope', v_scope, 'title', c.title, 'match_percent', c.match_percent,
    'ceiling', v_ceiling, 'enabled', COALESCE(h.enabled, false), 'phone', h.phone,
    'max_bonus', LEAST(h.max_bonus, v_ceiling), 'club_on', v_club_on,
    'offers', (SELECT jsonb_agg(jsonb_build_object('kind', p.kind, 'title', p.title, 'match_percent', p.match_percent, 'max_bonus', p.max_bonus))
                 FROM smarter_private.promo_deposit_campaigns(p_club_id) p));
END
$fn$;

-- One more player this campaign reached. p_step: 'shown', 'opened', 'started'.
CREATE FUNCTION smarter_private.promo_reached(p_campaign uuid, p_user uuid, p_club uuid, p_step text)
RETURNS void LANGUAGE sql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  INSERT INTO smarter_private.promo_campaign_reach AS r (campaign_id, user_id, club_id, held_out, opened_at, started_at)
  VALUES (p_campaign, p_user, p_club, false, CASE WHEN p_step <> 'shown' THEN now() END, CASE WHEN p_step = 'started' THEN now() END)
  ON CONFLICT (campaign_id, user_id) DO UPDATE SET
    -- A held-out player who is let in later is counted as shown from that day.
    first_at = CASE WHEN r.held_out THEN now() ELSE r.first_at END,
    offered_at = CASE WHEN r.held_out OR r.offered_at <= now() - interval '7 days' THEN now() ELSE r.offered_at END,
    held_out = false,
    opened_at = COALESCE(r.opened_at, EXCLUDED.opened_at),
    started_at = COALESCE(r.started_at, EXCLUDED.started_at);
$fn$;

-- A player's bonus is hidden only because a host is off. The player is counted
-- once, and the host is told at most every 7 days, 3 times in all, and not at
-- all once they have ever turned it on: off after that is their choice.
CREATE FUNCTION smarter_private.promo_host_missed(p_campaign smarter_private.promo_campaigns, p_club uuid, p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_host jsonb := smarter_private.promo_deposit_host(p_campaign.id, p_campaign.max_bonus, p_user, p_club, 'player');
  v_scope text := v_host ->> 'off_scope';
  v_id uuid := (v_host ->> 'off_host_id')::uuid;
  v_players integer;
BEGIN
  IF v_id IS NULL OR EXISTS (SELECT 1 FROM smarter_private.promo_campaign_log l WHERE l.action = 'deposit_host'
       AND l.after ->> 'enabled' = 'true' AND l.after ->> 'scope' = v_scope AND l.after ->> 'club_id' = p_club::text
       AND l.after ->> 'host_id' = v_id::text) THEN
    RETURN;
  END IF;
  INSERT INTO smarter_private.promo_host_misses (club_id, scope, host_id, user_id) VALUES (p_club, v_scope, v_id, p_user)
  ON CONFLICT DO NOTHING;
  INSERT INTO smarter_private.promo_host_reminders AS r (club_id, scope, host_id) VALUES (p_club, v_scope, v_id)
  ON CONFLICT (club_id, scope, host_id) DO UPDATE SET sent = r.sent + 1, last_sent_at = now()
   WHERE r.sent < 3 AND r.last_sent_at <= now() - interval '7 days';
  IF NOT FOUND THEN RETURN; END IF;
  SELECT count(*) INTO v_players FROM smarter_private.promo_host_misses m
   WHERE m.club_id = p_club AND m.scope = v_scope AND m.host_id = v_id;
  INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
  SELECT o.user_id, 'bonus', 'Your Players Cannot See The ' || p_campaign.title,
         v_players::text || CASE v_players WHEN 1 THEN ' Of Your Players Has' ELSE ' Of Your Players Have' END
           || ' Looked At Promotions And Could Not See It. Open Promotions To Turn It On And Link Your Mobile Number.',
         jsonb_build_object('source', 'promo_host_reminder', 'campaign_id', p_campaign.id, 'club_id', p_club, 'players', v_players),
         '/hub/club-arena/clubs/' || p_club::text || '/promotions'
    FROM (SELECT w.user_id FROM smarter_private.promo_club_owners(p_club) w WHERE v_scope = 'club'
          UNION SELECT v_id WHERE v_scope = 'agent') o;
END
$fn$;

-- A player opened the Promotions page: write down what they were shown for the
-- first time, who was held out of it, and which host's switch hid it.
CREATE FUNCTION smarter_private.promo_page_opened(p_club uuid, p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET lock_timeout TO '500ms'
AS $fn$
DECLARE
  c smarter_private.promo_campaigns%ROWTYPE;
  v jsonb;
  v_live constant text[] := ARRAY['info', 'deposit', 'waiting', 'verify_phone', 'open', 'pending', 'claimed'];
BEGIN
  IF EXISTS (SELECT 1 FROM smarter_private.promo_club_owners(p_club) o WHERE o.user_id = p_user) THEN RETURN; END IF;
  FOR c IN SELECT p.* FROM smarter_private.promo_campaigns p
            WHERE p.status = 'live' AND (p.club_id = p_club OR p.union_id IN (SELECT uc.union_id FROM public.union_clubs uc WHERE uc.club_id = p_club))
              -- Once per player per campaign: one already counted is not judged again.
              AND NOT EXISTS (SELECT 1 FROM smarter_private.promo_campaign_reach r WHERE r.campaign_id = p.id AND r.user_id = p_user
                               AND NOT r.held_out AND (p.audience = 'all' OR r.offered_at > now() - interval '7 days')) LOOP
    v := smarter_private.promo_campaign_verdict(c, p_user, p_club);
    IF v ->> 'state' = ANY (v_live) THEN
      PERFORM smarter_private.promo_reached(c.id, p_user, p_club, 'shown');
    ELSIF v ->> 'would_be' = ANY (v_live) AND v ->> 'reason' = 'holdout' THEN
      INSERT INTO smarter_private.promo_campaign_reach (campaign_id, user_id, club_id, held_out)
      VALUES (c.id, p_user, p_club, true) ON CONFLICT DO NOTHING;
    ELSIF v ->> 'would_be' = ANY (v_live) AND v ->> 'reason' = 'host_off' THEN
      PERFORM smarter_private.promo_host_missed(c, p_club, p_user);
    END IF;
  END LOOP;
END
$fn$;

CREATE OR REPLACE FUNCTION public.fn_club_promo_offer_tap(p_club_id uuid, p_offer text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL OR p_offer IS NULL OR p_offer NOT IN ('page','claim','welcome_spin','bonus_spin','verify_phone',
       'verify_email','vip','refer','freeroll','trivia','daily_bonus','challenges','bankroll_challenge','jackpot',
       'rakeback','achievements','leaderboards')
     OR NOT EXISTS (SELECT 1 FROM public.club_members cm WHERE cm.club_id = p_club_id AND cm.user_id = v_actor
                     AND cm.status IN ('active', 'approved')) THEN
    RETURN;
  END IF;
  INSERT INTO smarter_private.club_promo_offer_taps AS t (day, club_id, offer, user_id)
  VALUES ((now() AT TIME ZONE 'America/Chicago')::date, p_club_id, p_offer, v_actor)
  ON CONFLICT (day, club_id, offer, user_id) DO UPDATE SET taps = t.taps + 1 WHERE t.taps < 1000;
  -- Opening the page is when an offer is shown, and when a player finds one
  -- missing because its host is off. Counting that never costs them the page.
  IF p_offer = 'page' THEN
    BEGIN
      PERFORM smarter_private.promo_page_opened(p_club_id, v_actor);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'promo page count failed: %', SQLERRM;
    END;
  END IF;
END
$fn$;

-- The player opened one offer's card.
CREATE FUNCTION public.fn_club_promo_opened(p_club_id uuid, p_campaign_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET lock_timeout TO '500ms'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  c smarter_private.promo_campaigns%ROWTYPE;
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.promo_campaign_reach r WHERE r.campaign_id = p_campaign_id AND r.user_id = v_actor AND r.opened_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM smarter_private.promo_club_owners(p_club_id) o WHERE o.user_id = v_actor) THEN
    RETURN;
  END IF;
  SELECT * INTO c FROM smarter_private.promo_campaigns p WHERE p.id = p_campaign_id;
  IF FOUND AND smarter_private.promo_campaign_verdict(c, v_actor, p_club_id) ->> 'state'
       IN ('info', 'deposit', 'waiting', 'verify_phone', 'open', 'pending', 'claimed') THEN
    PERFORM smarter_private.promo_reached(c.id, v_actor, p_club_id, 'opened');
  END IF;
END
$fn$;

-- TEXT NOW was pressed. Kept while the verdict says 'deposit', and the host is
-- told once a day per player. Pressing again adds nothing but the count.
CREATE FUNCTION public.fn_club_promo_deposit_request(p_club_id uuid, p_campaign_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET lock_timeout TO '3s'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  c smarter_private.promo_campaigns%ROWTYPE;
  v jsonb;
  v_host jsonb;
  v_id uuid;
  v_told boolean := false;
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  SELECT * INTO c FROM smarter_private.promo_campaigns p WHERE p.id = p_campaign_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('recorded', false, 'state', 'hidden'); END IF;
  -- One press at a time per player, so two cannot both be the first today.
  PERFORM pg_advisory_xact_lock(hashtextextended('promo-deposit-request:' || v_actor::text, 0));
  v := smarter_private.promo_campaign_verdict(c, v_actor, p_club_id);
  IF v ->> 'state' <> 'deposit' THEN RETURN jsonb_build_object('recorded', false, 'state', v ->> 'state'); END IF;
  v_host := smarter_private.promo_deposit_host(c.id, c.max_bonus, v_actor, p_club_id, 'player');

  INSERT INTO smarter_private.promo_deposit_requests AS q (campaign_id, club_id, user_id, period, scope, host_id)
  VALUES (c.id, p_club_id, v_actor, smarter_private.promo_campaign_period(c.cadence, now()), v_host ->> 'scope', (v_host ->> 'host_id')::uuid)
  ON CONFLICT ON CONSTRAINT promo_deposit_request_once DO UPDATE SET
    -- A double press is one ask; asking again brings a dismissed request back.
    times = LEAST(q.times + CASE WHEN q.last_asked_at <= now() - interval '1 minute' THEN 1 ELSE 0 END, 1000),
    last_asked_at = now(), dismissed_at = NULL, dismissed_by = NULL
  RETURNING q.id INTO v_id;
  PERFORM smarter_private.promo_reached(c.id, v_actor, p_club_id, 'started');

  -- The notice never decides whether the request is kept.
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM smarter_private.promo_deposit_requests q WHERE q.user_id = v_actor AND q.club_id = p_club_id
         AND q.scope = v_host ->> 'scope' AND q.host_id = (v_host ->> 'host_id')::uuid AND q.notified_at > now() - interval '24 hours') THEN
      UPDATE smarter_private.promo_deposit_requests q SET notified_at = now() WHERE q.id = v_id;
      INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
      SELECT o.user_id, 'bonus',
             COALESCE(public.fn_player_display_name(v_actor), 'A Player')
               || CASE c.kind WHEN 'deposit_match' THEN ' Wants To Make A First Deposit' ELSE ' Wants To Make A Deposit' END,
             'They Opened A Text To You About The ' || trim_scale(c.match_percent)::text || '% ' || c.title || '. Open Promotions To See Who Is Waiting.',
             jsonb_build_object('source', 'promo_deposit_request', 'campaign_id', c.id, 'club_id', p_club_id, 'request_id', v_id),
             '/hub/club-arena/clubs/' || p_club_id::text || '/promotions'
        FROM (SELECT w.user_id FROM smarter_private.promo_club_owners(p_club_id) w WHERE v_host ->> 'scope' = 'club'
              UNION SELECT (v_host ->> 'host_id')::uuid WHERE v_host ->> 'scope' = 'agent') o;
      v_told := true;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
    v_told := false;
    RAISE WARNING 'deposit request notice for % failed: %', v_id, SQLERRM;
  END;
  RETURN jsonb_build_object('recorded', true, 'notified', v_told);
END
$fn$;

-- WHO ASKED. The owner reads requests sent to the club, an agent only their own.
-- p_dismiss puts one away. Whether the player deposited is read from the
-- deposit, and whether the bonus was claimed from the claim; neither is stored
-- here. A player's phone number is never part of it.
CREATE FUNCTION public.fn_club_promo_deposit_requests(p_club_id uuid, p_dismiss uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_scope text;
  v_host uuid;
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  v_scope := smarter_private.promo_host_scope(p_club_id, v_actor);
  IF v_scope IS NULL THEN RETURN jsonb_build_object('allowed', false); END IF;
  v_host := CASE v_scope WHEN 'club' THEN p_club_id ELSE v_actor END;
  IF p_dismiss IS NOT NULL THEN
    UPDATE smarter_private.promo_deposit_requests q SET dismissed_at = now(), dismissed_by = v_actor
     WHERE q.id = p_dismiss AND q.club_id = p_club_id AND q.scope = v_scope AND q.host_id = v_host AND q.dismissed_at IS NULL;
  END IF;
  RETURN (
    WITH mine AS (
      SELECT q.id, q.user_id, q.asked_at, q.last_asked_at, q.times, c.title, c.kind,
             CASE WHEN EXISTS (SELECT 1 FROM smarter_private.promo_campaign_claims k WHERE k.campaign_id = q.campaign_id
                                 AND k.user_id = q.user_id AND k.state = 'paid' AND k.created_at >= q.asked_at) THEN 'claimed'
                  WHEN EXISTS (SELECT 1 FROM smarter_private.promo_deposits(q.user_id) d WHERE d.club_id = q.club_id
                                 AND d.created_at >= q.asked_at AND d.amount >= c.min_deposit) THEN 'deposited'
                  ELSE 'waiting' END AS status
        FROM (SELECT * FROM smarter_private.promo_deposit_requests r
               WHERE r.club_id = p_club_id AND r.scope = v_scope AND r.host_id = v_host
                 AND r.dismissed_at IS NULL AND r.last_asked_at > now() - interval '30 days'
               ORDER BY r.last_asked_at DESC LIMIT 100) q
        JOIN smarter_private.promo_campaigns c ON c.id = q.campaign_id)
    SELECT jsonb_build_object('allowed', true, 'scope', v_scope, 'waiting', count(*) FILTER (WHERE m.status = 'waiting'),
      'requests', COALESCE(jsonb_agg(jsonb_build_object('id', m.id, 'player', COALESCE(public.fn_player_display_name(m.user_id), 'Player'),
          'player_number', p.player_number, 'title', m.title, 'kind', m.kind, 'asked_at', m.asked_at, 'last_asked_at', m.last_asked_at,
          'times', m.times, 'status', m.status) ORDER BY m.status <> 'waiting', m.last_asked_at DESC, m.id), '[]'::jsonb))
      FROM mine m LEFT JOIN public.profiles p ON p.id = m.user_id);
END
$fn$;

-- WHAT EACH OFFER DID. For the operator who runs it: how far players got, what it
-- paid, and what they deposited after seeing it, beside the held-out players who
-- would have seen it on the same terms.
CREATE FUNCTION public.fn_club_promo_results(p_club_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_union uuid;
  v_club uuid;
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  SELECT o.union_id, o.club_id INTO v_union, v_club FROM smarter_private.promo_operator(p_club_id, v_actor) o;
  IF v_union IS NULL AND v_club IS NULL THEN RETURN jsonb_build_object('allowed', false); END IF;
  RETURN jsonb_build_object('allowed', true, 'campaigns', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'kind', c.kind, 'status', c.status,
        'audience', c.audience, 'holdout_percent', c.holdout_percent,
        'shown', r.shown, 'opened', r.opened,
        'started', CASE WHEN c.kind IN ('deposit_match', 'deposit_reload') THEN r.started ELSE k.tried END,
        'claimed', k.players, 'claims', k.n, 'chips_paid', k.paid,
        'depositors', r.depositors, 'first_deposits', r.first_deposits, 'chips_deposited', r.deposited,
        'held_out', jsonb_build_object('players', r.held, 'depositors', r.held_depositors, 'first_deposits', r.held_first_deposits,
          'chips_deposited', r.held_deposited))
      ORDER BY array_position(ARRAY['live', 'paused', 'ended'], c.status), c.created_at DESC), '[]'::jsonb)
      FROM (SELECT q.* FROM smarter_private.promo_campaigns q WHERE (q.union_id = v_union OR q.club_id = v_club)
             AND q.status <> 'draft' AND (q.status <> 'ended' OR q.updated_at > now() - interval '30 days')) c
      CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE NOT x.held_out) AS shown, count(x.opened_at) AS opened, count(x.started_at) AS started,
               count(*) FILTER (WHERE x.held_out) AS held,
               count(*) FILTER (WHERE NOT x.held_out AND d.n > 0) AS depositors, count(*) FILTER (WHERE x.held_out AND d.n > 0) AS held_depositors,
               count(*) FILTER (WHERE NOT x.held_out AND d.was_first) AS first_deposits, count(*) FILTER (WHERE x.held_out AND d.was_first) AS held_first_deposits,
               COALESCE(sum(d.chips) FILTER (WHERE NOT x.held_out), 0) AS deposited, COALESCE(sum(d.chips) FILTER (WHERE x.held_out), 0) AS held_deposited
          FROM smarter_private.promo_campaign_reach x
          CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE f.created_at >= x.first_at) AS n, COALESCE(min(f.created_at) >= x.first_at, false) AS was_first,
                                     sum(f.amount - f.returned) FILTER (WHERE f.created_at >= x.first_at) AS chips
                                FROM smarter_private.promo_deposits(x.user_id) f) d
         WHERE x.campaign_id = c.id) r
      CROSS JOIN LATERAL (
        SELECT count(DISTINCT p.user_id) AS tried, count(DISTINCT p.user_id) FILTER (WHERE p.state = 'paid') AS players,
               count(*) FILTER (WHERE p.state = 'paid') AS n, COALESCE(sum(p.amount) FILTER (WHERE p.state = 'paid'), 0) AS paid
          FROM smarter_private.promo_campaign_claims p WHERE p.campaign_id = c.id) k));
END
$fn$;

-- What this club's promos paid lately, for its members: never who was paid, and
-- nothing at all until three players have been, so one payout names nobody.
CREATE FUNCTION public.fn_club_promo_recent_payouts(p_club_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = p_club_id AND m.user_id = v_actor AND COALESCE(m.is_active, true)
       AND COALESCE(m.status, 'active') IN ('active', 'approved'))
     OR (SELECT count(DISTINCT k.user_id) FROM smarter_private.promo_campaign_claims k
          WHERE k.club_id = p_club_id AND k.state = 'paid' AND k.paid_at > now() - interval '30 days') < 3 THEN
    RETURN jsonb_build_object('payouts', '[]'::jsonb);
  END IF;
  RETURN jsonb_build_object('payouts', (SELECT jsonb_agg(jsonb_build_object('amount', x.amount, 'title', x.title, 'paid_at', x.paid_at) ORDER BY x.paid_at DESC)
    FROM (SELECT k.amount, c.title, k.paid_at FROM smarter_private.promo_campaign_claims k
            JOIN smarter_private.promo_campaigns c ON c.id = k.campaign_id
           WHERE k.club_id = p_club_id AND k.state = 'paid' AND k.paid_at > now() - interval '30 days'
           ORDER BY k.paid_at DESC LIMIT 5) x));
END
$fn$;

REVOKE ALL ON FUNCTION smarter_private.promo_winnings_play_through() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_week_spent(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_budget_resets_at() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_campaign_gone(smarter_private.promo_campaigns, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_deposits(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_cashed_out(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_in_audience(smarter_private.promo_campaigns, uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_deposit_host(uuid, numeric, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_campaign_rules(smarter_private.promo_campaigns, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_campaign_verdict(smarter_private.promo_campaigns, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_club_owners(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_budget_tell(smarter_private.promo_campaigns, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_rule_words(text, uuid, uuid, uuid[], text, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_notice_profit_unlocked(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_plinko_notice(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_emit_notice(uuid, text, numeric, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_campaign_pay(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_campaigns_for(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_operator(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_host_scope(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_deposit_campaigns(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_reached(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_host_missed(smarter_private.promo_campaigns, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_page_opened(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_club_promo_claim(uuid, uuid, text), public.fn_club_promo_engine(uuid, text, jsonb),
  public.fn_club_promo_deposit_host(uuid, jsonb), public.fn_club_promo_offer_tap(uuid, text), public.fn_club_promo_opened(uuid, uuid),
  public.fn_club_promo_deposit_request(uuid, uuid), public.fn_club_promo_deposit_requests(uuid, uuid),
  public.fn_club_promo_results(uuid), public.fn_club_promo_recent_payouts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_promo_claim(uuid, uuid, text), public.fn_club_promo_engine(uuid, text, jsonb),
  public.fn_club_promo_deposit_host(uuid, jsonb), public.fn_club_promo_offer_tap(uuid, text), public.fn_club_promo_opened(uuid, uuid),
  public.fn_club_promo_deposit_request(uuid, uuid), public.fn_club_promo_deposit_requests(uuid, uuid),
  public.fn_club_promo_results(uuid), public.fn_club_promo_recent_payouts(uuid) TO authenticated;

DO $postcheck$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)', '04cd2331c7178ee6d245018483ed69f9'),
    ('public.fn_ca_promo_notice_profit_unlocked(uuid,timestamptz)', '1ad642151cd636d7782a27925c05ec5b'),
    ('public.fn_ca_promo_plinko_notice(uuid,text)', '47c24d6c29913045cae5b197184499ce'),
    ('public.fn_club_promo_claim(uuid,uuid,text)', '9fc2cbdff7fcfd90b8c250c53b5b4546'),
    ('public.fn_club_promo_deposit_host(uuid,jsonb)', '798ca2a5a3ab4f2b8003fbc2734a97af'),
    ('public.fn_club_promo_engine(uuid,text,jsonb)', 'f8092964abd26e341d363f5536985f71'),
    ('public.fn_club_promo_offer_tap(uuid,text)', 'c6e1933d5689f63a7cbbfd58495b4c23'),
    ('smarter_private.promo_campaign_pay(uuid)', 'e0870a755804ddf05cfa066a6b0aace9'),
    ('smarter_private.promo_campaign_rules(smarter_private.promo_campaigns,uuid,uuid)', 'e88fdbf5eaf72a3e973d8f292807e955'),
    ('smarter_private.promo_campaign_verdict(smarter_private.promo_campaigns,uuid,uuid)', 'e57e2daf347a93174f638a80fd110185'),
    ('smarter_private.promo_campaigns_for(uuid,uuid)', 'e6182a91fba7bf136e270d6e61751324'),
    ('smarter_private.promo_cashed_out(uuid,timestamptz)', 'b514c1e40d6d3715eba3fd4ccde3e1c5'),
    ('smarter_private.promo_deposit_host(uuid,numeric,uuid,uuid,text)', 'e767fdfc251b4a53b6d11c65990050ad'),
    ('smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric)', 'aaf420fc8cd525b40c63367a93af68e4')
  ) x(signature, md5) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.md5 THEN
      RAISE EXCEPTION 'post-image mismatch: %', r.signature;
    END IF;
  END LOOP;
END
$postcheck$;

-- Read for a real member where the database has one, as every kind of offer.
-- @probe-for: smarter_private.promo_campaign_rules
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
  v := smarter_private.promo_campaign_rules(c, COALESCE(v_member.user_id, gen_random_uuid()), COALESCE(v_member.club_id, gen_random_uuid()));
  IF v ->> 'state' IS NULL THEN RAISE EXCEPTION 'The Rules Answered Nothing'; END IF;
  c.kind := 'deposit_reload'; c.cadence := 'weekly'; c.audience := 'quiet_14';
  v := smarter_private.promo_campaign_rules(c, COALESCE(v_member.user_id, gen_random_uuid()), COALESCE(v_member.club_id, gen_random_uuid()));
  IF v ->> 'state' IS NULL THEN RAISE EXCEPTION 'The Rules Answered Nothing For A Reload'; END IF;
  c.kind := 'chip_drop'; c.cadence := 'daily'; c.reward := 1;
  v := smarter_private.promo_campaign_rules(c, COALESCE(v_member.user_id, gen_random_uuid()), COALESCE(v_member.club_id, gen_random_uuid()));
  IF v ->> 'state' IS NULL THEN RAISE EXCEPTION 'The Rules Answered Nothing For A Drop'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.promo_campaign_verdict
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
  c.holdout_percent := 50;
  v := smarter_private.promo_campaign_verdict(c, COALESCE(v_member.user_id, gen_random_uuid()), COALESCE(v_member.club_id, gen_random_uuid()));
  IF v ->> 'state' IS NULL THEN RAISE EXCEPTION 'The Verdict Answered Nothing'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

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

-- A campaign that has paid nothing tells nobody.
-- @probe-for: smarter_private.promo_budget_tell
DO $probe$
DECLARE c smarter_private.promo_campaigns%ROWTYPE;
BEGIN
  SELECT * INTO c FROM smarter_private.promo_campaigns p WHERE p.kind = 'deposit_match' LIMIT 1;
  c.id := gen_random_uuid(); c.weekly_budget := 100000; c.max_bonus := 1;
  PERFORM smarter_private.promo_budget_tell(c, gen_random_uuid());
  IF EXISTS (SELECT 1 FROM smarter_private.promo_budget_notices n) THEN RAISE EXCEPTION 'Told About An Unused Budget'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.promo_rule_words
DO $probe$
BEGIN
  IF smarter_private.promo_rule_words('received', gen_random_uuid(), gen_random_uuid(), ARRAY[gen_random_uuid()], NULL, 5, 20)
       IS DISTINCT FROM 'You Got 5 Free Chips. Pay 20 In Fees To Cash Them Out, Then 2x In Fees On What You Win With Them.'
     OR smarter_private.promo_rule_words('near', gen_random_uuid(), gen_random_uuid(), NULL, NULL, 5, 2) IS NULL
     OR smarter_private.promo_rule_words('unlocked', gen_random_uuid(), gen_random_uuid(), NULL, NULL, 5, NULL) IS NULL THEN
    RAISE EXCEPTION 'The Promo Rule Is Not In Words';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_notice_profit_unlocked
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_notice_profit_unlocked(gen_random_uuid(), now());
    RAISE EXCEPTION 'Told About Winnings That Never Unlocked';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_plinko_notice
DO $probe$
BEGIN
  IF public.fn_ca_promo_plinko_notice(gen_random_uuid(), 'received') THEN RAISE EXCEPTION 'Told About An Unknown Game'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_emit_notice
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_emit_notice(gen_random_uuid(), 'received', 1, 0, 4);
    RAISE EXCEPTION 'Told About A Grant That Does Not Exist';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- A claim that does not exist pays nothing; the paying path is proved in CI by
-- tests/sql/promo-engine.sql.
-- @probe-for: smarter_private.promo_campaign_pay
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

-- @probe-for: smarter_private.promo_host_missed
DO $probe$
DECLARE
  c smarter_private.promo_campaigns%ROWTYPE;
  v_club uuid;
BEGIN
  SELECT * INTO c FROM smarter_private.promo_campaigns p WHERE p.kind = 'deposit_match' LIMIT 1;
  c.title := COALESCE(c.title, 'Deposit Bonus');
  v_club := gen_random_uuid();
  PERFORM smarter_private.promo_host_missed(c, v_club, gen_random_uuid());
  IF NOT EXISTS (SELECT 1 FROM smarter_private.promo_host_misses m WHERE m.club_id = v_club) THEN RAISE EXCEPTION 'The Miss Was Not Counted'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.promo_page_opened
DO $probe$
BEGIN
  PERFORM smarter_private.promo_page_opened(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_promo_offer_tap
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  PERFORM public.fn_club_promo_offer_tap(gen_random_uuid(), 'page');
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

-- @probe-for: public.fn_club_promo_opened
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_club_promo_opened(gen_random_uuid(), gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_promo_deposit_request
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_club_promo_deposit_request(gen_random_uuid(), gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_promo_deposit_requests
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_club_promo_deposit_requests(gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_promo_results
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_club_promo_results(gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_promo_recent_payouts
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_club_promo_recent_payouts(gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
