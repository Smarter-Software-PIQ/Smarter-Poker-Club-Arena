-- REFERRAL AND EXPIRY NOTICES WAIT FOR MORNING (2026-12-26).
--
-- Both are raised by a job inside the database, where World Hub's 9 AM to 8 PM gate cannot
-- reach them, and each one also rings the phone.
--   1. "A friend still has to verify" runs at :37 of every hour: one rang at 3:37 AM on
--      December 25.
--   2. "Promo Chips Expiring" runs with the quarter-hour expiry job: phones rang at 5:50
--      and 7:50 AM the same day.
-- Same hours as every other promotion. Nobody is marked while they wait, so the first run
-- after 9 tells them. No chips move, and nothing that pays or expires a promo waits.
--
-- Built on 20261224224733 and 20261226023818. ROLLBACK (a new migration): those bodies.
-- @replaces-md5: public.fn_ca_promo_send_expiry_reminders(integer)=2c6d62e293b9ad4842b56e938a58c247
-- @probe-exempt: public.fn_ca_promo_send_expiry_reminders writes real notices; tests/promo-notices-match-the-cashier.law.test.ts plays it
-- @replaces-md5: smarter_private.notify_unverified_referrals_batch(integer,uuid)=a707d749311b511c9ba7879132d4fbfa
-- @probe-exempt: smarter_private.notify_unverified_referrals_batch Sends notices; executed in scripts/ci/test-owners-earn-no-referral-rake.py.
-- @live-proof: position('NIGHT_HOURS_20261226' in pg_get_functiondef('smarter_private.notify_unverified_referrals_batch(integer,uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'smarter_private.notify_unverified_referrals_batch(integer,uuid)'::regprocedure, 'EXECUTE') AND position('NIGHT_HOURS_20261226' in pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.notify_unverified_referrals_batch(integer,uuid)'::regprocedure)) IS DISTINCT FROM 'a707d749311b511c9ba7879132d4fbfa' THEN
    RAISE EXCEPTION 'notices-wait-for-morning: the installed body changed since it was read';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) IS DISTINCT FROM '2c6d62e293b9ad4842b56e938a58c247' THEN
    RAISE EXCEPTION 'notices-wait-for-morning: the installed expiry body changed since it was read';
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

CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_expiry_reminders(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_EXPIRY_48H_PUSH_20261225 / PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222
  -- ONE_WARNING_A_DAY_20261226: one warning a day for a player in a club, for everything
  -- that ends in that time and in the day after it. Plinko balls need no rule of their own.
  v_now      timestamptz := clock_timestamp();
  v_sent     integer := 0;
  v_limit    integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 100);
  v_id       uuid;
  v_grants   uuid[];
  v_amount   numeric;
  v_first    timestamptz;
  v_grant    uuid;
  v_target   numeric;
  v_span     interval;
  v_words    text;
  r          record;
