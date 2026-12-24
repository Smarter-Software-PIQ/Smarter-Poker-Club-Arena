-- 20261224141647_signup_chips_survive_a_freeze_and_referral_funnel_hardening.sql
--
-- SIGNUP CHIPS SURVIVE AN ENGINE FREEZE, AND THE REFERRAL FUNNEL HOLDS.
--
-- OWNER ORDER (Dan, 2026-12-23 21:47 America/Chicago): build, wire in, test and
-- harden every remaining signup, referral and agent improvement.
--
-- ROOT CAUSE (found 2026-12-24): fn_ca_signup_bonus answers 'frozen' while the
-- engine is on its break, which is right, but it is only ever asked by an event
-- (phone verified, club joined). An event that lands in a break is never asked
-- again. drahma86 signed up at 04:01 on Dec 24, verified at 04:04:31 inside the
-- 04:00 break, and was never paid. The same silence kept the Dec 23 signups who
-- verified before 20261223203314 installed.
--
-- WHAT CHANGES
--   1. smarter_private.settle_owed_signup_chips, called by the player's own app
--      open (ca_record_device_sighting), asks the existing payment doors again.
--      No schedule: the open is the event, as it is for a held referral reward.
--   2. A daily limit on the 10 chip Midway reward, inside the payment.
--   3. The four referral alert and the owner overview say who really played.
--      A chip transaction is not play: the signup chips are one.
--   4. fn_promote_referrer_to_agent: the owner promotes from the list.
--      Approving now moves the referred players. Before, it moved none: they sit
--      under the club owner, and the step looked only for players under nobody.
--   5. The second login reminder that repeated the first is no longer queued.
--   6. A club welcome is not sent twice in the same words.
--   7. public.phone_line_type_cache for the World Hub app number check.
--
-- LOCKS: none on an existing table. MONEY: this migration moves none. The app
-- open pays 25 promo chips from the Midway Union promo fund through fn_ca_signup_bonus
-- and fn_sp_vip_signup_promo_claim_chips, whose op ids pay each player once.
-- ROLLBACK: restore the ten prior bodies.
--
-- @replaces-md5: smarter_private.on_auth_sign_in()=ffcf0959efa92d27e0f7059ebcef7ee8
-- @replaces-md5: smarter_private.midway_referral_settle_friend(uuid)=cead82cc696366387405fedca1111b6a
-- @replaces-md5: smarter_private.midway_referral_closed(uuid)=6289c9b6e9149d162fd7646809efcf9b
-- @replaces-md5: smarter_private.notify_owner_on_referral_milestone(uuid,uuid)=f14a84509e86377451fc72fdab7da78e
-- @replaces-md5: public.fn_club_referral_owner_overview(uuid)=3f03489a1e92df20840ab0048fd2bce6
-- @replaces-md5: public.fn_ca_promo_referral_status(uuid)=23a85de9cc6871d15464ed501c9a67c2
-- @replaces-md5: public.fn_review_club_referral_agent_request(uuid,text,text)=e086d5545bab46df4202e12a5964d1e1
-- @replaces-md5: public.fn_send_club_welcome_text(uuid,uuid,uuid,text,bigint,text)=dc87a812a3cd86d42cb37502b0044076
-- @replaces-md5: public.ca_record_device_sighting(text)=11a9f0a6ae005940eea2854731276bbe
-- @replaces-md5: smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)=ae01c90014ffd4cbdc94a1ee3a3093ca
-- @probe-exempt: smarter_private.on_auth_sign_in Trigger function (RETURNS trigger), not callable outside a trigger; its body is pinned and live-proven.
-- @probe-exempt: smarter_private.deliver_arena_message Sends a real message; the unchanged body around one appended paragraph is pinned.
-- @probe-exempt: public.fn_send_club_welcome_text Sends a real message; executed in scripts/ci/test-signup-chips-survive-a-freeze.py.
-- @probe-exempt: public.fn_ca_promo_referral_status Needs a signed in session; one word is added to a list.
-- @probe-exempt: public.ca_record_device_sighting Records a signed in browser's own request; one line is added.
-- @probe-exempt: public.fn_review_club_referral_agent_request Promotes a player; executed in scripts/ci/test-signup-chips-survive-a-freeze.py.
-- @live-proof: to_regclass('public.phone_line_type_cache') IS NOT NULL AND position('settle_owed_signup_chips' in pg_get_functiondef('public.ca_record_device_sighting(text)'::regprocedure)) > 0
-- @live-proof: position('REFERRAL_DAILY_LIMIT_20261224' in pg_get_functiondef('smarter_private.midway_referral_closed(uuid)'::regprocedure)) > 0 AND position('arena_phone_reminder' in pg_get_functiondef('smarter_private.on_auth_sign_in()'::regprocedure)) = 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';


DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.on_auth_sign_in()', 'ffcf0959efa92d27e0f7059ebcef7ee8'),
    ('smarter_private.midway_referral_settle_friend(uuid)', 'cead82cc696366387405fedca1111b6a'),
    ('smarter_private.midway_referral_closed(uuid)', '6289c9b6e9149d162fd7646809efcf9b'),
    ('smarter_private.notify_owner_on_referral_milestone(uuid,uuid)', 'f14a84509e86377451fc72fdab7da78e'),
    ('public.fn_club_referral_owner_overview(uuid)', '3f03489a1e92df20840ab0048fd2bce6'),
    ('public.fn_ca_promo_referral_status(uuid)', '23a85de9cc6871d15464ed501c9a67c2'),
    ('public.fn_review_club_referral_agent_request(uuid,text,text)', 'e086d5545bab46df4202e12a5964d1e1'),
    ('public.fn_send_club_welcome_text(uuid,uuid,uuid,text,bigint,text)', 'dc87a812a3cd86d42cb37502b0044076'),
    ('public.ca_record_device_sighting(text)', '11a9f0a6ae005940eea2854731276bbe'),
    ('smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)', 'ae01c90014ffd4cbdc94a1ee3a3093ca')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'signup-chips-20261224: pre-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $pin$;

-- World Hub's app number check: one Twilio answer per number, hashed.
CREATE TABLE IF NOT EXISTS public.phone_line_type_cache (
  phone_hash   text PRIMARY KEY,
  line_type    text NOT NULL,
  carrier_name text,
  is_voip      boolean NOT NULL DEFAULT false,
  checked_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.phone_line_type_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.phone_line_type_cache FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.phone_line_type_cache TO service_role;

CREATE TABLE IF NOT EXISTS smarter_private.midway_referral_hold_alerts (
  inviter_id uuid NOT NULL,
  alert_day  date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (inviter_id, alert_day)
);
ALTER TABLE smarter_private.midway_referral_hold_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.midway_referral_hold_alerts FROM PUBLIC, anon, authenticated, service_role;

-- A Dec 23 to 31 signup whose free 25 has not been paid by any door: the
-- signup award, the KINGS ad offer, or 25 promo chips the owner sent by hand.
CREATE OR REPLACE FUNCTION smarter_private.december_signup_chips_unclaimed(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p JOIN auth.users u ON u.id = p.id
     WHERE p.id = p_user_id
       AND LEAST(p.created_at, u.created_at) >= '2026-12-23 06:00:00+00'::timestamptz
       AND LEAST(p.created_at, u.created_at) <  '2027-01-01 06:00:00+00'::timestamptz
       AND NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards w
                        WHERE w.user_id = p.id AND w.status = 'awarded')
       AND NOT EXISTS (SELECT 1 FROM public.club_invite_ticket_queue q
                        WHERE q.user_id = p.id AND q.offer_type = 'chips25'
                          AND (q.auto_payout_status = 'auto_issued' OR q.auto_payout_transaction_id IS NOT NULL))
       AND NOT EXISTS (SELECT 1 FROM public.chip_transactions t
                        WHERE t.to_user_id = p.id AND t.transaction_type = 'promo_wallet_send'
                          AND t.amount = 25 AND COALESCE(t.is_reversed, false) IS FALSE)
  );
