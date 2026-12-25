-- AN UNVERIFIED REFERRAL NOTICE REACHES PLAYER REFERRERS ONLY (2026-12-24).
--
-- Owner rule, 2026-12-24 14:19 Chicago, about "Your Referral Bonus Is Waiting":
-- "NO OWNER, CO OWNER, ADMIN, SUPER AGENT, OR AGENT OR SUB AGENT SHOULD GET
-- THIS NOTIFICATION. THIS SHOULD GO TO PLAYER REFERRALS ONLY."
--
-- What was true. A second sender says the same thing in other words: "<Player>
-- Hasn't Verified Their Phone Number Yet ... To Unlock Referral Rakeback And The
-- 10-Chip Bonus". Since 20261224161734 those notices are really delivered, and
-- only the owner of that one club is left out. A co-owner, an admin and every
-- agent would get them, for two rewards none of them can earn.
--
-- Fix. The one function every such notice goes through asks the question
-- 20261224202433 asks: is this person nothing but a player. The hourly run asks
-- it too, so people who are never told do not use up its limit every hour.
--
-- It changes no payment, no referral and no notice already sent.
--
-- @replaces-md5: smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text)=209fd4a5f41ea3b432354e4f4a9c3e8a
-- @replaces-md5: smarter_private.notify_unverified_referrals_batch(integer,uuid)=95d2b28a54785bee385b84e55397aff4
-- @probe-exempt: smarter_private.notify_unverified_referrals_batch Sends notices; executed in scripts/ci/test-owners-earn-no-referral-rake.py.
-- @live-proof: position('REFERRAL_NOTICES_ARE_FOR_PLAYERS_20261224' in pg_get_functiondef('smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- Refuse to overwrite a body this file was not written against.
DO $pre$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text)'::regprocedure)) IS DISTINCT FROM '209fd4a5f41ea3b432354e4f4a9c3e8a'
     OR md5(pg_get_functiondef('smarter_private.notify_unverified_referrals_batch(integer,uuid)'::regprocedure)) IS DISTINCT FROM '95d2b28a54785bee385b84e55397aff4' THEN
    RAISE EXCEPTION 'a referral notice function changed since this was written; re-read it first';
  END IF;
  IF to_regprocedure('smarter_private.referral_notice_is_for_player(uuid)') IS NULL THEN
    RAISE EXCEPTION 'install 20261224202433 first';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION smarter_private.notify_upline_verification_status(p_club_id uuid, p_upline_id uuid, p_downline_id uuid, p_notice_kind text, p_source text DEFAULT 'club_referral_rake'::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_inserted    integer := 0;
  v_player_name text;
  v_title       text;
  v_body        text;
  v_type        text;
BEGIN
  IF p_club_id IS NULL OR p_upline_id IS NULL OR p_downline_id IS NULL OR p_upline_id = p_downline_id THEN
    RETURN false;
  END IF;

  IF p_notice_kind NOT IN ('phone_unverified', 'email_unverified', 'verified_unlock') THEN
    RETURN false;
  END IF;

  -- OWNERS_EARN_NO_REFERRAL_RAKE_20261224 (Dan): the owner of a club is the
  -- house. The house never pays itself a referral share of its own rake.
  IF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = p_upline_id) THEN
    RETURN false;
  END IF;

  -- REFERRAL_NOTICES_ARE_FOR_PLAYERS_20261224 (Dan): no owner, co-owner, admin
  -- or agent of any level is told about a referral bonus.
  IF NOT smarter_private.referral_notice_is_for_player(p_upline_id) THEN
    RETURN false;
  END IF;

  INSERT INTO public.club_referral_verification_notices (
    club_id, upline_id, downline_id, notice_kind, source, notified_at
  ) VALUES (
    p_club_id, p_upline_id, p_downline_id, p_notice_kind, COALESCE(NULLIF(btrim(p_source), ''), 'club_referral_rake'), now()
  )
  ON CONFLICT (club_id, upline_id, downline_id, notice_kind) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 0 THEN
    RETURN false;
  END IF;

  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Your Referred Player')
    INTO v_player_name
    FROM public.profiles p
   WHERE p.id = p_downline_id;

  IF p_notice_kind = 'phone_unverified' THEN
    v_type  := 'referral_phone_unverified';
    v_title := COALESCE(v_player_name, 'Your Referred Player') || ' Hasn''t Verified Their Phone Number Yet';
    v_body  := COALESCE(v_player_name, 'Your Referred Player')
      || ' Hasn''t Verified Their Phone Number Yet. Have Them Verify Their Email And Phone Number To Unlock Referral Rakeback And The 10-Chip Bonus.';
  ELSIF p_notice_kind = 'email_unverified' THEN
    v_type  := 'referral_email_unverified';
    v_title := COALESCE(v_player_name, 'Your Referred Player') || ' Hasn''t Verified Their Email Yet';
    v_body  := COALESCE(v_player_name, 'Your Referred Player')
      || ' Has Verified Their Phone Number, But Still Needs To Verify Their Email To Unlock Referral Rakeback And The 10-Chip Bonus.';
  ELSE
    v_type  := 'referral_verified_unlocked';
    v_title := COALESCE(v_player_name, 'Your Referred Player') || ' Is Fully Verified';
    v_body  := COALESCE(v_player_name, 'Your Referred Player')
      || ' Verified Both Email And Phone! Any Held Referral Rakeback Is Now Unlocked For Claim Or Monday Auto-Payout.';
  END IF;

  PERFORM public.fn_raise_notification(
    p_upline_id,
    v_type,
    v_title,
    v_body,
    '/hub/club-arena/clubs/' || p_club_id::text || '/promotions',
    jsonb_build_object(
      'club_id', p_club_id,
      'downline_id', p_downline_id,
      'notice_kind', p_notice_kind,
      'source', p_source
    )
  );

  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.notify_unverified_referrals_batch(p_limit integer DEFAULT 250, p_club_filter uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row   record;
  v_sent  integer := 0;
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 250), 1000));
BEGIN
  FOR v_row IN
    WITH candidates AS (
      -- Club referral attachments (20% rakeback)
      SELECT cm.club_id, cm.invited_by AS upline_id, cm.user_id AS downline_id, 'club_referral_rake'::text AS src
        FROM public.club_members cm
       WHERE cm.invited_by IS NOT NULL
         AND cm.invited_by <> cm.user_id
         -- OWNERS_EARN_NO_REFERRAL_RAKE_20261224: nothing of theirs waits on a referral.
         AND NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = cm.club_id AND c.owner_id = cm.invited_by)
         AND smarter_private.referral_notice_is_for_player(cm.invited_by)
         AND (p_club_filter IS NULL OR cm.club_id = p_club_filter)
      UNION
      -- 10-chip Midway referral attributions
      SELECT ra.club_id, ra.inviter_id AS upline_id, ra.user_id AS downline_id, 'midway_10_chip_bonus'::text AS src
        FROM public.club_invite_attributions ra
       WHERE ra.club_id IS NOT NULL
         AND ra.inviter_id IS NOT NULL
         AND ra.inviter_id <> ra.user_id
         AND NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = ra.club_id AND c.owner_id = ra.inviter_id)
         AND smarter_private.referral_notice_is_for_player(ra.inviter_id)
         AND (p_club_filter IS NULL OR ra.club_id = p_club_filter)
    ),
    evaluated AS (
      SELECT c.club_id, c.upline_id, c.downline_id, c.src,
             v.phone_verified, v.email_verified, v.fully_verified
        FROM candidates c
        CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(c.downline_id) v
    )
    SELECT e.club_id, e.upline_id, e.downline_id, e.src,
           CASE
             WHEN NOT e.phone_verified THEN 'phone_unverified'
             WHEN NOT e.email_verified THEN 'email_unverified'
             ELSE 'verified_unlock'
           END AS notice_kind
      FROM evaluated e
     WHERE (
       -- Send phone_unverified or email_unverified if not yet sent
       (NOT e.fully_verified AND NOT EXISTS (
         SELECT 1 FROM public.club_referral_verification_notices n
          WHERE n.club_id = e.club_id AND n.upline_id = e.upline_id
            AND n.downline_id = e.downline_id
            AND n.notice_kind = CASE WHEN NOT e.phone_verified THEN 'phone_unverified' ELSE 'email_unverified' END
       ))
       OR
       -- Send verified_unlock ONLY if we previously warned the upline about unverified phone/email
       (e.fully_verified AND EXISTS (
         SELECT 1 FROM public.club_referral_verification_notices n
          WHERE n.club_id = e.club_id AND n.upline_id = e.upline_id
            AND n.downline_id = e.downline_id
            AND n.notice_kind IN ('phone_unverified', 'email_unverified')
       ) AND NOT EXISTS (
         SELECT 1 FROM public.club_referral_verification_notices n2
          WHERE n2.club_id = e.club_id AND n2.upline_id = e.upline_id
            AND n2.downline_id = e.downline_id
            AND n2.notice_kind = 'verified_unlock'
       ))
     )
     LIMIT v_limit
  LOOP
    IF smarter_private.notify_upline_verification_status(
      v_row.club_id, v_row.upline_id, v_row.downline_id, v_row.notice_kind, v_row.src
    ) THEN
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  RETURN v_sent;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.notify_unverified_referrals_batch(integer,uuid) FROM PUBLIC, anon, authenticated;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.notify_upline_verification_status(uuid,uuid,uuid,text,text)', 'cee87633c058e77bcb6ceac0644151ae'),
    ('smarter_private.notify_unverified_referrals_batch(integer,uuid)', '49ced3e5a4297467a841011477da37a4')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'referral-notices-players-only-20261224: post-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $postimage$;

-- @probe-for: smarter_private.notify_upline_verification_status
DO $probe$
DECLARE
  n constant uuid := '00000000-0000-4000-8000-00000000dead';
  v_staff uuid;
BEGIN
  SELECT m.user_id INTO v_staff FROM public.club_members m
   WHERE m.role IN ('super_agent', 'agent') AND m.status = 'active' LIMIT 1;
  IF v_staff IS NOT NULL AND smarter_private.notify_upline_verification_status(n, v_staff, n, 'phone_unverified', 'probe') THEN
    RAISE EXCEPTION 'an agent was told about a referral bonus';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