BEGIN
  -- NIGHT_HOURS_20261226: 9 AM to 8 PM Chicago. The last 24 hours of every promo hold
  -- eleven of those hours, so nobody's chips end without the warning.
  IF extract(hour FROM v_now AT TIME ZONE 'America/Chicago') NOT BETWEEN 9 AND 19 THEN RETURN 0; END IF;
  FOR r IN
    WITH open_now AS (
      SELECT g.id, g.club_id, g.user_id, g.expires_at,
             CASE WHEN g.expires_at <= v_now + interval '24 hours' THEN '24h'
                  WHEN g.expires_at <= v_now + interval '48 hours' THEN '48h' ELSE '7d' END AS kind
        FROM public.ca_promo_play_through_grants g
        JOIN public.profiles p ON p.id = g.user_id
       WHERE g.closed_at IS NULL AND g.remaining > 0
         AND g.expires_at > v_now AND g.expires_at <= v_now + interval '7 days'
         AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false
    )
    SELECT o.club_id, o.user_id,
           (array_agg(o.kind ORDER BY o.expires_at))[1] AS kind
      FROM open_now o
     WHERE CASE WHEN o.kind = '48h'
                THEN NOT EXISTS (SELECT 1 FROM public.promo_notice_expiry_48h q WHERE q.grant_id = o.id)
                ELSE NOT EXISTS (SELECT 1 FROM public.ca_promo_expiry_reminders q
                                  WHERE q.grant_id = o.id AND q.window_kind = o.kind) END
     GROUP BY o.club_id, o.user_id
     ORDER BY min(o.expires_at), o.user_id
     LIMIT v_limit
  LOOP
    -- One run at a time for this player, and never two warnings inside 20 hours.
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-expiry:' || r.club_id || ':' || r.user_id, 0));
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = r.club_id AND g.user_id = r.user_id
         AND (EXISTS (SELECT 1 FROM public.ca_promo_expiry_reminders q WHERE q.grant_id = g.id
                        AND q.notification_id IS NOT NULL AND q.sent_at > v_now - interval '20 hours')
           OR EXISTS (SELECT 1 FROM public.promo_notice_expiry_48h q WHERE q.grant_id = g.id
                        AND q.notification_id IS NOT NULL AND q.sent_at > v_now - interval '20 hours')));
    v_span := CASE r.kind WHEN '24h' THEN interval '24 hours' WHEN '48h' THEN interval '48 hours' ELSE interval '7 days' END;
    SELECT array_agg(g.id ORDER BY g.expires_at, g.id), sum(g.remaining), min(g.expires_at),
           (array_agg(g.id ORDER BY g.expires_at, g.id))[1], sum(g.fee_target)
      INTO v_grants, v_amount, v_first, v_grant, v_target
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = r.club_id AND g.user_id = r.user_id AND g.closed_at IS NULL AND g.remaining > 0
       AND g.expires_at > v_now AND g.expires_at <= v_now + v_span + interval '1 day';
    -- Under one chip is not worth a push. The wallet still shows it.
    CONTINUE WHEN COALESCE(v_amount, 0) < 1;

    v_id := gen_random_uuid();
    IF r.kind = '48h' THEN
      INSERT INTO public.promo_notice_expiry_48h (grant_id, notification_id)
      SELECT x.id, CASE WHEN x.id = v_grant THEN v_id END FROM unnest(v_grants) x(id)
      ON CONFLICT (grant_id) DO UPDATE SET notification_id = COALESCE(promo_notice_expiry_48h.notification_id, EXCLUDED.notification_id),
        sent_at = clock_timestamp();
    ELSE
      INSERT INTO public.ca_promo_expiry_reminders (grant_id, window_kind, notification_id)
      SELECT x.id, r.kind, CASE WHEN x.id = v_grant THEN v_id END FROM unnest(v_grants) x(id)
      ON CONFLICT (grant_id, window_kind) DO UPDATE SET notification_id = COALESCE(ca_promo_expiry_reminders.notification_id, EXCLUDED.notification_id),
        sent_at = clock_timestamp();
    END IF;

    v_words := CASE r.kind WHEN '24h' THEN '24 Hours' WHEN '48h' THEN '48 Hours' ELSE '7 Days' END;
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (v_id, r.user_id, 'promo_play_through', 'Promo Chips Expiring Within ' || v_words,
      regexp_replace(trim(to_char(v_amount, 'FM999999999999990.00')), '\.00$', '')
        || CASE WHEN cardinality(v_grants) > 1 THEN ' Free Chips Start To Expire Within ' ELSE ' Free Chips Expire Within ' END
        || v_words || '. Finish Paying The Fees To Keep Them.',
      '/hub/club-arena/wallet?club=' || r.club_id::text, '/hub/club-arena/wallet?club=' || r.club_id::text,
      jsonb_build_object('club_id', r.club_id, 'grant_id', v_grant, 'grants', cardinality(v_grants),
        'milestone', 'expiry_' || r.kind, 'principal', v_amount, 'fee_target', v_target, 'expires_at', v_first));
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_send_expiry_reminders(integer) FROM PUBLIC, anon, authenticated, service_role;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.notify_unverified_referrals_batch(integer,uuid)'::regprocedure)) IS DISTINCT FROM '6cc5571f64272e2c15bdaca8f8ca12d5' THEN
    RAISE EXCEPTION 'notices-wait-for-morning: post-image drift: got %',
      md5(pg_get_functiondef('smarter_private.notify_unverified_referrals_batch(integer,uuid)'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) IS DISTINCT FROM 'fa66b8a78f0f286cc9c835aeeef66c1e' THEN
    RAISE EXCEPTION 'notices-wait-for-morning: expiry post-image drift: got %',
      md5(pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure));
  END IF;
END $postimage$;
COMMIT;
