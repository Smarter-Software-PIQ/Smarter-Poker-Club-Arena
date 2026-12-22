-- The referral reward pays itself when the friend finishes verifying.
--
-- ROOT CAUSE. 20261221135926 built the reward as something the inviter had to
-- come back and tap, and answered "no reward" and "refused" with the same
-- silence. The owner's rule (2026-12-21) is: pay it when the friend signs up
-- and verifies phone and email. So one verdict function now decides, one pay
-- function moves the chips, and every live event that can complete a referral
-- calls it: opening the app (here) and the verification itself (the trigger
-- installed in the daily window by the next migration). No schedule, no sweep:
-- a payment a freeze or a busy cashier refused is still "earned" and is paid by
-- the friend's next app open or the inviter's Claim.
--
-- Also: owner controls (on/off, amount, weekly budget, per-inviter monthly
-- limit), a status the inviter can read, one read behind the lobby count and
-- the page, and a per-offer tap count.
-- @live-proof: to_regprocedure('smarter_private.midway_referral_pay(uuid)') IS NOT NULL AND to_regprocedure('public.fn_club_promo_ready(uuid)') IS NOT NULL AND has_function_privilege('authenticated','public.fn_club_promo_ready(uuid)','execute') AND NOT has_function_privilege('anon','public.fn_club_promo_ready(uuid)','execute') AND NOT has_function_privilege('authenticated','smarter_private.midway_referral_pay(uuid)','execute')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE smarter_private.midway_referral_campaign
  ADD COLUMN enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN amount numeric NOT NULL DEFAULT 10 CHECK (amount BETWEEN 1 AND 100 AND amount = round(amount, 2)),
  ADD COLUMN weekly_budget numeric NOT NULL DEFAULT 1000 CHECK (weekly_budget BETWEEN 0 AND 100000),
  ADD COLUMN inviter_monthly_limit integer NOT NULL DEFAULT 20 CHECK (inviter_monthly_limit BETWEEN 1 AND 500),
  ADD COLUMN updated_at timestamptz,
  ADD COLUMN updated_by uuid;
ALTER TABLE smarter_private.midway_referral_receipts
  ADD COLUMN amount numeric NOT NULL DEFAULT 10 CHECK (amount > 0);

CREATE TABLE smarter_private.midway_referral_settings_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by uuid NOT NULL,
  before jsonb NOT NULL,
  after jsonb NOT NULL
);
CREATE TABLE smarter_private.club_promo_offer_taps (
  day date NOT NULL,
  club_id uuid NOT NULL,
  offer text NOT NULL,
  user_id uuid NOT NULL,
  taps integer NOT NULL DEFAULT 1 CHECK (taps BETWEEN 1 AND 1000),
  PRIMARY KEY (day, club_id, offer, user_id)
);
ALTER TABLE smarter_private.midway_referral_settings_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.club_promo_offer_taps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.midway_referral_settings_log, smarter_private.club_promo_offer_taps
  FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.ca_money_rpc_registry(proname, status, notes)
VALUES ('midway_referral_pay', 'system', 'The only caller of fn_promo_disburse for the Midway referral reward. One per account, phone and device; weekly budget and monthly inviter limit.');

