-- REFERRAL VERIFICATION NOTICES WAIT FOR MORNING (2026-12-26).
--
-- pg_cron runs this at :37 of every hour, and each notice also rings the phone. One rang
-- at 3:37 AM on December 25. World Hub's gate cannot reach it, because the notice is
-- raised inside the database. Same hours as every other promotion, in the list it reads.
-- Nobody is marked while they wait, so the first run after 9 tells them. A payout never
-- waits for this: it only sends notices.
--
-- Built on 20261224224733. ROLLBACK (a new migration): the body in that file.
-- @replaces-md5: smarter_private.notify_unverified_referrals_batch(integer,uuid)=a707d749311b511c9ba7879132d4fbfa
-- @probe-exempt: smarter_private.notify_unverified_referrals_batch Sends notices; executed in scripts/ci/test-owners-earn-no-referral-rake.py.
-- @live-proof: position('NIGHT_HOURS_20261226' in pg_get_functiondef('smarter_private.notify_unverified_referrals_batch(integer,uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'smarter_private.notify_unverified_referrals_batch(integer,uuid)'::regprocedure, 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.notify_unverified_referrals_batch(integer,uuid)'::regprocedure)) IS DISTINCT FROM 'a707d749311b511c9ba7879132d4fbfa' THEN
    RAISE EXCEPTION 'referral-notices-wait-for-morning: the installed body changed since it was read';
  END IF;
END $pin$;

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
     -- NIGHT_HOURS_20261226: 9 AM to 8 PM Chicago. Nobody is marked, so the first run after 9 finds them.
     WHERE extract(hour FROM now() AT TIME ZONE 'America/Chicago') BETWEEN 9 AND 19
       AND (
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
BEGIN
  IF md5(pg_get_functiondef('smarter_private.notify_unverified_referrals_batch(integer,uuid)'::regprocedure)) IS DISTINCT FROM '6cc5571f64272e2c15bdaca8f8ca12d5' THEN
    RAISE EXCEPTION 'referral-notices-wait-for-morning: post-image drift: got %',
      md5(pg_get_functiondef('smarter_private.notify_unverified_referrals_batch(integer,uuid)'::regprocedure));
  END IF;
END $postimage$;
COMMIT;
