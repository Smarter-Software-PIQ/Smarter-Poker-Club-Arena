-- AN UNVERIFIED FRIEND AND THEIR REFERRER ARE TOLD TO VERIFY (2026-12-22).
--
-- Dan, 2026-12-22 21:15 Chicago: "referrals don't pay until the email and phone
-- number are verified ... if a referral has not yet verified their number, the
-- person they referred and the player that needs to verify there number should
-- receive push notifications, saying complete your verification by verifying
-- your phone number, and the upline agent should be one that says, xyz player
-- needs to verify there phone number before you get your bonus."
--
-- The pay rule is already that (referral_waiting_on, 20261222202526) and is not
-- touched here. What was missing is that nobody was told: read when written,
-- 14 referrals wait, 12 on the phone and 2 on the email, the oldest since
-- October 22, and not one of those friends ever had a notice about it.
--
-- One function, called by the hourly signup-welcome-back job that already sends
-- the other signup notices (no new schedule). For each pending referral at least
-- 15 minutes old that waits on the phone, or then on the email, it tells the
-- friend and the referrer once. The receipt table makes it once for ever per
-- friend and step; the receipt and both notices commit together or not at all.
-- A referrer with several friends waiting gets one notice naming them, not one
-- buzz each. From 9 AM to 11 PM Central only: these go to phones.
--
-- This is separate from the retired signup and verified club invite notices
-- (Dan, 2026-12-02), which stay retired: those announced progress to the
-- inviter; this asks for the step a bonus is waiting for.
--
-- It moves no diamonds and no chips and never decides whether anything pays.
-- @live-proof: to_regprocedure('public.fn_send_referral_verification_reminders(integer,timestamptz)') IS NOT NULL
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE smarter_private.referral_verification_reminders (
  referee_id uuid NOT NULL,
  step text NOT NULL CHECK (step IN ('phone', 'email')),
  referrer_id uuid NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (referee_id, step)
);
ALTER TABLE smarter_private.referral_verification_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.referral_verification_reminders FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.fn_send_referral_verification_reminders(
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

-- Run once here for real and undo it: every notice trigger is exercised, a
-- second call must find nothing left, and nothing may be paid.
-- @probe-for: public.fn_send_referral_verification_reminders
DO $probe$
DECLARE
  v_noon timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Chicago') + interval '36 hours') AT TIME ZONE 'America/Chicago';
  v_first jsonb; v_again jsonb; v_credits bigint; v_done bigint;
BEGIN
  SELECT count(*) INTO v_credits FROM public.diamond_transactions t WHERE t.created_at = now();
  SELECT count(*) INTO v_done FROM public.referrals WHERE status = 'completed';
  v_first := public.fn_send_referral_verification_reminders(200, v_noon);
  v_again := public.fn_send_referral_verification_reminders(200, v_noon);
  IF (v_first ->> 'friends') IS NULL OR (v_first ->> 'friends')::integer > 150 THEN
    RAISE EXCEPTION 'unexpected first run: %', v_first;
  END IF;
  IF (v_again ->> 'friends')::integer <> 0 OR (v_again ->> 'referrers')::integer <> 0 THEN
    RAISE EXCEPTION 'a second run told somebody twice: %', v_again;
  END IF;
  IF v_credits <> (SELECT count(*) FROM public.diamond_transactions t WHERE t.created_at = now())
     OR v_done <> (SELECT count(*) FROM public.referrals WHERE status = 'completed') THEN
    RAISE EXCEPTION 'a reminder paid somebody';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
