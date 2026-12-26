-- REFERRAL NOTICES KEEP THE DAY HOURS.
--
-- The hourly job that tells a player "Your Friend Hasn't Verified Their Phone Number Yet" ran
-- at every hour, and the database sends each notice to the phone: one rang at 3:37 AM on
-- December 25, 2026. Every other notice of the kind already waits for 9 AM to 8 PM Central. This
-- one lived in the database, where the laws that watch the World Hub senders could not see it.
--
-- The Monday rakeback run also calls it, at 4 AM. It still settles every referral then; only
-- the notices wait for the 9:37 run. No chips move in this file.
--
-- @replaces-md5: smarter_private.notify_unverified_referrals_batch(integer,uuid)=e6286b22bc0b4356b904eaffcaa311ee
-- @live-proof: position('REFERRAL_NOTICES_KEEP_THE_DAY_20261226' in pg_get_functiondef('smarter_private.notify_unverified_referrals_batch(integer,uuid)'::regprocedure)) > 0
-- @probe-exempt: smarter_private.notify_unverified_referrals_batch sends notices; tests/referral-notices-keep-the-day.law.test.ts plays it

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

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
  -- REFERRAL_NOTICES_KEEP_THE_DAY_20261226: 9 AM to 8 PM Central, the hours every other notice
  -- keeps. Nothing is written for a player who waits, so the first run after 9 finds them.
  IF extract(hour FROM now() AT TIME ZONE 'America/Chicago') NOT BETWEEN 9 AND 19 THEN
    RETURN 0;
  END IF;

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
       -- invited_by has no foreign key: a deleted upline can be told nothing.
       WHERE EXISTS (SELECT 1 FROM public.profiles up WHERE up.id = c.upline_id)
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

COMMIT;
