-- THE REFERRAL BONUS WAITING NOTICE IS FOR PLAYERS ONLY (2026-12-24).
--
-- Owner rule, 2026-12-24 14:19 Chicago: "I SHOULD NOT GET THESE NOTIFICATIONS,
-- AND NO OWNER, CO OWNER, ADMIN, SUPER AGENT, OR AGENT OR SUB AGENT SHOULD GET
-- THIS NOTIFICATION. THIS SHOULD GO TO PLAYER REFERRALS ONLY."
--
-- What was true. fn_send_referral_verification_reminders (20261223032411) sent
-- "Your Referral Bonus Is Waiting" to whoever referred the friend and never
-- asked what that person is. Read when written: 12 of the 18 sent went to the
-- owner account or to super agents.
--
-- Fix. The referrer's half is sent only to someone who is nothing but a player:
-- no staff or agent role in any club, and no club or union of their own. The
-- friend is still asked to verify, whoever referred them, and the once for ever
-- receipt is still kept, so nobody is told late if a role changes afterwards.
--
-- It changes no payment, no referral and no notice already sent.
-- @live-proof: SELECT pg_get_functiondef('public.fn_send_referral_verification_reminders(integer,timestamptz)'::regprocedure) LIKE '%referral_notice_is_for_player(r.referrer_id)%'
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- Refuse to overwrite a body this file was not written against.
DO $pre$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = 'public.fn_send_referral_verification_reminders(integer,timestamptz)'::regprocedure)
     IS DISTINCT FROM '95d934a9f38d37252ab38f42bd32cec0' THEN
    RAISE EXCEPTION 'the referral reminder changed since this was written; re-read it first';
  END IF;
END $pre$;

CREATE FUNCTION smarter_private.referral_notice_is_for_player(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
  SELECT NOT EXISTS (SELECT 1 FROM public.club_members m
           WHERE m.user_id = p_user_id AND m.status IN ('active', 'approved')
             AND COALESCE(m.role, 'player') NOT IN ('player', 'member'))
     AND NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.owner_id = p_user_id)
     AND NOT EXISTS (SELECT 1 FROM public.unions u WHERE u.owner_id = p_user_id)