$fn$;
REVOKE ALL ON FUNCTION smarter_private.december_signup_chips_unclaimed(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The player's own app open settles what an engine break refused, as it already
-- does for a held referral reward. It asks the existing doors again and pays
-- nothing itself; their op ids pay each player once.
CREATE OR REPLACE FUNCTION smarter_private.settle_owed_signup_chips(p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET lock_timeout TO '2s'
AS $fn$
DECLARE
  v_paid_vip boolean;
  v_result jsonb;
  v_role text := current_setting('request.jwt.claim.role', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_claims text := current_setting('request.jwt.claims', true);
BEGIN
  IF p_user_id IS NULL THEN RETURN 'nothing_owed'; END IF;
  -- Paid 1 USD VIP, chips not granted.
  v_paid_vip := EXISTS (SELECT 1 FROM public.vip_signup_promo_awards a
     WHERE a.user_id = p_user_id AND a.reversed_at IS NULL
       AND a.amount_paid_cents = 100 AND a.chips_status <> 'granted');
  IF NOT v_paid_vip AND NOT smarter_private.december_signup_chips_unclaimed(p_user_id) THEN RETURN 'nothing_owed'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND p.phone_verified IS TRUE)
     OR NOT EXISTS (SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p_user_id) THEN RETURN 'not_eligible'; END IF;
  -- An active member, or someone no Midway club has ever had: the door places
  -- them in KINGS CLUB exactly as the live event would have. Never someone who
  -- left or was not approved: the door would bring them back.
  IF NOT EXISTS (SELECT 1 FROM public.club_members cm
        JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'
       WHERE cm.user_id = p_user_id AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
         AND COALESCE(cm.status, 'active') IN ('active', 'approved'))
     AND EXISTS (SELECT 1 FROM public.club_members cm
        JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'
       WHERE cm.user_id = p_user_id) THEN RETURN 'not_a_member'; END IF;
  IF public.fn_platform_frozen() IS NOT FALSE OR public.fn_entry_purchases_frozen() IS NOT FALSE THEN RETURN 'frozen'; END IF;

  -- Service context for these fixed doors only. An exception rolls it back.
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  IF v_paid_vip THEN v_result := public.fn_sp_vip_signup_promo_claim_chips(p_user_id);
  ELSE v_result := public.fn_ca_signup_bonus(p_user_id); END IF;
  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  RETURN COALESCE(v_result ->> 'status', 'unknown');
EXCEPTION WHEN OTHERS THEN
  -- A passing conflict goes back to the app, which reports again on its next
  -- sign in or token refresh (src/lib/deviceSighting.ts). Anything else never
  -- refuses an app open because of a bonus.
  IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN RAISE; END IF;
  RAISE WARNING 'signup chips for % are owed and waiting: % (%)', p_user_id, SQLERRM, SQLSTATE;
  RETURN 'unavailable';
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.settle_owed_signup_chips(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- How real a player's referrals are. Played means a raked cash hand or a
-- tournament they sat down in. An IP is shared by a home or a phone network, so
-- it is a reason to look, never a verdict.
CREATE OR REPLACE FUNCTION smarter_private.referral_quality(p_club_id uuid, p_referrer_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  WITH refs AS (
    SELECT cm.user_id, v.fully_verified IS TRUE
             AND NOT smarter_private.users_share_verified_phone(p_referrer_id, cm.user_id) AS verified
      FROM public.club_members cm
      CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(cm.user_id) v
     WHERE cm.club_id = p_club_id AND cm.invited_by = p_referrer_id AND cm.user_id <> p_referrer_id
       AND cm.status IN ('active', 'approved', 'automatic')
  ), seen AS (
    SELECT s.user_id, lower(s.device_id) AS device, s.ip FROM public.anti_cheat_device_sightings s
     WHERE s.user_id = p_referrer_id OR s.user_id IN (SELECT user_id FROM refs)
  )
  SELECT jsonb_build_object(
    'total', count(*),
    'verified', count(*) FILTER (WHERE r.verified),
    'played', count(*) FILTER (WHERE
        EXISTS (SELECT 1 FROM public.ca_club_rake_daily_user d
                 WHERE d.club_id = p_club_id AND d.user_id = r.user_id AND d.hands > 0)
        OR EXISTS (SELECT 1 FROM public.tournament_players tp
                    WHERE tp.user_id = r.user_id AND tp.status IN ('playing', 'eliminated', 'winner'))),
    'shared_device', count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM seen a JOIN seen b ON b.device = a.device AND b.user_id <> a.user_id
         WHERE a.user_id = r.user_id AND a.device <> '')),
    'shared_ip', count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM seen a JOIN seen b ON b.ip = a.ip AND b.user_id <> a.user_id
         WHERE a.user_id = r.user_id AND a.ip <> '')))
    FROM refs r;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.referral_quality(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.referral_four_plus_players(p_club_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', c.referrer_id,
           'username', COALESCE(NULLIF(btrim(p.username), ''), 'Player'),
           'has_pending_request', EXISTS (SELECT 1 FROM public.club_referral_agent_requests ar
              WHERE ar.club_id = p_club_id AND ar.user_id = c.referrer_id AND ar.status = 'pending'))
           || c.quality ORDER BY (c.quality ->> 'verified')::integer DESC, c.referrer_id), '[]'::jsonb)
    FROM (SELECT g.referrer_id, smarter_private.referral_quality(p_club_id, g.referrer_id) AS quality
            FROM (SELECT cm.invited_by AS referrer_id FROM public.club_members cm
                   WHERE cm.club_id = p_club_id AND cm.invited_by IS NOT NULL AND cm.invited_by <> cm.user_id
                     AND cm.status IN ('active', 'approved', 'automatic')
                   GROUP BY cm.invited_by HAVING count(*) >= 4) g
            JOIN public.clubs cl ON cl.id = p_club_id AND cl.owner_id IS DISTINCT FROM g.referrer_id
            JOIN public.club_members me ON me.club_id = p_club_id AND me.user_id = g.referrer_id
             AND me.status IN ('active', 'approved', 'automatic')
           WHERE NOT EXISTS (SELECT 1 FROM public.agents a
                   WHERE a.club_id = p_club_id AND a.user_id = g.referrer_id AND a.status = 'active')) c
    LEFT JOIN public.profiles p ON p.id = c.referrer_id
   WHERE (c.quality ->> 'verified')::integer >= 4;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.referral_four_plus_players(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.signup_promo_summary(p_club_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  WITH december AS (
    SELECT p.id, p.phone_verified IS TRUE AS verified FROM public.profiles p
      JOIN public.club_members cm ON cm.club_id = p_club_id AND cm.user_id = p.id
       AND cm.status IN ('active', 'approved')
      JOIN smarter_private.sp_real_humans h ON h.id = p.id
     WHERE p.created_at >= '2026-12-23 06:00:00+00'::timestamptz
       AND p.created_at <  '2027-01-01 06:00:00+00'::timestamptz
  )
  SELECT jsonb_build_object(
    'december_signups', count(*),
    'phone_verified', count(*) FILTER (WHERE d.verified),
    'free_chips_paid', count(*) FILTER (WHERE d.verified AND NOT smarter_private.december_signup_chips_unclaimed(d.id)),
    'free_chips_owed', count(*) FILTER (WHERE d.verified AND smarter_private.december_signup_chips_unclaimed(d.id)),
    'vip_dollar_signups', count(*) FILTER (WHERE smarter_private.vip_signup_promo_qualified(d.id)))
    FROM december d;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.signup_promo_summary(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Once a day per inviter, the club owner hears that rewards are being held.
CREATE OR REPLACE FUNCTION smarter_private.notify_owner_referral_rewards_held(p_attribution_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE v record; v_quality jsonb;
BEGIN
  SELECT a.inviter_id, a.club_id, c.owner_id, c.name INTO v
    FROM public.club_invite_attributions a JOIN public.clubs c ON c.id = a.club_id WHERE a.id = p_attribution_id;
  IF NOT FOUND OR v.owner_id IS NULL OR v.owner_id = v.inviter_id THEN RETURN; END IF;
  INSERT INTO smarter_private.midway_referral_hold_alerts(inviter_id, alert_day)
  VALUES (v.inviter_id, (now() AT TIME ZONE 'America/Chicago')::date) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN; END IF;
  v_quality := smarter_private.referral_quality(v.club_id, v.inviter_id);
  INSERT INTO public.notifications(user_id, actor_id, type, title, message, action_url, link, data, read, is_read)
  VALUES (v.owner_id, v.inviter_id, 'referral_agent_goal_reached',
    'Referral Rewards On Hold: ' || COALESCE(public.fn_player_display_name(v.inviter_id), 'A Club Member'),
    'Ten referral rewards were paid to this player in 24 hours, so the rest wait. ' || (v_quality ->> 'played')
      || ' of ' || (v_quality ->> 'total') || ' referrals have played, ' || (v_quality ->> 'shared_device')
      || ' share a device, ' || (v_quality ->> 'shared_ip') || ' share an IP.',
    '/hub/club-arena/clubs/' || v.club_id::text || '/agents', '/hub/club-arena/clubs/' || v.club_id::text || '/agents',
    jsonb_build_object('source', 'midway_referral_hold', 'club_id', v.club_id, 'referrer_id', v.inviter_id, 'quality', v_quality),
    false, false);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'referral hold notice for % failed: %', p_attribution_id, SQLERRM;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.notify_owner_referral_rewards_held(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The owner promotes a player who reached four, asked or not. The request and
-- the promotion are one step, through the review that already does it.
CREATE OR REPLACE FUNCTION public.fn_promote_referrer_to_agent(p_club_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE v_uid uuid := (SELECT auth.uid()); v_verified integer; v_request uuid; v_result jsonb; v_error text;
BEGIN
  IF public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'SESSION_REVOKED: please sign in again before promoting an agent.' USING ERRCODE = '28000';
  END IF;
  IF v_uid IS NULL OR p_club_id IS NULL OR p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_args', 'error', 'Club And Player Are Required.');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND (c.owner_id = v_uid
       OR EXISTS (SELECT 1 FROM public.club_members cm WHERE cm.club_id = c.id AND cm.user_id = v_uid
                   AND cm.status IN ('active', 'approved', 'automatic') AND cm.role IN ('owner', 'co_owner', 'admin')))) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_authorized', 'error', 'Only Club Owners And Admins Can Promote An Agent.');
  END IF;
  IF p_user_id = v_uid OR NOT EXISTS (SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = p_club_id AND cm.user_id = p_user_id AND cm.status IN ('active', 'approved', 'automatic')) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_a_member', 'error', 'That Player Is Not An Active Member.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.agents a WHERE a.club_id = p_club_id AND a.user_id = p_user_id AND a.status = 'active') THEN
    RETURN jsonb_build_object('success', false, 'code', 'already_agent', 'error', 'That Player Is Already An Agent.');
  END IF;
  v_verified := (smarter_private.referral_quality(p_club_id, p_user_id) ->> 'verified')::integer;
  IF COALESCE(v_verified, 0) < 4 THEN
    RETURN jsonb_build_object('success', false, 'code', 'goal_not_reached', 'error', 'That Player Has Fewer Than 4 Verified Referrals.');
  END IF;
  BEGIN
    INSERT INTO public.club_referral_agent_requests (club_id, user_id, referral_count_at_request, requested_commission_rate, status)
    VALUES (p_club_id, p_user_id, v_verified, 0.4000, 'pending')
    ON CONFLICT (club_id, user_id) WHERE status = 'pending' DO NOTHING;
    SELECT ar.id INTO STRICT v_request FROM public.club_referral_agent_requests ar
     WHERE ar.club_id = p_club_id AND ar.user_id = p_user_id AND ar.status = 'pending';
    v_result := public.fn_review_club_referral_agent_request(v_request, 'approved', NULL);
    IF COALESCE((v_result ->> 'success')::boolean, false) IS NOT TRUE THEN
      v_error := COALESCE(v_result ->> 'error', 'Could Not Promote That Player.');
      RAISE EXCEPTION 'promotion refused' USING ERRCODE = 'PAG01';
    END IF;
  EXCEPTION WHEN SQLSTATE 'PAG01' THEN
    RETURN jsonb_build_object('success', false, 'code', 'agent_create_failed', 'error', v_error);
  END;
  RETURN v_result;
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_promote_referrer_to_agent(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_promote_referrer_to_agent(uuid, uuid) TO authenticated;


-- Existing bodies, each complete, so the law tests read what is installed.
CREATE OR REPLACE FUNCTION smarter_private.on_auth_sign_in()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_login int;
BEGIN
  IF NEW.last_sign_in_at IS NULL OR COALESCE(NEW.is_anonymous,false) THEN RETURN NULL; END IF;
  v_login:=smarter_private.record_player_login(NEW.id,NEW.last_sign_in_at,
       CASE WHEN TG_OP='UPDATE' THEN OLD.last_sign_in_at END);
  IF v_login IS NULL THEN RETURN NULL; END IF;
  BEGIN
    INSERT INTO public.arena_login_welcomes(user_id,arena_welcome_due)
      VALUES(NEW.id,NEW.last_sign_in_at + interval '10 minutes') ON CONFLICT (user_id) DO NOTHING;
    IF v_login=2 THEN
      PERFORM smarter_private.send_kings_phone_offer(NEW.id,v_login);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Arena message scheduling failed: %',SQLSTATE;
  END;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Arena login count failed: %',SQLSTATE;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION smarter_private.midway_referral_settle_friend(p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE v_id uuid; v_result text;
BEGIN
  -- The Diamond reward waits on the same three facts, so the same events pay it.
  PERFORM smarter_private.referral_settle_if_waiting(p_user_id);
  IF EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.referee_id = p_user_id) THEN RETURN; END IF;
  -- One friend can carry one reward, so the first earned invite is the only try.
  SELECT a.id INTO v_id FROM public.club_invite_attributions a
    JOIN smarter_private.midway_referral_campaign c ON c.singleton AND a.claimed_at >= c.launched_at
    CROSS JOIN LATERAL smarter_private.midway_referral_verdict(a.id) x
   WHERE a.user_id = p_user_id AND a.fresh_signup AND x.state = 'earned'
   ORDER BY a.claimed_at, a.id LIMIT 1;
  IF v_id IS NOT NULL THEN
    v_result := smarter_private.midway_referral_try(v_id);
    IF v_result = 'daily_limit' THEN
      PERFORM smarter_private.notify_owner_referral_rewards_held(v_id);
    END IF;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'referral reward check for % failed: %', p_user_id, SQLERRM;
END
$fn$;

CREATE OR REPLACE FUNCTION smarter_private.midway_referral_closed(p_inviter_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE
    WHEN c.singleton IS NULL OR NOT c.enabled THEN 'paused'
    WHEN COALESCE((SELECT w.promo_wallet FROM public.union_wallets w
                    WHERE w.union_id = 'fade0000-0000-0000-0000-000000000001'), 0) < c.amount THEN 'wallet'
    WHEN (SELECT COALESCE(sum(r.amount), 0) FROM smarter_private.midway_referral_receipts r
           WHERE r.paid_at >= date_trunc('week', now(), 'America/Chicago')) + c.amount > c.weekly_budget THEN 'weekly_budget'
    WHEN (SELECT count(*) FROM smarter_private.midway_referral_receipts r
           WHERE r.inviter_id = p_inviter_id
             AND r.paid_at >= date_trunc('month', now(), 'America/Chicago')) >= c.inviter_monthly_limit THEN 'monthly_limit'
    -- REFERRAL_DAILY_LIMIT_20261224: ten rewards for one inviter in any 24 hours.
    -- Read here, inside the payment and under its wallet lock, so no other door
    -- can pay past it. What is held stays earned and pays once there is room.
    WHEN (SELECT count(*) FROM smarter_private.midway_referral_receipts r
           WHERE r.inviter_id = p_inviter_id
             AND r.paid_at > now() - interval '24 hours') >= 10 THEN 'daily_limit'
    -- The 25 To 1K run is organic chips only, and any other credit ends it
    -- (Dan, 2026-12-02). A reward the inviter never asked for must not: it waits
    -- until the run is over, or past the run's own 45 days.
    WHEN EXISTS (SELECT 1 FROM public.ca_bankroll_challenge_entries e
           WHERE e.user_id = p_inviter_id AND e.status = 'active'
             AND e.started_at > now() - interval '45 days') THEN 'bankroll_challenge'
  END
  FROM (VALUES (1)) one LEFT JOIN smarter_private.midway_referral_campaign c ON c.singleton;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.notify_owner_on_referral_milestone(p_club_id uuid, p_referrer_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_club           record;
  v_verified_count integer := 0;
  v_claimed_club   uuid := NULL;
  v_referrer_name  text;
  v_action_url     text;
  v_notif_id       uuid := NULL;
  v_quality        jsonb;
BEGIN
  -- REFERRAL_FOUR_OWNER_ALERT_20261223
  IF p_club_id IS NULL OR p_referrer_id IS NULL THEN
    RETURN false;
  END IF;

  IF public.fn_ca_is_fixture_account(p_referrer_id) THEN
    RETURN false;
  END IF;

  SELECT c.id, c.name, c.owner_id
    INTO v_club
    FROM public.clubs c
   WHERE c.id = p_club_id;

  IF NOT FOUND OR v_club.owner_id IS NULL OR v_club.owner_id = p_referrer_id THEN
    RETURN false;
  END IF;

  -- Skip if the referrer is already an active agent in this club.
  IF EXISTS (
    SELECT 1
      FROM public.agents a
     WHERE a.club_id = p_club_id
       AND a.user_id = p_referrer_id
       AND a.status = 'active'
  ) THEN
    RETURN false;
  END IF;

  -- Fast exit if milestone 4 was already alerted for this (club, referrer).
  IF EXISTS (
    SELECT 1
      FROM public.club_referral_milestone_alerts m
     WHERE m.club_id = p_club_id
       AND m.referrer_id = p_referrer_id
       AND m.milestone_count = 4
  ) THEN
    RETURN false;
  END IF;

  -- Exact same canonical verified-referral count as fn_request_club_agent_from_referrals.
  SELECT COUNT(*)::integer
    INTO v_verified_count
    FROM public.club_members cm
    CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(cm.user_id) v
   WHERE cm.club_id = p_club_id
     AND cm.invited_by = p_referrer_id
     AND cm.user_id <> p_referrer_id
     AND cm.status IN ('active', 'approved', 'automatic')
     AND v.fully_verified IS TRUE
     AND NOT smarter_private.users_share_verified_phone(p_referrer_id, cm.user_id);

  IF v_verified_count < 4 THEN
    RETURN false;
  END IF;

  -- Atomic once-only claim so concurrent verifications never double-alert.
  INSERT INTO public.club_referral_milestone_alerts (
    club_id,
    referrer_id,
    milestone_count,
    owner_id,
    verified_count_at_alert
  ) VALUES (
    p_club_id,
    p_referrer_id,
    4,
    v_club.owner_id,
    v_verified_count
  )
  ON CONFLICT (club_id, referrer_id, milestone_count) DO NOTHING
  RETURNING club_id INTO v_claimed_club;

  IF v_claimed_club IS NULL THEN
    RETURN false;
  END IF;

  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'A Club Member')
    INTO v_referrer_name
    FROM public.profiles p
   WHERE p.id = p_referrer_id;

  v_referrer_name := COALESCE(v_referrer_name, 'A Club Member');
  v_action_url := '/hub/club-arena/clubs/' || p_club_id::text || '/agents';
  v_quality := smarter_private.referral_quality(p_club_id, p_referrer_id);

  -- Insert into public.notifications; trg_mirror_notification_to_push_outbox
  -- automatically mirrors this row into public.push_outbox for Web Push delivery.
  BEGIN
    INSERT INTO public.notifications (
      user_id,
      actor_id,
      type,
      title,
      message,
      action_url,
      link,
      data,
      read,
      is_read
    ) VALUES (
      v_club.owner_id,
      p_referrer_id,
      'referral_agent_goal_reached',
      '4 Verified Referrals: ' || v_referrer_name,
      v_referrer_name || ' reached ' || v_verified_count::text
        || ' verified referrals in ' || COALESCE(v_club.name, 'your club')
        || ' (40% Agent milestone). ' || (v_quality ->> 'played') || ' of ' || (v_quality ->> 'total')
        || ' have played, ' || (v_quality ->> 'shared_device') || ' share a device, '
        || (v_quality ->> 'shared_ip') || ' share an IP. Reach out or review in Agents.',
      v_action_url,
      v_action_url,
      jsonb_build_object(
        'club_id', p_club_id,
        'club_name', v_club.name,
        'referrer_id', p_referrer_id,
        'referrer_username', v_referrer_name,
        'verified_referrals', v_verified_count,
        'milestone', 4,
        'quality', v_quality
      ),
      false,
      false
    )
    RETURNING id INTO v_notif_id;

    UPDATE public.club_referral_milestone_alerts
       SET notification_id = v_notif_id
     WHERE club_id = p_club_id
       AND referrer_id = p_referrer_id
       AND milestone_count = 4;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'notify_owner_on_referral_milestone(%, %) failed: %',
      p_club_id, p_referrer_id, SQLERRM;
    RETURN false;
  END;

  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_referral_owner_overview(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid               uuid := (SELECT auth.uid());
  v_club              record;
  v_fee_start         date := public.fn_ca_fee_counting_start();
  v_pending_requests  jsonb := '[]'::jsonb;
  v_upcoming_payouts  jsonb := '[]'::jsonb;
  v_upcoming_total    numeric(18,2) := 0;
  v_unverified_held   numeric(18,2) := 0;
  v_total_paid        numeric(18,2) := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'missing_club_id', 'error', 'Club ID is required.');
  END IF;

  SELECT id, name, owner_id, round(COALESCE(chip_treasury, 0), 2) AS chip_treasury
    INTO v_club
    FROM public.clubs
   WHERE id = p_club_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_not_found', 'error', 'Club not found.');
  END IF;

  IF NOT (
    v_club.owner_id = v_uid
    OR EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = p_club_id AND cm.user_id = v_uid
         AND cm.status IN ('active', 'approved', 'automatic')
         AND cm.role IN ('owner', 'co_owner', 'admin')
    )
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_authorized', 'error', 'Club owner or admin access required.');
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', ar.id,
        'user_id', ar.user_id,
        'username', COALESCE(NULLIF(btrim(p.username), ''), 'Player'),
        'referral_count_at_request', ar.referral_count_at_request,
        'requested_commission_rate', ar.requested_commission_rate,
        'status', ar.status,
        'created_at', ar.created_at
      )
      ORDER BY ar.created_at ASC
    ),
    '[]'::jsonb
  )
    INTO v_pending_requests
    FROM public.club_referral_agent_requests ar
    LEFT JOIN public.profiles p ON p.id = ar.user_id
   WHERE ar.club_id = p_club_id AND ar.status = 'pending';

  SELECT round(COALESCE(SUM(amount), 0), 2)
    INTO v_total_paid
    FROM public.club_referral_rake_claims
   WHERE club_id = p_club_id;

  -- Dry-run preview of upcoming Monday auto-payout batch.
  WITH pairs AS (
    SELECT cm.invited_by AS referrer_id, cm.user_id AS referee_id
      FROM public.club_members cm
      JOIN public.club_members refm
        ON refm.club_id = cm.club_id AND refm.user_id = cm.invited_by
       AND refm.status IN ('active', 'approved', 'automatic')
     WHERE cm.club_id = p_club_id
       AND cm.invited_by IS NOT NULL
       AND cm.invited_by <> cm.user_id
       AND NOT EXISTS (
         SELECT 1 FROM public.agents a
          WHERE a.club_id = p_club_id AND a.user_id = cm.invited_by AND a.status = 'active'
       )
       AND NOT smarter_private.users_share_verified_phone(cm.invited_by, cm.user_id)
  ),
  cash_by_user AS (
    SELECT d.user_id, round(COALESCE(SUM(d.rake_cents), 0)::numeric / 100.0, 2) AS cash_rake
      FROM public.ca_club_rake_daily_user d
     WHERE d.club_id = p_club_id AND d.day >= v_fee_start
     GROUP BY d.user_id
  ),
  tourn_by_user AS (
    SELECT s.player_id AS user_id, round(COALESCE(SUM(s.rake_credit), 0)::numeric, 2) AS tourn_fees
      FROM public.accounting_tournament_fee_sources s
     WHERE s.club_id = p_club_id
     GROUP BY s.player_id
  ),
  paid_by_pair AS (
    SELECT p.referrer_id, p.referee_id, round(COALESCE(SUM(p.gross_20pct_amount), 0), 2) AS gross_paid
      FROM public.club_referral_rake_payouts p
     WHERE p.club_id = p_club_id
     GROUP BY p.referrer_id, p.referee_id
  ),
  per_pair AS (
    SELECT
      pr.referrer_id,
      pr.referee_id,
      GREATEST(0, round((COALESCE(c.cash_rake, 0) + COALESCE(t.tourn_fees, 0)) * 0.20 - COALESCE(pb.gross_paid, 0), 2)) AS unsettled_20pct,
      COALESCE(sp.rakeback_share_pct, ds.default_share_pct, 0) AS share_pct,
      vr.fully_verified AS referrer_verified,
      vd.fully_verified AS referee_verified
    FROM pairs pr
    LEFT JOIN cash_by_user c ON c.user_id = pr.referee_id
    LEFT JOIN tourn_by_user t ON t.user_id = pr.referee_id
    LEFT JOIN paid_by_pair pb ON pb.referrer_id = pr.referrer_id AND pb.referee_id = pr.referee_id
    LEFT JOIN public.club_referral_rakeback_splits sp
      ON sp.club_id = p_club_id AND sp.referrer_id = pr.referrer_id AND sp.referee_id = pr.referee_id
    LEFT JOIN public.club_referral_default_splits ds
      ON ds.club_id = p_club_id AND ds.referrer_id = pr.referrer_id
    CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(pr.referrer_id) vr
    CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(pr.referee_id) vd
  ),
  by_referrer AS (
    SELECT
      pp.referrer_id,
      COALESCE(NULLIF(btrim(p.username), ''), 'Player') AS referrer_username,
      round(COALESCE(SUM(pp.unsettled_20pct) FILTER (WHERE pp.referrer_verified AND pp.referee_verified), 0), 2) AS gross_ready,
      round(COALESCE(SUM(round(pp.unsettled_20pct * (pp.share_pct / 100.0), 2)) FILTER (WHERE pp.referrer_verified AND pp.referee_verified), 0), 2) AS downline_ready,
      round(COALESCE(SUM(pp.unsettled_20pct) FILTER (WHERE NOT pp.referrer_verified OR NOT pp.referee_verified), 0), 2) AS held_unverified
    FROM per_pair pp
    LEFT JOIN public.profiles p ON p.id = pp.referrer_id
    GROUP BY pp.referrer_id, p.username
    HAVING COALESCE(SUM(pp.unsettled_20pct), 0) > 0
  )
  SELECT
    round(COALESCE(SUM(br.gross_ready), 0), 2),
    round(COALESCE(SUM(br.held_unverified), 0), 2),
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'referrer_id', br.referrer_id,
          'referrer_username', br.referrer_username,
          'gross_ready', br.gross_ready,
          'referrer_net', GREATEST(0, round(br.gross_ready - br.downline_ready, 2)),
          'downline_total', br.downline_ready,
          'held_unverified', br.held_unverified
        )
        ORDER BY br.gross_ready DESC
      ),
      '[]'::jsonb
    )
    INTO v_upcoming_total, v_unverified_held, v_upcoming_payouts
    FROM by_referrer br;

  RETURN jsonb_build_object(
    'success', true,
    'club_id', p_club_id,
    'club_treasury', v_club.chip_treasury,
    'upcoming_monday_liability', v_upcoming_total,
    'treasury_shortfall', GREATEST(0, round(v_upcoming_total - v_club.chip_treasury, 2)),
    'unverified_held_total', v_unverified_held,
    'total_paid_to_date', v_total_paid,
    'pending_requests', v_pending_requests,
    'pending_request_count', jsonb_array_length(v_pending_requests),
    'four_plus_players', smarter_private.referral_four_plus_players(p_club_id),
    'promo_summary', smarter_private.signup_promo_summary(p_club_id),
    'upcoming_payouts', v_upcoming_payouts
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_referral_status(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_closed text;
  v_set record;
  v_friends jsonb;
  v_claim uuid;
  v_multiplier numeric;
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.union_clubs uc JOIN public.club_members cm ON cm.club_id = uc.club_id
                  WHERE uc.union_id = 'fade0000-0000-0000-0000-000000000001' AND uc.club_id = p_club_id
                    AND cm.user_id = v_actor AND cm.status IN ('active', 'approved')) THEN
    RETURN jsonb_build_object('offered', false, 'friends', '[]'::jsonb);
  END IF;
  -- A player only promo: an agent or staff account is never offered it.
  IF NOT smarter_private.midway_referral_is_player(v_actor) THEN
    RETURN jsonb_build_object('offered', false, 'closed', 'players_only', 'friends', '[]'::jsonb);
  END IF;
  SELECT * INTO v_set FROM smarter_private.midway_referral_campaign c WHERE c.singleton;
  SELECT s.multiplier INTO v_multiplier FROM public.ca_promo_play_through_settings s
   WHERE s.id AND s.enforced_from IS NOT NULL AND s.enforced_from <= now();
  v_closed := smarter_private.midway_referral_closed(v_actor);

  WITH recent AS (
    SELECT a.id, a.user_id, a.claimed_at FROM public.club_invite_attributions a
     WHERE a.club_id = p_club_id AND a.inviter_id = v_actor AND a.claimed_at >= v_set.launched_at
     ORDER BY a.claimed_at DESC LIMIT 25
  ), judged AS (
    SELECT r.*, x.state, x.reason FROM recent r
      CROSS JOIN LATERAL smarter_private.midway_referral_verdict(r.id) x
     WHERE x.reason IS DISTINCT FROM 'before_launch'
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', j.id, 'name', COALESCE(public.fn_player_display_name(j.user_id), 'New Player'),
           'state', j.state, 'reason', j.reason) ORDER BY j.claimed_at DESC), '[]'::jsonb)
    INTO v_friends FROM judged j;
  -- The oldest earned reward, wherever it sits: 25 newer invites must not hide it.
  IF v_closed IS NULL THEN
    SELECT a.id INTO v_claim FROM public.club_invite_attributions a
      JOIN public.profiles p ON p.id = a.user_id AND p.phone_verified
      CROSS JOIN LATERAL smarter_private.midway_referral_verdict(a.id) x
     WHERE a.club_id = p_club_id AND a.inviter_id = v_actor AND a.claimed_at >= v_set.launched_at
       AND a.fresh_signup AND x.state = 'earned'
       AND NOT EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.attribution_id = a.id)
     ORDER BY a.claimed_at, a.id LIMIT 1;
  END IF;

  RETURN jsonb_build_object(
    'offered', v_closed IS NULL OR v_closed IN ('monthly_limit', 'daily_limit', 'bankroll_challenge'),
    'closed', v_closed,
    'amount', v_set.amount,
    'play_through', v_multiplier,
    'monthly_limit', v_set.inviter_monthly_limit,
    'paid_this_month', (SELECT count(*) FROM smarter_private.midway_referral_receipts r
                         WHERE r.inviter_id = v_actor AND r.paid_at >= date_trunc('month', now(), 'America/Chicago')),
    'claim', v_claim,
    'friends', v_friends);
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_review_club_referral_agent_request(p_request_id uuid, p_decision text, p_review_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid               uuid := (SELECT auth.uid());
  v_req               record;
  v_club              record;
  v_settle_res        jsonb := NULL;
  v_create_res        jsonb := NULL;
  v_agent_id          uuid := NULL;
  v_attached_count    integer := 0;
  v_players           uuid[];
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: please sign in again before reviewing agent requests.' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unauthenticated', 'error', 'Sign in required.');
  END IF;

  IF p_request_id IS NULL OR p_decision NOT IN ('approved', 'declined') THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_args', 'error', 'Valid request ID and decision (approved or declined) are required.');
  END IF;

  SELECT * INTO v_req
    FROM public.club_referral_agent_requests
   WHERE id = p_request_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'request_not_found', 'error', 'Agent request not found.');
  END IF;

  IF v_req.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'code', 'already_reviewed', 'error', 'This agent request has already been reviewed.', 'status', v_req.status);
  END IF;

  SELECT id, name, owner_id INTO v_club FROM public.clubs WHERE id = v_req.club_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_not_found', 'error', 'Club not found.');
  END IF;

  IF NOT (
    v_club.owner_id = v_uid
    OR EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = v_req.club_id AND cm.user_id = v_uid
         AND cm.status IN ('active', 'approved', 'automatic')
         AND cm.role IN ('owner', 'co_owner', 'admin')
    )
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_authorized', 'error', 'Only club owners and admins can review agent requests.');
  END IF;

  IF p_decision = 'declined' THEN
    UPDATE public.club_referral_agent_requests
       SET status = 'declined',
           reviewed_by = v_uid,
           reviewed_at = now(),
           review_note = NULLIF(btrim(p_review_note), '')
     WHERE id = p_request_id;

    BEGIN
      INSERT INTO public.notifications (
        user_id, actor_id, type, title, message, action_url, link, data, read, is_read
      ) VALUES (
        v_req.user_id,
        v_uid,
        'agent_upgrade_declined',
        '40% Agent Request Update',
        'Your 40% Agent Request For ' || COALESCE(v_club.name, 'The Club') || ' Was Declined.'
          || CASE WHEN NULLIF(btrim(p_review_note), '') IS NOT NULL THEN ' Note: ' || btrim(p_review_note) ELSE '' END,
        '/hub/club-arena/clubs/' || v_req.club_id::text || '/promotions',
        '/hub/club-arena/clubs/' || v_req.club_id::text || '/promotions',
        jsonb_build_object('request_id', p_request_id, 'club_id', v_req.club_id, 'status', 'declined'),
        false,
        false
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'fn_review_club_referral_agent_request declined notify failed: %', SQLERRM;
    END;

    RETURN jsonb_build_object(
      'success', true,
      'request_id', p_request_id,
      'status', 'declined'
    );
  END IF;

  -- Approved path:
  -- 1) Pre-promotion settlement so zero accrued 20% referral chips are stranded.
  v_settle_res := smarter_private.settle_one_club_referrer_rake(
    v_req.club_id, v_req.user_id, 'pre_promotion', v_uid
  );

  -- 2) Promote member to 40% Agent via canonical fn_create_agent (prepaid, 0 credit line).
  SELECT id INTO v_agent_id
    FROM public.agents
   WHERE club_id = v_req.club_id AND user_id = v_req.user_id;

  IF v_agent_id IS NULL THEN
    v_create_res := public.fn_create_agent(
      v_req.user_id,
      v_req.club_id,
      'agent',
      NULL,
      v_req.requested_commission_rate,
      0.0000,
      0,
      true
    );
    IF NOT COALESCE((v_create_res ->> 'success')::boolean, false) THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'agent_create_failed',
        'error', COALESCE(v_create_res ->> 'error', 'Could not promote player to agent.')
      );
    END IF;
    SELECT id INTO v_agent_id
      FROM public.agents
     WHERE club_id = v_req.club_id AND user_id = v_req.user_id;
  ELSE
    UPDATE public.agents
       SET status = 'active',
           commission_rate = GREATEST(commission_rate, v_req.requested_commission_rate),
           updated_at = now()
     WHERE id = v_agent_id;
  END IF;

  -- 3) Every referred player still under the owner, or under nobody, moves to
  -- the new Agent. APPROVAL_MOVES_THE_PLAYERS_20261224: a signup is placed under
  -- the club owner, so "agent_id IS NULL" matched nobody, and agent_id holds a
  -- user id, never agents.id. The one audited door for a move does it, in this
  -- transaction: if a player cannot move, nothing here happened.
  SELECT array_agg(cm.user_id ORDER BY cm.user_id) INTO v_players
    FROM public.club_members cm
   WHERE cm.club_id = v_req.club_id
     AND cm.invited_by = v_req.user_id
     AND cm.user_id <> v_req.user_id
     AND (cm.agent_id IS NULL OR cm.agent_id = v_club.owner_id)
     AND cm.role IN ('member', 'player')
     AND public.fn_cashier_member_is_active(cm.club_id, cm.user_id);
  IF cardinality(v_players) > 0 THEN
    v_attached_count := (public.fn_reassign_club_members(
      v_req.club_id, v_players, v_req.user_id, p_request_id, NULL) ->> 'moved')::integer;
  END IF;

  UPDATE public.club_referral_agent_requests
     SET status = 'approved',
         reviewed_by = v_uid,
         reviewed_at = now(),
         review_note = NULLIF(btrim(p_review_note), '')
   WHERE id = p_request_id;

  BEGIN
    INSERT INTO public.notifications (
      user_id, actor_id, type, title, message, action_url, link, data, read, is_read
    ) VALUES (
      v_req.user_id,
      v_uid,
      'agent_upgrade_approved',
      'Welcome To 40% Agent Status!',
      'Your 40% Agent Request For ' || COALESCE(v_club.name, 'The Club')
        || ' Was Approved! ' || v_attached_count::text || ' Referred Players Were Attached Under You.',
      '/hub/club-arena/clubs/' || v_req.club_id::text || '/agents',
      '/hub/club-arena/clubs/' || v_req.club_id::text || '/agents',
      jsonb_build_object(
        'request_id', p_request_id,
        'club_id', v_req.club_id,
        'agent_id', v_agent_id,
        'attached_players', v_attached_count,
        'commission_rate', v_req.requested_commission_rate
      ),
      false,
      false
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'fn_review_club_referral_agent_request approved notify failed: %', SQLERRM;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'request_id', p_request_id,
    'status', 'approved',
    'agent_id', v_agent_id,
    'attached_players', v_attached_count,
    'pre_promotion_settled', COALESCE((v_settle_res ->> 'success')::boolean, false),
    'pre_promotion_amount', COALESCE((v_settle_res ->> 'amount')::numeric, 0)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_send_club_welcome_text(p_club uuid, p_recipient uuid, p_sender uuid, p_content text, p_revision bigint, p_kind text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_conversation uuid; v_message uuid:=gen_random_uuid();
BEGIN
 IF p_sender=p_recipient OR public.fn_club_messenger_staff_role(p_club,p_sender) IS NULL OR NOT EXISTS(
  SELECT 1 FROM public.club_members WHERE club_id=p_club AND user_id=p_recipient AND is_active=true AND status IN ('active','approved') AND membership_lifecycle_status='active'
 ) THEN RETURN jsonb_build_object('status','cancelled'); END IF;
 BEGIN
  PERFORM public.fn_ca_assert_player_action(p_sender,'social','club_messenger_welcome');
  PERFORM public.fn_ca_assert_player_action(p_recipient,'social','club_messenger_welcome');
 EXCEPTION WHEN insufficient_privilege THEN RETURN jsonb_build_object('status','blocked'); END;
 IF EXISTS(SELECT 1 FROM public.messenger_blocked WHERE (blocker_id=p_sender AND blocked_id=p_recipient) OR (blocker_id=p_recipient AND blocked_id=p_sender)) THEN
  RETURN jsonb_build_object('status','blocked'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('club-welcome-pair:'||least(p_sender::text,p_recipient::text)||':'||greatest(p_sender::text,p_recipient::text),0));
 SELECT c.id INTO v_conversation FROM public.social_conversations c WHERE NOT c.is_group AND NOT c.is_request AND c.context_entity_id IS NULL
 AND EXISTS(SELECT 1 FROM public.social_conversation_participants p WHERE p.conversation_id=c.id AND p.user_id=p_sender AND p.context_entity_id IS NULL)
 AND EXISTS(SELECT 1 FROM public.social_conversation_participants p WHERE p.conversation_id=c.id AND p.user_id=p_recipient AND p.context_entity_id IS NULL)
 AND (SELECT count(*) FROM public.social_conversation_participants p WHERE p.conversation_id=c.id)=2 ORDER BY c.created_at,c.id LIMIT 1;
 IF v_conversation IS NULL THEN
  INSERT INTO public.social_conversations(is_group,is_request) VALUES(false,false) RETURNING id INTO v_conversation;
  INSERT INTO public.social_conversation_participants(conversation_id,user_id) VALUES(v_conversation,p_sender),(v_conversation,p_recipient);
 END IF;
 -- NEVER_DOUBLE_SEND_SAME_MESSAGE_20261224: the same words from the same sender
 -- are already in this conversation. Checked under the pair lock above, and
 -- answered with the message the player already has.
 SELECT m.id INTO v_message FROM public.social_messages m WHERE m.conversation_id=v_conversation AND m.sender_id=p_sender
  AND NOT coalesce(m.is_deleted,false) AND btrim(coalesce(m.content,''))=btrim(coalesce(p_content,'')) ORDER BY m.created_at LIMIT 1;
 IF FOUND THEN RETURN jsonb_build_object('status','sent','conversation_id',v_conversation,'message_id',v_message,'replayed',true); END IF;
 v_message:=gen_random_uuid();
 INSERT INTO public.social_messages(id,conversation_id,sender_id,content,message_type,media_metadata)
 VALUES(v_message,v_conversation,p_sender,p_content,'text',jsonb_build_object('club_welcome',true,'club_id',p_club,'template_revision',p_revision,'welcome_kind',p_kind));
 RETURN jsonb_build_object('status','sent','conversation_id',v_conversation,'message_id',v_message);
END $function$;

CREATE OR REPLACE FUNCTION public.ca_record_device_sighting(p_device_id text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid     uuid := auth.uid();
  v_headers text;
  v_h       jsonb;
  v_ip      text := '';
  v_ua      text;
BEGIN
  -- Who is asking: only a signed-in player, and only about themselves.
  IF v_uid IS NULL THEN
    RETURN;
  END IF;
  IF p_device_id IS NULL
     OR p_device_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN;
  END IF;

  -- The address and agent come from the request, never from the client.
  v_headers := current_setting('request.headers', true);
  IF v_headers IS NOT NULL AND pg_input_is_valid(v_headers, 'jsonb') THEN
    v_h := v_headers::jsonb;
    v_ip := btrim(coalesce(
      nullif(v_h ->> 'cf-connecting-ip', ''),
      nullif(v_h ->> 'x-real-ip', ''),
      nullif(split_part(v_h ->> 'x-forwarded-for', ',', 1), ''),
      ''));
    v_ua := left(v_h ->> 'user-agent', 300);
  END IF;
  IF v_ip <> '' AND NOT pg_input_is_valid(v_ip, 'inet') THEN
    v_ip := '';
  END IF;

  INSERT INTO public.anti_cheat_device_sightings AS s
    (user_id, device_id, ip, user_agent, first_seen, last_seen, hits)
  VALUES (v_uid, p_device_id, v_ip, v_ua, now(), now(), 1)
  ON CONFLICT (user_id, device_id, ip) DO UPDATE
    SET last_seen = now(),
        hits = s.hits + 1,
        user_agent = coalesce(EXCLUDED.user_agent, s.user_agent)
    WHERE s.last_seen < now() - interval '5 minutes';

  PERFORM smarter_private.settle_owed_signup_chips(v_uid);
  PERFORM smarter_private.midway_referral_settle_friend(v_uid);
  PERFORM smarter_private.midway_referral_settle_inviter(v_uid);
END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.deliver_arena_message(job arena_onboarding_deliveries)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  player uuid:=job.user_id;
  welcome boolean:=job.kind='arena_support_welcome';
  confirmation boolean:=job.kind='arena_phone_reward';
  offer boolean:=job.kind='kings_phone_offer';
  phone boolean:=job.kind IN ('kings_phone_offer','arena_phone_reminder');
  spin boolean:=false;
  reminder boolean:=NOT (welcome OR confirmation);
  outcome text:='sent';
  refusal text;
  actor record;
  quiet boolean:=false;
  local_hour int;
  recent timestamptz;
  later timestamptz;
  club uuid;
  sender uuid:='7f5b582a-b07e-40c6-81cc-35fbfd74b885';
  sender_name text:='Smarter.Poker Support';
  thread uuid;
  msg uuid;
  push_id uuid;
  push_state text;
  body text;
  lang text;
BEGIN
  SELECT coalesce(nullif(trim(p.display_name),''),nullif(trim(p.username),''),p.alias) screen_name,
     greatest(p.last_seen,u.last_sign_in_at) last_active,coalesce(pref.reminders_enabled,true)
        AND NOT coalesce(np.mute_all,false) AND coalesce(np.social_alerts,true)
        AND coalesce(np.marketing_enabled,true) allowed,
     coalesce(np.push_enabled,true) push_ok,coalesce(np.quiet_hours_tz,pref.timezone) tz,
     np.quiet_hours_start qstart,np.quiet_hours_end qend
   INTO actor FROM public.profiles p JOIN auth.users u ON u.id=p.id
    JOIN smarter_private.sp_real_humans h ON h.id=p.id
    LEFT JOIN public.arena_onboarding_preferences pref ON pref.user_id=p.id
    LEFT JOIN public.notification_preferences np ON np.user_id=p.id
   WHERE p.id=player AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<=now());
  IF NOT FOUND THEN refusal:='not_player';
  ELSIF reminder AND NOT actor.allowed THEN refusal:='opted_out';
  ELSIF offer AND EXISTS(SELECT FROM smarter_private.kings_phone_offer_deliveries WHERE user_id=player)
    THEN refusal:='already_decided';
  ELSIF confirmation AND NOT smarter_private.arena_phone_paid(player) THEN
    -- The authenticated route prepared this before calling the Mint. Never
    -- issue or replay money here and never mistake an unrelated promo for it.
    RAISE EXCEPTION 'Credit not confirmed' USING ERRCODE='PAM01';
  ELSIF phone THEN
    refusal:=smarter_private.kings_phone_offer_refusal(player);
  END IF;
  IF refusal IS NULL AND job.kind='arena_phone_reminder' THEN
    SELECT d.decided_at INTO recent FROM smarter_private.kings_phone_offer_deliveries d
      WHERE d.user_id=player AND d.status='sent';
    IF recent IS NULL AND EXISTS(SELECT FROM public.arena_onboarding_deliveries d
      WHERE d.user_id=player AND d.kind='kings_phone_offer' AND d.status='pending') THEN
      later:=now()+interval '1 hour';
    ELSIF recent IS NULL THEN refusal:='no_prior_offer';
    ELSIF recent>now()-interval '24 hours' THEN later:=recent+interval '24 hours'; END IF;
  END IF;
  IF refusal IS NULL AND job.kind='arena_welcome_back' AND actor.last_active>now()-interval '7 days'
    THEN later:=actor.last_active+interval '7 days'; END IF;
  IF refusal IS NULL AND reminder THEN
    SELECT max(d.decided_at) INTO recent FROM public.arena_onboarding_deliveries d
     WHERE d.user_id=player AND d.status='sent' AND d.kind NOT IN ('arena_support_welcome','arena_phone_reward');
    IF recent>now()-interval '24 hours' THEN later:=greatest(later,recent+interval '24 hours'); END IF;
    IF actor.tz IS NOT NULL AND actor.qstart IS NOT NULL AND actor.qend IS NOT NULL THEN
      BEGIN
        local_hour:=extract(hour from now() AT TIME ZONE actor.tz);
        quiet:=CASE WHEN actor.qstart>actor.qend THEN local_hour>=actor.qstart OR local_hour<actor.qend
                   ELSE local_hour>=actor.qstart AND local_hour<actor.qend END;
      EXCEPTION WHEN invalid_parameter_value THEN quiet:=false;
      END;
      IF quiet THEN later:=greatest(later,now()+interval '30 minutes'); END IF;
    END IF;
  END IF;
  IF refusal IS NULL AND NOT confirmation AND
     (EXISTS(SELECT FROM public.table_seats s WHERE s.user_id=player AND s.left_at IS NULL)
     OR EXISTS(SELECT FROM public.tournament_players tp JOIN public.tournaments t ON t.id=tp.tournament_id
        WHERE tp.user_id=player AND tp.status='playing' AND t.status IN ('RUNNING','LATE_REG'))) THEN
    later:=greatest(later,now()+interval '5 minutes');
  END IF;
  IF reminder AND job.created_at<now()-(CASE WHEN job.kind='arena_welcome_back' THEN interval '30 days' ELSE interval '4 days' END)
    THEN refusal:=coalesce(refusal,'expired'); END IF;
  IF refusal IS NULL AND later IS NOT NULL THEN
    IF later<=job.created_at+(CASE WHEN job.kind='arena_welcome_back' THEN interval '30 days' ELSE interval '4 days' END) THEN
      UPDATE public.arena_onboarding_deliveries SET due_at=later,reason='deferred'
        WHERE user_id=player AND kind=job.kind;
      RETURN 'deferred';
    END IF;
    refusal:='expired';
  END IF;
  IF refusal IS NULL THEN
    club:=smarter_private.arena_message_club(player);
    IF phone AND club='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' THEN
      SELECT c.owner_id,coalesce(nullif(trim(p.username),''),nullif(trim(p.alias),''),'KingFish')
        INTO sender,sender_name FROM public.clubs c JOIN public.profiles p ON p.id=c.owner_id WHERE c.id=club;
    END IF;
    IF (welcome AND actor.allowed) OR job.kind='arena_spin_reminder' THEN
      spin:=smarter_private.arena_welcome_spin(player,club) IS TRUE;
      IF NOT spin AND NOT welcome THEN refusal:='spin_used_or_unavailable'; END IF;
    END IF;
    IF refusal IS NULL THEN
      thread:=smarter_private.arena_message_thread(sender,player);
      IF thread IS NULL THEN refusal:='blocked_or_self';
      ELSIF offer AND EXISTS(SELECT FROM public.social_messages m
        WHERE m.conversation_id=thread AND m.sender_id=sender AND NOT coalesce(m.is_deleted,false)
        AND (m.content ILIKE '%verify your phone number%' OR m.media_metadata->>'kind'='kings_phone_offer'))
        THEN refusal:='already_sent_by_sender'; END IF;
    END IF;
  END IF;
  IF refusal IS NULL THEN
    lang:=smarter_private.arena_message_locale(player);
    -- Combine overlapping follow-ups, but never advertise a redeemed spin.
    IF phone AND club IS NOT NULL AND EXISTS(SELECT FROM public.arena_onboarding_deliveries d
        WHERE d.user_id=player AND d.kind='arena_spin_reminder' AND d.status='pending' AND d.due_at<=now()) THEN
      spin:=smarter_private.arena_welcome_spin(player,club) IS TRUE;
    END IF;
    body:=smarter_private.arena_copy(job.kind,lang,job.variant,actor.screen_name,phone,spin,club);
    -- DECEMBER_SIGNUP_CHIPS_COPY_20261224: say the whole offer, only to a player
    -- it applies to, and only while it is still theirs to earn.
    IF phone AND smarter_private.december_signup_chips_unclaimed(player) THEN
      body:=body||E'\n\n'||(ARRAY[
        'Your December signup also earns 25 Free Chips when you verify, and another 25 Chips when you join VIP for 1 USD.',
        'Tu registro de diciembre también te da 25 fichas gratis al verificar, y otras 25 fichas al unirte a VIP por 1 USD.',
        'Seu cadastro de dezembro também dá 25 fichas grátis ao verificar, e mais 25 fichas ao entrar no VIP por 1 USD.',
        'Votre inscription de décembre vous donne aussi 25 jetons gratuits à la vérification, et 25 jetons de plus en rejoignant le VIP pour 1 USD.'])
        [coalesce(array_position(ARRAY['en','es','pt','fr'],lang),1)];
    END IF;
    -- NEVER_DOUBLE_SEND_SAME_MESSAGE_20261223: never send the exact same message
    -- body twice in the same conversation from the same sender.
    IF EXISTS(
      SELECT 1 FROM public.social_messages m
       WHERE m.conversation_id=thread AND m.sender_id=sender
         AND NOT coalesce(m.is_deleted,false)
         AND btrim(coalesce(m.content,''))=btrim(coalesce(body,''))
    ) THEN
      refusal:='already_sent_same_message';
      outcome:='skipped';
      UPDATE public.arena_onboarding_deliveries
        SET status=outcome,reason=refusal,message_id=NULL,decided_at=now(),attempts=attempts+1
        WHERE user_id=player AND kind=job.kind;
      RETURN outcome;
    END IF;
    INSERT INTO public.social_messages(conversation_id,sender_id,content,message_type,media_metadata)
     VALUES(thread,sender,body,'text',jsonb_strip_nulls(jsonb_build_object('kind',job.kind,'variant',job.variant,
      'locale',lang,'club_id',club,'free_spin',spin,'login_number',CASE WHEN offer THEN 2 WHEN phone THEN 3 END)))
      RETURNING id INTO STRICT msg;
    IF reminder AND actor.push_ok THEN
      INSERT INTO public.push_outbox(recipient_user_id,title,body,url,tag,event,status,related_entity_id)
        VALUES(player,(ARRAY['Message from ','Mensaje de ','Mensagem de ','Message de '])
          [array_position(ARRAY['en','es','pt','fr'],lang)]||sender_name,body,
          '/hub/messenger?c='||thread,'msg-'||thread,'new_message','pending',msg)
        RETURNING id,status INTO push_id,push_state;
    END IF;
    IF welcome THEN
      PERFORM smarter_private.enqueue_arena_message(player,'arena_spin_reminder',
        job.created_at+interval '24 hours');
      PERFORM smarter_private.enqueue_arena_message(player,'arena_welcome_back',job.created_at+CASE WHEN job.variant='A' THEN interval '7 days' ELSE interval '169 hours' END);
    ELSIF phone AND spin THEN
      UPDATE public.arena_onboarding_deliveries SET status='skipped',reason='combined',decided_at=now()
        WHERE user_id=player AND kind='arena_spin_reminder' AND status='pending';
    END IF;
  ELSE outcome:='skipped';
  END IF;
  IF offer AND refusal IS DISTINCT FROM 'already_decided' THEN
    INSERT INTO smarter_private.kings_phone_offer_deliveries
      (user_id,status,reason,login_number,sender_user_id,conversation_id,message_id,push_outbox_id,push_status)
    VALUES(player,outcome,refusal,2,sender,thread,msg,push_id,push_state);
  ELSIF welcome THEN
    UPDATE public.arena_login_welcomes SET arena_welcome_result=coalesce(refusal,'sent'),arena_welcome_message=msg
     WHERE user_id=player;
  END IF;
  UPDATE public.arena_onboarding_deliveries
    SET status=outcome,reason=refusal,message_id=msg,decided_at=now(),attempts=attempts+1
    WHERE user_id=player AND kind=job.kind;
  RETURN outcome;
END $function$;

REVOKE ALL ON FUNCTION public.fn_send_club_welcome_text(uuid,uuid,uuid,text,bigint,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ca_record_device_sighting(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION smarter_private.on_auth_sign_in() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_settle_friend(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_closed(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.notify_owner_on_referral_milestone(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.deliver_arena_message(public.arena_onboarding_deliveries) FROM PUBLIC, anon, authenticated;

-- @probe-for: public.fn_club_referral_owner_overview
-- @probe-for: public.fn_promote_referrer_to_agent
-- @probe-for: smarter_private.midway_referral_closed
-- @probe-for: smarter_private.midway_referral_settle_friend
-- @probe-for: smarter_private.notify_owner_on_referral_milestone
-- @probe-for: smarter_private.december_signup_chips_unclaimed
-- @probe-for: smarter_private.settle_owed_signup_chips
-- @probe-for: smarter_private.referral_quality
-- @probe-for: smarter_private.referral_four_plus_players
-- @probe-for: smarter_private.signup_promo_summary
-- @probe-for: smarter_private.notify_owner_referral_rewards_held
DO $verify$
DECLARE n constant uuid := '00000000-0000-4000-8000-00000000dead'; f text;
BEGIN
  BEGIN
    PERFORM smarter_private.midway_referral_closed(n);
    IF smarter_private.settle_owed_signup_chips(n) IS DISTINCT FROM 'nothing_owed' THEN
      RAISE EXCEPTION 'verify: an unknown player is owed chips';
    END IF;
    PERFORM smarter_private.midway_referral_settle_friend(NULL);
    PERFORM smarter_private.notify_owner_referral_rewards_held(n);
    IF smarter_private.notify_owner_on_referral_milestone(NULL, NULL) IS DISTINCT FROM false
       OR smarter_private.december_signup_chips_unclaimed(n) IS DISTINCT FROM false
       OR (smarter_private.referral_quality(n, n) ->> 'total') IS DISTINCT FROM '0'
       OR smarter_private.referral_four_plus_players(n) IS DISTINCT FROM '[]'::jsonb
       OR (smarter_private.signup_promo_summary(n) ->> 'december_signups') IS DISTINCT FROM '0' THEN
      RAISE EXCEPTION 'verify: an unknown player was given an answer';
    END IF;
    IF COALESCE((public.fn_club_referral_owner_overview(NULL) ->> 'success')::boolean, true) IS NOT FALSE THEN
      RAISE EXCEPTION 'verify: the owner overview answered no one';
    END IF;
    FOREACH f IN ARRAY ARRAY['smarter_private.settle_owed_signup_chips(uuid)',
      'smarter_private.referral_quality(uuid,uuid)', 'smarter_private.signup_promo_summary(uuid)',
      'smarter_private.referral_four_plus_players(uuid)', 'smarter_private.on_auth_sign_in()',
      'smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)',
      'smarter_private.midway_referral_closed(uuid)', 'public.fn_send_club_welcome_text(uuid,uuid,uuid,text,bigint,text)'] LOOP
      IF has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
        RAISE EXCEPTION 'verify: a browser can run %', f;
      END IF;
    END LOOP;
    IF has_function_privilege('anon', 'public.fn_promote_referrer_to_agent(uuid,uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION 'verify: a signed out browser can promote an agent';
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'probe-unwind' THEN RAISE; END IF;
  END;
END $verify$;

COMMIT;