-- ONE VERDICT. The payment, the inviter's list and the Claim button all read
-- this, so none of them can promise what another refuses.
CREATE FUNCTION smarter_private.midway_referral_verdict(p_attribution_id uuid)
RETURNS TABLE (state text, reason text, referee_id uuid, inviter_id uuid, club_id uuid, phone_hash text, devices text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  a public.club_invite_attributions%ROWTYPE;
  v_launch timestamptz;
  v_created timestamptz;
  v_phone boolean;
  v_email boolean;
BEGIN
  SELECT * INTO a FROM public.club_invite_attributions t WHERE t.id = p_attribution_id;
  IF NOT FOUND THEN RETURN; END IF;
  referee_id := a.user_id; inviter_id := a.inviter_id; club_id := a.club_id;

  IF EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.attribution_id = a.id) THEN
    state := 'paid'; RETURN NEXT; RETURN;
  END IF;

  SELECT c.launched_at INTO v_launch FROM smarter_private.midway_referral_campaign c WHERE c.singleton;
  SELECT u.created_at, p.phone_verified IS TRUE,
         p.email_verified IS TRUE OR (u.email_confirmed_at IS NOT NULL
           AND COALESCE(u.raw_app_meta_data ->> 'provider', '') IN ('google', 'apple'))
    INTO v_created, v_phone, v_email
    FROM auth.users u JOIN public.profiles p ON p.id = u.id WHERE u.id = a.user_id;
  SELECT b.phone_hash INTO phone_hash FROM public.ca_signup_promo_verified_phones b WHERE b.user_id = a.user_id;
  SELECT array_agg(encode(extensions.digest('midway-invite:' || d.device, 'sha256'), 'hex') ORDER BY d.device)
    INTO devices FROM (
      SELECT DISTINCT lower(s.device_id) AS device FROM public.anti_cheat_device_sightings s
       WHERE s.user_id = a.user_id
         AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       ORDER BY 1 LIMIT 101) d;

  state := 'not_counted';
  IF v_created IS NULL OR v_launch IS NULL OR v_created < v_launch THEN reason := 'before_launch';
  ELSIF NOT a.fresh_signup THEN reason := 'existing_player';
  ELSIF a.user_id = a.inviter_id OR a.status = 'blocked' OR a.block_reason IS NOT NULL THEN
    reason := CASE a.block_reason WHEN 'same_phone' THEN 'shared_phone' WHEN 'same_device' THEN 'shared_device' ELSE 'blocked' END;
  ELSIF public.fn_ca_is_fixture_account(a.user_id) OR public.fn_ca_is_fixture_account(a.inviter_id) THEN
    reason := 'blocked';
  ELSIF a.status NOT IN ('signed_up', 'verified', 'joined')
     OR NOT EXISTS (SELECT 1 FROM public.referrals r WHERE r.referee_id = a.user_id AND r.referrer_id = a.inviter_id) THEN
    reason := 'another_inviter';
  ELSIF EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.referee_id = a.user_id) THEN
    reason := 'already_rewarded';
  ELSIF phone_hash IS NOT NULL AND EXISTS (SELECT 1 FROM public.ca_signup_promo_verified_phones own
          WHERE own.user_id = a.inviter_id AND own.phone_hash = midway_referral_verdict.phone_hash) THEN
    reason := 'shared_phone';
  ELSIF phone_hash IS NOT NULL AND EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r
          WHERE r.phone_hash = midway_referral_verdict.phone_hash) THEN
    reason := 'phone_already_used';
  ELSIF devices IS NOT NULL AND EXISTS (SELECT 1 FROM public.anti_cheat_device_sightings s
          WHERE s.user_id = a.inviter_id
            AND encode(extensions.digest('midway-invite:' || lower(s.device_id), 'sha256'), 'hex') = ANY (devices)) THEN
    reason := 'shared_device';
  ELSIF devices IS NOT NULL AND EXISTS (SELECT 1 FROM smarter_private.midway_referral_devices d
          WHERE d.device_hash = ANY (devices)) THEN
    reason := 'device_already_used';
  ELSIF cardinality(devices) > 100 THEN reason := 'blocked';
  ELSIF NOT v_phone OR phone_hash IS NULL THEN state := 'waiting_phone';
  ELSIF NOT v_email THEN state := 'waiting_email';
  ELSIF devices IS NULL THEN state := 'waiting_app';
  ELSE state := 'earned';
  END IF;
  RETURN NEXT;
END
$fn$;