$fn$;
REVOKE ALL ON FUNCTION smarter_private.referral_notice_is_for_player(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_send_referral_verification_reminders(
  p_limit integer DEFAULT 100, p_at timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_hour integer := extract(hour FROM p_at AT TIME ZONE 'America/Chicago');
  v_club constant text := '/hub/club-arena/clubs/a41434bb-8d0c-400a-8f0d-e8b3d65afed4/promotions';
  v_friends integer := 0;
  v_referrers integer := 0;
  r record;
BEGIN
  IF v_hour < 9 OR v_hour >= 23 THEN
    RETURN jsonb_build_object('waiting', 'daytime');
  END IF;

  FOR r IN
    WITH claimed AS (
      INSERT INTO smarter_private.referral_verification_reminders AS c (referee_id, step, referrer_id)
      SELECT x.referee_id, w.step, x.referrer_id
        FROM public.referrals x
        CROSS JOIN LATERAL (SELECT smarter_private.referral_waiting_on(x.referee_id) AS step) w
       WHERE x.status = 'pending' AND x.referrer_id <> x.referee_id
         AND x.created_at <= p_at - interval '15 minutes'
         AND w.step IN ('phone', 'email')
         AND NOT EXISTS (SELECT 1 FROM smarter_private.referral_verification_reminders d
                          WHERE d.referee_id = x.referee_id AND d.step = w.step)
         AND NOT EXISTS (SELECT 1 FROM public.club_invite_attributions a
                          WHERE a.user_id = x.referee_id AND a.inviter_id = x.referrer_id AND a.status = 'blocked')
         AND NOT public.fn_ca_is_fixture_account(x.referee_id)
       ORDER BY x.created_at, x.referee_id
       LIMIT greatest(1, least(COALESCE(p_limit, 100), 200))
      ON CONFLICT (referee_id, step) DO NOTHING
      RETURNING c.referee_id, c.step, c.referrer_id
    )
    SELECT c.referrer_id, c.step, array_agg(c.referee_id ORDER BY n.name, c.referee_id) AS ids,
           array_agg(n.name ORDER BY n.name, c.referee_id) AS names
      FROM claimed c
      CROSS JOIN LATERAL (SELECT COALESCE(public.fn_player_display_name(c.referee_id), 'Your Friend') AS name) n
     GROUP BY c.referrer_id, c.step
  LOOP
    INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
    SELECT f.id, 'bonus', 'Complete Your Verification',
           CASE r.step WHEN 'phone' THEN 'Complete Your Verification By Verifying Your Phone Number.'
                       ELSE 'Complete Your Verification By Verifying Your Email.' END,
           jsonb_build_object('source', 'referral_verification', 'step', r.step),
           CASE r.step WHEN 'phone' THEN '/hub/verify-phone' ELSE v_club END
      FROM unnest(r.ids) AS f(id)
      -- The phone step already asked this friend for the email (20261222012853).
     WHERE NOT (r.step = 'email' AND EXISTS (
             SELECT 1 FROM public.notifications o WHERE o.user_id = f.id AND o.type = 'bonus'
                AND o.data ->> 'source' = 'midway_referral_email'));
    v_friends := v_friends + cardinality(r.ids);

    -- Player referrals only (owner, 2026-12-24): the friend above is still asked,
    -- but an owner, co-owner, admin or agent of any level is never sent this.
    CONTINUE WHEN NOT smarter_private.referral_notice_is_for_player(r.referrer_id);
    INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
    VALUES (r.referrer_id, 'bonus', 'Your Referral Bonus Is Waiting',
      CASE WHEN cardinality(r.ids) = 1 THEN r.names[1] || ' Needs To Verify Their '
             || CASE r.step WHEN 'phone' THEN 'Phone Number' ELSE 'Email' END || ' Before You Get Your Bonus.'
           ELSE array_to_string(r.names[1:12], ', ')
             || CASE WHEN cardinality(r.ids) > 12 THEN ' And ' || (cardinality(r.ids) - 12)::text || ' More' ELSE '' END
             || ' Need To Verify Their '
             || CASE r.step WHEN 'phone' THEN 'Phone Numbers' ELSE 'Emails' END || ' Before You Get Your Bonuses.' END,
      jsonb_build_object('source', 'referral_verification_referrer', 'step', r.step, 'referee_ids', to_jsonb(r.ids)),
      v_club);
    v_referrers := v_referrers + 1;
  END LOOP;
  RETURN jsonb_build_object('friends', v_friends, 'referrers', v_referrers);
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_send_referral_verification_reminders(integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_send_referral_verification_reminders(integer, timestamptz) TO service_role;

-- Run once here for real and undo it.
-- @probe-for: smarter_private.referral_notice_is_for_player
-- @probe-for: public.fn_send_referral_verification_reminders
DO $probe$
DECLARE
  v_noon timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Chicago') + interval '36 hours') AT TIME ZONE 'America/Chicago';
BEGIN
  IF smarter_private.referral_notice_is_for_player(gen_random_uuid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'an account with no staff role was refused';
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_members m
              WHERE m.role IN ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent')
                AND m.status IN ('active', 'approved')
                AND smarter_private.referral_notice_is_for_player(m.user_id)) THEN
    RAISE EXCEPTION 'a staff or agent account reads as a player';
  END IF;
  PERFORM public.fn_send_referral_verification_reminders(200, v_noon);
  IF EXISTS (SELECT 1 FROM public.notifications n
              WHERE n.user_id IN (SELECT d.referrer_id FROM smarter_private.referral_verification_reminders d WHERE d.sent_at = now())
                AND n.created_at = now() AND n.data ->> 'source' = 'referral_verification_referrer'
                AND NOT smarter_private.referral_notice_is_for_player(n.user_id)) THEN
    RAISE EXCEPTION 'a staff or agent account was told about a referral bonus';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