-- What, if anything, stops this inviter being paid right now.
CREATE FUNCTION smarter_private.midway_referral_closed(p_inviter_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT CASE
    WHEN c.singleton IS NULL OR NOT c.enabled THEN 'paused'
    WHEN COALESCE((SELECT w.promo_wallet FROM public.union_wallets w
                    WHERE w.union_id = 'fade0000-0000-0000-0000-000000000001'), 0) < c.amount THEN 'wallet'
    WHEN (SELECT COALESCE(sum(r.amount), 0) FROM smarter_private.midway_referral_receipts r
           WHERE r.paid_at >= date_trunc('week', now(), 'America/Chicago')) + c.amount > c.weekly_budget THEN 'weekly_budget'
    WHEN (SELECT count(*) FROM smarter_private.midway_referral_receipts r
           WHERE r.inviter_id = p_inviter_id
             AND r.paid_at >= date_trunc('month', now(), 'America/Chicago')) >= c.inviter_monthly_limit THEN 'monthly_limit'
  END
  FROM (VALUES (1)) one LEFT JOIN smarter_private.midway_referral_campaign c ON c.singleton;
$fn$;

-- The only place this reward moves chips.
CREATE FUNCTION smarter_private.midway_referral_pay(p_attribution_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET lock_timeout TO '1s'
AS $fn$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v record;
  v_amount numeric;
  v_closed text;
  v_op uuid := gen_random_uuid();
  v_payment jsonb;
  v_multiplier numeric;
  v_role text := current_setting('request.jwt.claim.role', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_claims text := current_setting('request.jwt.claims', true);
BEGIN
  -- One referral payment at a time, on the wallet row every Midway promo
  -- payment already locks first (a separate lock deadlocked with the signup
  -- bonus paid by the same phone verification). The budget, limits and receipts
  -- are read after it. NOWAIT: this can run inside a friend's verification,
  -- which must never wait on a wallet; the caller retries within its deadline.
  PERFORM 1 FROM public.union_wallets w WHERE w.union_id = v_union FOR UPDATE NOWAIT;
  SELECT * INTO v FROM smarter_private.midway_referral_verdict(p_attribution_id);
  IF NOT FOUND THEN RETURN 'not_counted'; END IF;
  IF v.state = 'paid' THEN RETURN 'already_paid'; END IF;
  IF v.state <> 'earned' THEN RETURN v.state; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.union_clubs uc JOIN public.club_members cm ON cm.club_id = uc.club_id
                  WHERE uc.union_id = v_union AND uc.club_id = v.club_id AND cm.user_id = v.inviter_id
                    AND cm.status IN ('active', 'approved')) THEN
    RETURN 'inviter_not_member';
  END IF;
  PERFORM 1 FROM public.club_members cm
   WHERE cm.club_id = v.club_id AND cm.user_id = v.inviter_id FOR UPDATE NOWAIT;
  v_closed := smarter_private.midway_referral_closed(v.inviter_id);
  IF v_closed IS NOT NULL THEN RETURN v_closed; END IF;
  IF public.fn_platform_frozen() IS NOT FALSE OR public.fn_entry_purchases_frozen() IS NOT FALSE THEN
    RETURN 'frozen';
  END IF;
  SELECT c.amount INTO STRICT v_amount FROM smarter_private.midway_referral_campaign c WHERE c.singleton;

  -- Service context for this fixed internal transfer only. An exception rolls
  -- the settings back with everything else.
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_payment := public.fn_promo_disburse('union', v_union, 'player', v.inviter_id, v_amount,
    'Midway Verified Club Referral', v.club_id, v_op);
  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  IF NOT COALESCE((v_payment ->> 'success')::boolean, false)
     OR COALESCE((v_payment ->> 'replayed')::boolean, true)
     OR (v_payment ->> 'amount')::numeric IS DISTINCT FROM v_amount
     OR (v_payment ->> 'op_id')::uuid IS DISTINCT FROM v_op THEN
    RAISE EXCEPTION 'Referral Credit Unavailable' USING DETAIL = COALESCE(v_payment ->> 'error', 'unconfirmed');
  END IF;
  INSERT INTO smarter_private.midway_referral_receipts
    (referee_id, attribution_id, inviter_id, club_id, phone_hash, op_id, transaction_id, amount)
    VALUES (v.referee_id, p_attribution_id, v.inviter_id, v.club_id, v.phone_hash, v_op,
            (v_payment ->> 'transaction_id')::uuid, v_amount);
  INSERT INTO smarter_private.midway_referral_devices(device_hash, referee_id)
    SELECT unnest(v.devices), v.referee_id;

  -- The notice never decides whether the chips move.
  BEGIN
    SELECT s.multiplier INTO v_multiplier FROM public.ca_promo_play_through_settings s WHERE s.id;
    INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
    VALUES (v.inviter_id, 'bonus',
      trim_scale(v_amount)::text || ' Chips Added For Your Referral',
      COALESCE(public.fn_player_display_name(v.referee_id), 'Your Friend') || ' Signed Up And Verified. Your '
        || trim_scale(v_amount)::text || ' Promo Chips Are In Your Club Wallet'
        || CASE WHEN v_multiplier > 0 THEN ' With A ' || trim_scale(v_multiplier)::text || 'x Play Through.' ELSE '.' END,
      jsonb_build_object('source', 'midway_referral', 'club_id', v.club_id, 'referee_id', v.referee_id,
                         'amount', v_amount, 'op_id', v_op),
      '/hub/club-arena/clubs/' || v.club_id::text || '/promotions');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'referral reward notice for % failed: %', p_attribution_id, SQLERRM;
  END;
  RETURN 'paid';
END
$fn$;

-- Pays, or says why not, within a deadline. Every refusal is an answer, so no
-- caller's own work is ever lost: the players' sessions stop a statement at 8s,
-- and a statement stopped there would take the verification with it.
CREATE FUNCTION smarter_private.midway_referral_try(p_attribution_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE v_deadline timestamptz := clock_timestamp() + interval '1500 milliseconds';
BEGIN
  LOOP
    BEGIN
      RETURN smarter_private.midway_referral_pay(p_attribution_id);
    EXCEPTION
      WHEN lock_not_available OR deadlock_detected OR serialization_failure THEN
        IF clock_timestamp() >= v_deadline THEN
          RAISE WARNING 'referral reward % is earned and waiting: %', p_attribution_id, SQLERRM;
          RETURN 'busy';
        END IF;
      WHEN OTHERS THEN
        RAISE WARNING 'referral reward % is earned and waiting: %', p_attribution_id, SQLERRM;
        RETURN 'unavailable';
    END;
    PERFORM pg_sleep(0.15);
  END LOOP;
END
$fn$;

-- A live event about this friend happened: pay whatever it completed. It can
-- never undo the event that called it.
CREATE FUNCTION smarter_private.midway_referral_settle_friend(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE v_id uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.referee_id = p_user_id) THEN RETURN; END IF;
  -- One friend can carry one reward, so the first earned invite is the only try.
  SELECT a.id INTO v_id FROM public.club_invite_attributions a
    JOIN smarter_private.midway_referral_campaign c ON c.singleton AND a.claimed_at >= c.launched_at
    CROSS JOIN LATERAL smarter_private.midway_referral_verdict(a.id) x
   WHERE a.user_id = p_user_id AND a.fresh_signup AND x.state = 'earned'
   ORDER BY a.claimed_at, a.id LIMIT 1;
  IF v_id IS NOT NULL THEN PERFORM smarter_private.midway_referral_try(v_id); END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'referral reward check for % failed: %', p_user_id, SQLERRM;
END
$fn$;

-- The verification itself. Attached to profiles by the daily-window migration.
CREATE FUNCTION smarter_private.midway_referral_on_verified()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE v_club uuid;
BEGIN
  PERFORM smarter_private.midway_referral_settle_friend(NEW.id);
  -- Phone first, email never: 114 players in the 60 days before this shipped
  -- stopped there, because nothing asked them for the email. Ask once, here.
  IF NEW.phone_verified IS TRUE AND OLD.phone_verified IS DISTINCT FROM true
     AND NEW.email_verified IS DISTINCT FROM true THEN
    BEGIN
      SELECT x.club_id INTO v_club FROM public.club_invite_attributions a
        CROSS JOIN LATERAL smarter_private.midway_referral_verdict(a.id) x
       WHERE a.user_id = NEW.id AND x.state = 'waiting_email' ORDER BY a.claimed_at LIMIT 1;
      IF v_club IS NOT NULL THEN
        INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
        VALUES (NEW.id, 'bonus', 'One Step Left: Verify Your Email',
          'Verify Your Email To Finish Your Signup And Reward The Friend Who Invited You.',
          jsonb_build_object('source', 'midway_referral_email', 'club_id', v_club),
          '/hub/club-arena/clubs/' || v_club::text || '/promotions');
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'referral email reminder for % failed: %', NEW.id, SQLERRM;
    END;
  END IF;
  RETURN NULL;
END
$fn$;

-- Opening the app is the third requirement (the friend's own device), so it is
-- also a moment the reward can complete. Body otherwise as installed.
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

  PERFORM smarter_private.midway_referral_settle_friend(v_uid);
END;
$function$;

-- The claim can be the last step too. Body otherwise as installed.
CREATE OR REPLACE FUNCTION public.fn_club_invite_claim(p_code text, p_device_id text DEFAULT NULL::text, p_first_clicked_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_uid      uuid := auth.uid();
  v_code     text := upper(btrim(COALESCE(p_code, '')));
  v_device   text := NULLIF(left(btrim(COALESCE(p_device_id, '')), 128), '');
  v_clicked  timestamptz := LEAST(COALESCE(p_first_clicked_at, now()), now());
  v_link     record;
  v_club     record;
  v_me       record;
  v_existing record;
  v_member   text;
  v_fresh    boolean := false;
  v_status   text := 'signed_up';
  v_reason   text;
  v_exempt   boolean;
  v_inserted uuid;
  v_late     boolean := false;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;

  IF v_code !~ '^[A-HJ-NP-Z2-9]{7}$' THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_code', 'error', 'That Invite Link Is Not Valid.');
  END IF;

  SELECT * INTO v_link FROM public.club_invite_links WHERE code = v_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_code', 'error', 'That Invite Link Is Not Valid.');
  END IF;

  SELECT id, club_id, slug, name, lifecycle_status INTO v_club FROM public.clubs WHERE id = v_link.club_id;
  IF NOT FOUND OR COALESCE(v_club.lifecycle_status, 'active') <> 'active' THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_unavailable', 'error', 'That Club Is No Longer Available.');
  END IF;

  -- The first click is client-reported: it can never predate the link itself.
  v_clicked := GREATEST(v_clicked, v_link.created_at);

  -- Attribution lasts 30 days from the first click.
  IF v_clicked < now() - interval '30 days' THEN
    RETURN jsonb_build_object('success', false, 'code', 'expired', 'error', 'That Invite Has Expired.');
  END IF;

  IF v_link.inviter_id = v_uid THEN
    RETURN jsonb_build_object('success', false, 'code', 'self_referral', 'error', 'You Cannot Invite Yourself.',
                              'club', jsonb_build_object('id', v_club.id, 'slug', v_club.slug, 'name', v_club.name));
  END IF;

  -- The join holds this same lock, so one of the two always sees the other.
  PERFORM 1 FROM public.profiles WHERE id=v_uid FOR NO KEY UPDATE;
  PERFORM public.fn_club_membership_lock(v_uid);

  SELECT status INTO v_member FROM public.club_members WHERE club_id = v_link.club_id AND user_id = v_uid;

  -- The player opened this link, and another door made them a member before
  -- the claim arrived: the invite still decides the upline. Not a member who
  -- opened the link after joining, and not one somebody else referred first.
  v_late := v_member IS NOT NULL
    AND public.fn_club_new_member_is_unplaced(v_link.club_id, v_uid)
    AND v_clicked <= (SELECT cm.created_at + interval '5 minutes' FROM public.club_members cm
                       WHERE cm.club_id = v_link.club_id AND cm.user_id = v_uid)
    AND NOT EXISTS (SELECT 1 FROM public.referrals r
                     WHERE r.referee_id = v_uid AND r.referrer_id <> v_link.inviter_id);

  IF v_member IN ('active', 'approved', 'automatic') AND NOT v_late THEN
    PERFORM public.fn_club_invite_emit_joined(v_link.club_id,v_uid);
    RETURN jsonb_build_object('success', true, 'status', 'already_member',
      'club', jsonb_build_object('id', v_club.id, 'club_id', v_club.club_id, 'slug', v_club.slug, 'name', v_club.name),
      'join_path', '/hub/club-arena/clubs/' || COALESCE(v_club.slug, v_club.id::text));
  END IF;

  -- First link wins, per club, for 30 days. An attribution that never reached
  -- the join inside its window has lapsed and gives way to the new link.
  DELETE FROM public.club_invite_attributions
   WHERE user_id = v_uid AND club_id = v_link.club_id
     AND status IN ('signed_up', 'verified')
     AND claimed_at <= now() - interval '30 days';
  SELECT * INTO v_existing FROM public.club_invite_attributions
   WHERE user_id = v_uid AND club_id = v_link.club_id;
  IF FOUND THEN
    PERFORM public.fn_club_invite_emit_joined(v_link.club_id,v_uid);
    RETURN jsonb_build_object('success', true, 'status', v_existing.status, 'first_wins', v_existing.code IS DISTINCT FROM v_code,
      'club', jsonb_build_object('id', v_club.id, 'club_id', v_club.club_id, 'slug', v_club.slug, 'name', v_club.name),
      'join_path', public.fn_club_invite_join_path(v_existing.club_id, v_existing.inviter_id, v_existing.code));
  END IF;

  SELECT id, COALESCE(NULLIF(btrim(alias), ''), username) AS username, created_at, phone_verified, referred_by INTO v_me FROM public.profiles WHERE id = v_uid;

  -- A FRESH signup is an account created after the link was first opened
  -- (an hour of slack for clock skew). Only a fresh signup earns the inviter
  -- platform referral credit; an existing account joining through a link is
  -- still placed in the inviter's downline when it joins.
  v_fresh := v_me.created_at IS NOT NULL
         AND v_me.created_at >= v_clicked - interval '1 hour'
         AND v_me.created_at >= v_link.created_at;

  v_exempt := public.fn_club_invite_is_exempt(v_uid) OR public.fn_club_invite_is_exempt(v_link.inviter_id);
  IF NOT v_exempt AND v_device IS NOT NULL AND v_device = v_link.inviter_device_id THEN
    v_status := 'blocked';
    v_reason := 'same_device';
  END IF;

  INSERT INTO public.club_invite_attributions
    (code, club_id, inviter_id, user_id, status, block_reason, fresh_signup, first_clicked_at, device_id)
  VALUES
    (v_code, v_link.club_id, v_link.inviter_id, v_uid, v_status, v_reason, v_fresh, v_clicked, v_device)
  ON CONFLICT (user_id, club_id) DO NOTHING
  RETURNING id INTO v_inserted;

  -- A concurrent claim won the row: answer with ITS attribution and credit
  -- nobody from this call, so attribution and referral can never split.
  IF v_inserted IS NULL THEN
    SELECT * INTO v_existing FROM public.club_invite_attributions
     WHERE user_id = v_uid AND club_id = v_link.club_id;
    PERFORM public.fn_club_invite_emit_joined(v_link.club_id,v_uid);
    RETURN jsonb_build_object('success', true, 'status', v_existing.status, 'first_wins', v_existing.code IS DISTINCT FROM v_code,
      'club', jsonb_build_object('id', v_club.id, 'club_id', v_club.club_id, 'slug', v_club.slug, 'name', v_club.name),
      'join_path', public.fn_club_invite_join_path(v_existing.club_id, v_existing.inviter_id, v_existing.code));
  END IF;

  IF v_status <> 'blocked' AND v_fresh THEN
    INSERT INTO public.referrals (referrer_id, referee_id, referral_code_used, status)
    VALUES (v_link.inviter_id, v_uid,
            COALESCE((SELECT player_number FROM public.profiles WHERE id = v_link.inviter_id), v_code),
            'pending')
    ON CONFLICT (referee_id) DO NOTHING;

    UPDATE public.profiles SET referred_by = v_link.inviter_id
     WHERE id = v_uid AND referred_by IS NULL
       AND EXISTS (SELECT 1 FROM public.referrals r WHERE r.referee_id = v_uid AND r.referrer_id = v_link.inviter_id);
  END IF;

  -- Already verified (an existing account, or verification raced the claim).
  IF v_status <> 'blocked' AND v_me.phone_verified IS TRUE THEN
    PERFORM public.fn_club_invite_mark_verified(v_uid);
  END IF;

  IF v_late THEN
    PERFORM public.fn_redeem_club_invite_code(v_link.club_id, v_uid, v_link.inviter_id::text);
  END IF;

  SELECT status INTO v_status FROM public.club_invite_attributions WHERE user_id = v_uid AND club_id = v_link.club_id;

  -- The claim may arrive after automatic membership. A completed attribution
  -- alone does not prove that its joined notification was ever recorded.
  PERFORM public.fn_club_invite_emit_joined(v_link.club_id,v_uid);

  -- A friend who verified and opened the app before this claim landed has
  -- nothing left to do, so the claim is the event that completes the referral.
  PERFORM smarter_private.midway_referral_settle_friend(v_uid);

  RETURN jsonb_build_object(
    'success', true,
    'status', v_status,
    'fresh_signup', v_fresh,
    'club', jsonb_build_object('id', v_club.id, 'club_id', v_club.club_id, 'slug', v_club.slug, 'name', v_club.name),
    'join_path', public.fn_club_invite_join_path(v_link.club_id, v_link.inviter_id, v_code)
  );
END $function$;

-- Same contract as before (NULL reads, an id claims), now through the shared
-- verdict and the shared payment.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_referral(p_club_id uuid, p_attribution_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET lock_timeout TO '3s'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_status jsonb;
  v_result text;
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  IF p_attribution_id IS NULL THEN
    v_status := public.fn_ca_promo_referral_status(p_club_id);
    RETURN jsonb_build_object('offered', v_status -> 'offered', 'amount', v_status -> 'amount')
      || CASE WHEN v_status ->> 'claim' IS NOT NULL
              THEN jsonb_build_object('claim', v_status ->> 'claim') ELSE '{}'::jsonb END;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.club_invite_attributions a
                  WHERE a.id = p_attribution_id AND a.inviter_id = v_actor AND a.club_id = p_club_id) THEN
    RETURN jsonb_build_object('offered', false, 'paid', false);
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.attribution_id = p_attribution_id) THEN
    RETURN jsonb_build_object('offered', true, 'paid', true, 'replayed', true);
  END IF;
  v_result := smarter_private.midway_referral_try(p_attribution_id);
  -- 'already_paid': the friend's own event landed while this call waited.
  IF v_result IN ('paid', 'already_paid') THEN
    RETURN jsonb_build_object('offered', true, 'paid', true, 'replayed', v_result = 'already_paid',
      'amount', (SELECT r.amount FROM smarter_private.midway_referral_receipts r WHERE r.attribution_id = p_attribution_id));
  END IF;
  RETURN jsonb_build_object('offered', true, 'paid', false, 'reason', v_result);
END
$fn$;

CREATE FUNCTION public.fn_ca_promo_referral_status(p_club_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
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
    'offered', v_closed IS NULL OR v_closed = 'monthly_limit',
    'closed', v_closed,
    'amount', v_set.amount,
    'play_through', v_multiplier,
    'monthly_limit', v_set.inviter_monthly_limit,
    'paid_this_month', (SELECT count(*) FROM smarter_private.midway_referral_receipts r
                         WHERE r.inviter_id = v_actor AND r.paid_at >= date_trunc('month', now(), 'America/Chicago')),
    'claim', v_claim,
    'friends', v_friends);
END
$fn$;

-- ONE READ behind the lobby count and the promotions page. Each part fails
-- alone and names itself, so one closed wheel cannot blank the rest.
CREATE FUNCTION public.fn_club_promo_ready(p_club_id uuid)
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

CREATE FUNCTION public.fn_club_promo_offer_tap(p_club_id uuid, p_offer text)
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
END
$fn$;

-- Owner controls. NULL reads; an object changes only the keys it names.
CREATE FUNCTION public.fn_ca_promo_referral_owner(p_changes jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_old smarter_private.midway_referral_campaign%ROWTYPE;
  v_new smarter_private.midway_referral_campaign%ROWTYPE;
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_union AND u.owner_id = v_actor) THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;
  IF p_changes IS NOT NULL THEN
    IF jsonb_typeof(p_changes) <> 'object'
       OR p_changes - ARRAY['enabled', 'amount', 'weekly_budget', 'inviter_monthly_limit'] <> '{}'::jsonb THEN
      RAISE EXCEPTION 'Unknown Referral Setting' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO STRICT v_old FROM smarter_private.midway_referral_campaign c WHERE c.singleton FOR UPDATE;
    UPDATE smarter_private.midway_referral_campaign c SET
      enabled = COALESCE((p_changes ->> 'enabled')::boolean, c.enabled),
      amount = COALESCE((p_changes ->> 'amount')::numeric, c.amount),
      weekly_budget = COALESCE((p_changes ->> 'weekly_budget')::numeric, c.weekly_budget),
      inviter_monthly_limit = COALESCE((p_changes ->> 'inviter_monthly_limit')::integer, c.inviter_monthly_limit),
      updated_at = clock_timestamp(), updated_by = v_actor
     WHERE c.singleton RETURNING * INTO v_new;
    INSERT INTO smarter_private.midway_referral_settings_log(changed_by, before, after)
    VALUES (v_actor, to_jsonb(v_old), to_jsonb(v_new));
  END IF;
  SELECT * INTO STRICT v_new FROM smarter_private.midway_referral_campaign c WHERE c.singleton;
  RETURN jsonb_build_object('allowed', true,
    'enabled', v_new.enabled, 'amount', v_new.amount, 'weekly_budget', v_new.weekly_budget,
    'inviter_monthly_limit', v_new.inviter_monthly_limit,
    'wallet', (SELECT round(w.promo_wallet, 2) FROM public.union_wallets w WHERE w.union_id = v_union),
    'paid_this_week', (SELECT COALESCE(sum(r.amount), 0) FROM smarter_private.midway_referral_receipts r
                        WHERE r.paid_at >= date_trunc('week', now(), 'America/Chicago')),
    'referrals_paid', (SELECT count(*) FROM smarter_private.midway_referral_receipts),
    'chips_paid', (SELECT COALESCE(sum(r.amount), 0) FROM smarter_private.midway_referral_receipts r),
    'offers', (SELECT COALESCE(jsonb_agg(o ORDER BY o.players DESC, o.offer), '[]'::jsonb) FROM (
                 SELECT t.offer, count(DISTINCT t.user_id) AS players, sum(t.taps) AS taps
                   FROM smarter_private.club_promo_offer_taps t
                   JOIN public.union_clubs uc ON uc.club_id = t.club_id AND uc.union_id = v_union
                  WHERE t.day > (now() AT TIME ZONE 'America/Chicago')::date - 30 GROUP BY t.offer) o));
END
$fn$;

REVOKE ALL ON FUNCTION smarter_private.midway_referral_verdict(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_closed(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_pay(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_try(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_settle_friend(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_on_verified() FROM PUBLIC, anon, authenticated, service_role;
-- The two replaced bodies keep the grants they had.
REVOKE ALL ON FUNCTION public.ca_record_device_sighting(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_record_device_sighting(text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_club_invite_claim(text, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_invite_claim(text, text, timestamptz) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_referral(uuid, uuid), public.fn_ca_promo_referral_status(uuid),
  public.fn_club_promo_ready(uuid), public.fn_club_promo_offer_tap(uuid, text),
  public.fn_ca_promo_referral_owner(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_referral(uuid, uuid), public.fn_ca_promo_referral_status(uuid),
  public.fn_club_promo_ready(uuid), public.fn_club_promo_offer_tap(uuid, text),
  public.fn_ca_promo_referral_owner(jsonb) TO authenticated;

-- @probe-for: smarter_private.midway_referral_verdict
DO $probe$
BEGIN
  -- Real invites reach the whole decision; every one must get a state.
  PERFORM x.state FROM (SELECT a.id FROM public.club_invite_attributions a ORDER BY a.claimed_at DESC LIMIT 10) r
    CROSS JOIN LATERAL smarter_private.midway_referral_verdict(r.id) x WHERE x.state IS NULL;
  IF FOUND THEN RAISE EXCEPTION 'A Referral Has No Verdict'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.midway_referral_pay
DO $probe$
BEGIN
  IF smarter_private.midway_referral_pay(gen_random_uuid()) <> 'not_counted' THEN RAISE EXCEPTION 'An Unknown Referral Was Payable'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.midway_referral_try
DO $probe$
BEGIN
  IF smarter_private.midway_referral_try(gen_random_uuid()) <> 'not_counted' THEN RAISE EXCEPTION 'An Unknown Referral Was Tried'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_invite_claim
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_club_invite_claim('ABCDEFG', NULL, NULL);
    RAISE EXCEPTION 'Signed Out Claim Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Authentication required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.midway_referral_settle_friend
DO $probe$
BEGIN
  PERFORM smarter_private.midway_referral_settle_friend(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.ca_record_device_sighting
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  PERFORM public.ca_record_device_sighting(gen_random_uuid()::text);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_referral
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_ca_promo_referral(gen_random_uuid(), NULL);
    RAISE EXCEPTION 'Signed Out Read Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_referral_status
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_ca_promo_referral_status(gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Read Succeeded';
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
    RAISE EXCEPTION 'Signed Out Read Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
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

-- @probe-for: public.fn_ca_promo_referral_owner
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_ca_promo_referral_owner(NULL);
    RAISE EXCEPTION 'Signed Out Read Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
