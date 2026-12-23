-- 20261223210607_owner_push_alert_on_four_verified_referrals.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- OWNER BELL + PUSH ALERT WHEN A PLAYER REACHES 4 VERIFIED REFERRALS
-- AND REPAIR OF SILENTLY DROPPED AGENT UPGRADE REQUEST NOTIFICATIONS.
--
-- OWNER ORDER (Dan, 2026-12-23 15:02 America/Chicago):
--   "I need to get an alert or push notification when a player hits 4
--    referrals so i can reach out, make sure thats set up."
--
-- ROOT CAUSES FIXED:
--   1. fn_club_invite_notify was restricted in 20261202221439 to silently
--      return on every notification type except 'club_invite_joined'. Because
--      fn_request_club_agent_from_referrals and
--      fn_review_club_referral_agent_request still called fn_club_invite_notify
--      for 'agent_upgrade_request', 'agent_upgrade_approved', and
--      'agent_upgrade_declined', those notifications (and their push_outbox
--      mirrors) were silently dropped.
--   2. No trigger existed to notify the club owner the moment a player reaches
--      4 verified referrals (email + phone verified, non-shared phone, not yet
--      an active agent), before or without clicking "Request 40% Agent".
--
-- WHAT THIS DOES:
--   1. Creates public.club_referral_milestone_alerts (PK club_id, referrer_id,
--      milestone_count) with RLS enabled and service_role-only grants so each
--      (club_id, referrer_id, 4) milestone alerts the club owner exactly once.
--   2. Creates smarter_private.notify_owner_on_referral_milestone(uuid, uuid)
--      which counts verified referrals with the exact canonical predicate used
--      by fn_request_club_agent_from_referrals, claims milestone 4 atomically,
--      and inserts directly into public.notifications with type
--      'referral_agent_goal_reached' (which trg_mirror_notification_to_push_outbox
--      automatically mirrors into public.push_outbox for Web Push delivery).
--   3. Adds AFTER triggers on public.club_members (declared in
--      public.ca_declared_money_triggers) and public.profiles so reaching 4
--      verified referrals alerts the club owner regardless of whether join or
--      verification happens last.
--   4. Updates fn_request_club_agent_from_referrals and
--      fn_review_club_referral_agent_request to insert directly into
--      public.notifications instead of calling fn_club_invite_notify.
--   5. Maps 'referral_agent_goal_reached', 'agent_upgrade_request',
--      'agent_upgrade_approved', and 'agent_upgrade_declined' to
--      'club_announcement' in public.fn_notification_type_pref_key.
--
-- LOCKS: brief SHARE ROW EXCLUSIVE on club_members and profiles to attach
-- AFTER triggers (window-gated). MONEY: none moved.
-- ROLLBACK: drop the two triggers and milestone table, and restore the three
-- prior function bodies.
--
-- @replaces-md5: public.fn_request_club_agent_from_referrals(uuid)=0ae03b4f537733909c1a63c7549bf7a0
-- @replaces-md5: public.fn_review_club_referral_agent_request(uuid,text,text)=4d2523668ef284cdcdbdae589209aaac
-- @replaces-md5: public.fn_notification_type_pref_key(text)=bb5c234c8f1e3cb0fa8a2e551c7d74e5
-- @probe-exempt: public.fn_trg_club_member_referral_milestone_alert Trigger function (RETURNS trigger) cannot be invoked directly outside a trigger; verified by DO $verify$ and live-proof.
-- @probe-exempt: public.fn_trg_profile_referral_milestone_alert Trigger function (RETURNS trigger) cannot be invoked directly outside a trigger; verified by DO $verify$ and live-proof.
-- @live-proof: to_regclass('public.club_referral_milestone_alerts') IS NOT NULL AND public.fn_notification_type_pref_key('referral_agent_goal_reached') = 'club_announcement' AND public.fn_notification_type_pref_key('agent_upgrade_request') = 'club_announcement'
-- @live-proof: position('fn_club_invite_notify' in pg_get_functiondef('public.fn_request_club_agent_from_referrals(uuid)'::regprocedure)) = 0 AND position('fn_club_invite_notify' in pg_get_functiondef('public.fn_review_club_referral_agent_request(uuid,text,text)'::regprocedure)) = 0
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_club_member_referral_milestone_alert' AND NOT tgisinternal) AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_profile_referral_milestone_alert' AND NOT tgisinternal) AND EXISTS (SELECT 1 FROM public.ca_declared_money_triggers WHERE table_name = 'club_members' AND trigger_name = 'trg_club_member_referral_milestone_alert')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_request_club_agent_from_referrals(uuid)', '0ae03b4f537733909c1a63c7549bf7a0'),
    ('public.fn_review_club_referral_agent_request(uuid,text,text)', '4d2523668ef284cdcdbdae589209aaac'),
    ('public.fn_notification_type_pref_key(text)', 'bb5c234c8f1e3cb0fa8a2e551c7d74e5')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'referral-4-owner-alert-20261223: pre-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $pin$;

-- 1. Idempotency table for once-per-(club, referrer, milestone) owner alerts.
CREATE TABLE IF NOT EXISTS public.club_referral_milestone_alerts (
  club_id                 uuid NOT NULL REFERENCES public.clubs(id) ON DELETE CASCADE,
  referrer_id             uuid NOT NULL,
  milestone_count         integer NOT NULL CHECK (milestone_count > 0),
  owner_id                uuid NOT NULL,
  verified_count_at_alert integer NOT NULL CHECK (verified_count_at_alert >= milestone_count),
  notification_id         uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, referrer_id, milestone_count)
);

ALTER TABLE public.club_referral_milestone_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.club_referral_milestone_alerts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.club_referral_milestone_alerts TO service_role;

-- 2. Register the 4 referral/agent notification types in fn_notification_type_pref_key.
DO $edit_pref_key$
DECLARE
  v_def text;
  v_acl aclitem[];
  v_old text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('public.fn_notification_type_pref_key(text)'::regprocedure);
  SELECT p.proacl INTO v_acl
    FROM pg_proc p
   WHERE p.oid = 'public.fn_notification_type_pref_key(text)'::regprocedure;

  v_old := '(''home_invite_redeemed'', ''home_group_friend_joined'')';
  v_new := '(''home_invite_redeemed'', ''home_group_friend_joined''),'
        || E'\n      (''referral_agent_goal_reached'', ''club_announcement''),'
        || E'\n      (''agent_upgrade_request'', ''club_announcement''),'
        || E'\n      (''agent_upgrade_approved'', ''club_announcement''),'
        || E'\n      (''agent_upgrade_declined'', ''club_announcement'')';

  IF strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'referral-4-owner-alert-20261223: anchor not found in fn_notification_type_pref_key';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = 'public.fn_notification_type_pref_key(text)'::regprocedure
       AND p.proacl IS NOT DISTINCT FROM v_acl
  ) THEN
    RAISE EXCEPTION 'referral-4-owner-alert-20261223: ACL drifted on fn_notification_type_pref_key';
  END IF;
END $edit_pref_key$;

-- 3. Canonical helper: alert club owner once when a player reaches 4 verified referrals.
CREATE OR REPLACE FUNCTION smarter_private.notify_owner_on_referral_milestone(
  p_club_id uuid,
  p_referrer_id uuid
)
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
        || ' (40% Agent milestone). Reach out or review in Agents.',
      v_action_url,
      v_action_url,
      jsonb_build_object(
        'club_id', p_club_id,
        'club_name', v_club.name,
        'referrer_id', p_referrer_id,
        'referrer_username', v_referrer_name,
        'verified_referrals', v_verified_count,
        'milestone', 4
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

REVOKE ALL ON FUNCTION smarter_private.notify_owner_on_referral_milestone(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.notify_owner_on_referral_milestone(uuid, uuid) TO service_role;

-- 4. Trigger functions + triggers on club_members and profiles.
CREATE OR REPLACE FUNCTION public.fn_trg_club_member_referral_milestone_alert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF NEW.invited_by IS NOT NULL
     AND NEW.invited_by <> NEW.user_id
     AND NEW.status IN ('active', 'approved', 'automatic') THEN
    PERFORM smarter_private.notify_owner_on_referral_milestone(NEW.club_id, NEW.invited_by);
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_trg_club_member_referral_milestone_alert() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_trg_club_member_referral_milestone_alert() TO service_role;

DROP TRIGGER IF EXISTS trg_club_member_referral_milestone_alert ON public.club_members;
CREATE TRIGGER trg_club_member_referral_milestone_alert
  AFTER INSERT OR UPDATE OF invited_by, status ON public.club_members
  FOR EACH ROW
  WHEN (
    NEW.invited_by IS NOT NULL
    AND NEW.invited_by <> NEW.user_id
    AND NEW.status IN ('active', 'approved', 'automatic')
  )
  EXECUTE FUNCTION public.fn_trg_club_member_referral_milestone_alert();

INSERT INTO public.ca_declared_money_triggers (table_name, trigger_name, note)
VALUES (
  'club_members',
  'trg_club_member_referral_milestone_alert',
  'Alerts club owner via notification + push_outbox once when a referrer reaches 4 verified referrals.'
)
ON CONFLICT (table_name, trigger_name) DO UPDATE
  SET note = EXCLUDED.note;

CREATE OR REPLACE FUNCTION public.fn_trg_profile_referral_milestone_alert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_rec record;
BEGIN
  IF NEW.phone_verified IS TRUE
     AND (OLD.phone_verified IS NOT TRUE OR OLD.email_verified IS DISTINCT FROM NEW.email_verified) THEN
    FOR v_rec IN
      SELECT cm.club_id, cm.invited_by
        FROM public.club_members cm
       WHERE cm.user_id = NEW.id
         AND cm.invited_by IS NOT NULL
         AND cm.invited_by <> NEW.id
         AND cm.status IN ('active', 'approved', 'automatic')
    LOOP
      PERFORM smarter_private.notify_owner_on_referral_milestone(v_rec.club_id, v_rec.invited_by);
    END LOOP;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_trg_profile_referral_milestone_alert() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_trg_profile_referral_milestone_alert() TO service_role;

DROP TRIGGER IF EXISTS trg_profile_referral_milestone_alert ON public.profiles;
CREATE TRIGGER trg_profile_referral_milestone_alert
  AFTER UPDATE OF phone_verified, email_verified ON public.profiles
  FOR EACH ROW
  WHEN (
    NEW.phone_verified IS TRUE
    AND (OLD.phone_verified IS NOT TRUE OR OLD.email_verified IS DISTINCT FROM NEW.email_verified)
  )
  EXECUTE FUNCTION public.fn_trg_profile_referral_milestone_alert();

-- 5. Fix fn_request_club_agent_from_referrals and fn_review_club_referral_agent_request
--    so their notifications insert directly into public.notifications (which
--    mirrors to push_outbox) instead of calling fn_club_invite_notify which
--    silently drops every type except 'club_invite_joined'.
DO $edit_agent_rpcs$
DECLARE
  v_def text;
  v_acl aclitem[];
  v_old text;
  v_new text;
BEGIN
  -- 5a. fn_request_club_agent_from_referrals(uuid)
  v_def := pg_get_functiondef('public.fn_request_club_agent_from_referrals(uuid)'::regprocedure);
  SELECT p.proacl INTO v_acl
    FROM pg_proc p
   WHERE p.oid = 'public.fn_request_club_agent_from_referrals(uuid)'::regprocedure;

  v_old := $old$    PERFORM public.fn_club_invite_notify(
      v_club.owner_id,
      'agent_upgrade_request',
      'Agent Request (40%): ' || COALESCE(v_caller_name, 'Club Member'),
      COALESCE(v_caller_name, 'A Club Member') || ' Referred ' || v_verified_count::text
        || ' Verified Players To ' || COALESCE(v_club.name, 'Your Club')
        || ' And Requested Agent Status At 40% Commission.',
      '/hub/club-arena/clubs/' || p_club_id::text || '/agents',
      jsonb_build_object(
        'request_id', v_req_id,
        'club_id', p_club_id,
        'requester_id', v_uid,
        'referral_count', v_verified_count,
        'requested_commission_rate', 0.4000
      )
    );$old$;

  v_new := $new$    BEGIN
      INSERT INTO public.notifications (
        user_id, actor_id, type, title, message, action_url, link, data, read, is_read
      ) VALUES (
        v_club.owner_id,
        v_uid,
        'agent_upgrade_request',
        'Agent Request (40%): ' || COALESCE(v_caller_name, 'Club Member'),
        COALESCE(v_caller_name, 'A Club Member') || ' Referred ' || v_verified_count::text
          || ' Verified Players To ' || COALESCE(v_club.name, 'Your Club')
          || ' And Requested Agent Status At 40% Commission.',
        '/hub/club-arena/clubs/' || p_club_id::text || '/agents',
        '/hub/club-arena/clubs/' || p_club_id::text || '/agents',
        jsonb_build_object(
          'request_id', v_req_id,
          'club_id', p_club_id,
          'requester_id', v_uid,
          'referral_count', v_verified_count,
          'requested_commission_rate', 0.4000
        ),
        false,
        false
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'fn_request_club_agent_from_referrals notify failed: %', SQLERRM;
    END;$new$;

  IF strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'referral-4-owner-alert-20261223: anchor not found in fn_request_club_agent_from_referrals';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = 'public.fn_request_club_agent_from_referrals(uuid)'::regprocedure
       AND p.proacl IS NOT DISTINCT FROM v_acl
  ) THEN
    RAISE EXCEPTION 'referral-4-owner-alert-20261223: ACL drifted on fn_request_club_agent_from_referrals';
  END IF;

  -- 5b. fn_review_club_referral_agent_request(uuid, text, text)
  v_def := pg_get_functiondef('public.fn_review_club_referral_agent_request(uuid,text,text)'::regprocedure);
  SELECT p.proacl INTO v_acl
    FROM pg_proc p
   WHERE p.oid = 'public.fn_review_club_referral_agent_request(uuid,text,text)'::regprocedure;

  v_old := $old$    PERFORM public.fn_club_invite_notify(
      v_req.user_id,
      'agent_upgrade_declined',
      '40% Agent Request Update',
      'Your 40% Agent Request For ' || COALESCE(v_club.name, 'The Club') || ' Was Declined.'
        || CASE WHEN NULLIF(btrim(p_review_note), '') IS NOT NULL THEN ' Note: ' || btrim(p_review_note) ELSE '' END,
      '/hub/club-arena/clubs/' || v_req.club_id::text || '/promotions',
      jsonb_build_object('request_id', p_request_id, 'club_id', v_req.club_id, 'status', 'declined')
    );$old$;

  v_new := $new$    BEGIN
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
    END;$new$;

  IF strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'referral-4-owner-alert-20261223: declined anchor not found in fn_review_club_referral_agent_request';
  END IF;
  v_def := replace(v_def, v_old, v_new);

  v_old := $old$  PERFORM public.fn_club_invite_notify(
    v_req.user_id,
    'agent_upgrade_approved',
    'Welcome To 40% Agent Status!',
    'Your 40% Agent Request For ' || COALESCE(v_club.name, 'The Club')
      || ' Was Approved! ' || v_attached_count::text || ' Referred Players Were Attached Under You.',
    '/hub/club-arena/clubs/' || v_req.club_id::text || '/agents',
    jsonb_build_object(
      'request_id', p_request_id,
      'club_id', v_req.club_id,
      'agent_id', v_agent_id,
      'attached_players', v_attached_count,
      'commission_rate', v_req.requested_commission_rate
    )
  );$old$;

  v_new := $new$  BEGIN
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
  END;$new$;

  IF strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'referral-4-owner-alert-20261223: approved anchor not found in fn_review_club_referral_agent_request';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = 'public.fn_review_club_referral_agent_request(uuid,text,text)'::regprocedure
       AND p.proacl IS NOT DISTINCT FROM v_acl
  ) THEN
    RAISE EXCEPTION 'referral-4-owner-alert-20261223: ACL drifted on fn_review_club_referral_agent_request';
  END IF;
END $edit_agent_rpcs$;

-- @probe-for: public.fn_notification_type_pref_key
-- @probe-for: smarter_private.notify_owner_on_referral_milestone
-- @probe-for: public.fn_request_club_agent_from_referrals
-- @probe-for: public.fn_review_club_referral_agent_request
DO $verify$
DECLARE
  v_req_res jsonb;
  v_rev_res jsonb;
BEGIN
  BEGIN
    IF public.fn_notification_type_pref_key('referral_agent_goal_reached') IS DISTINCT FROM 'club_announcement' THEN
      RAISE EXCEPTION 'verify: referral_agent_goal_reached missing from fn_notification_type_pref_key';
    END IF;
    IF public.fn_notification_type_pref_key('agent_upgrade_request') IS DISTINCT FROM 'club_announcement' THEN
      RAISE EXCEPTION 'verify: agent_upgrade_request missing from fn_notification_type_pref_key';
    END IF;
    IF public.fn_notification_type_pref_key('agent_upgrade_approved') IS DISTINCT FROM 'club_announcement' THEN
      RAISE EXCEPTION 'verify: agent_upgrade_approved missing from fn_notification_type_pref_key';
    END IF;
    IF public.fn_notification_type_pref_key('agent_upgrade_declined') IS DISTINCT FROM 'club_announcement' THEN
      RAISE EXCEPTION 'verify: agent_upgrade_declined missing from fn_notification_type_pref_key';
    END IF;

    IF smarter_private.notify_owner_on_referral_milestone(NULL, NULL) IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'verify: notify_owner_on_referral_milestone(NULL, NULL) must return false';
    END IF;

    -- Probe both agent RPCs (unauthenticated returns cleanly without mutating state;
    -- SESSION_REVOKED when no live session is also an expected fail-closed response).
    BEGIN
      v_req_res := public.fn_request_club_agent_from_referrals(NULL);
      IF COALESCE((v_req_res ->> 'success')::boolean, true) IS NOT FALSE THEN
        RAISE EXCEPTION 'verify: fn_request_club_agent_from_referrals(NULL) unexpectedly succeeded';
      END IF;
    EXCEPTION WHEN invalid_authorization_specification THEN
      NULL;
    END;

    BEGIN
      v_rev_res := public.fn_review_club_referral_agent_request(NULL, 'approved', NULL);
      IF COALESCE((v_rev_res ->> 'success')::boolean, true) IS NOT FALSE THEN
        RAISE EXCEPTION 'verify: fn_review_club_referral_agent_request(NULL) unexpectedly succeeded';
      END IF;
    EXCEPTION WHEN invalid_authorization_specification THEN
      NULL;
    END;

    IF position('fn_club_invite_notify' in pg_get_functiondef('public.fn_request_club_agent_from_referrals(uuid)'::regprocedure)) > 0 THEN
      RAISE EXCEPTION 'verify: fn_request_club_agent_from_referrals still calls fn_club_invite_notify';
    END IF;
    IF position('fn_club_invite_notify' in pg_get_functiondef('public.fn_review_club_referral_agent_request(uuid,text,text)'::regprocedure)) > 0 THEN
      RAISE EXCEPTION 'verify: fn_review_club_referral_agent_request still calls fn_club_invite_notify';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger
       WHERE tgname = 'trg_club_member_referral_milestone_alert'
         AND NOT tgisinternal
    ) THEN
      RAISE EXCEPTION 'verify: trg_club_member_referral_milestone_alert missing';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger
       WHERE tgname = 'trg_profile_referral_milestone_alert'
         AND NOT tgisinternal
    ) THEN
      RAISE EXCEPTION 'verify: trg_profile_referral_milestone_alert missing';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.ca_declared_money_triggers
       WHERE table_name = 'club_members'
         AND trigger_name = 'trg_club_member_referral_milestone_alert'
    ) THEN
      RAISE EXCEPTION 'verify: trg_club_member_referral_milestone_alert not declared in ca_declared_money_triggers';
    END IF;

    IF has_function_privilege('authenticated', 'smarter_private.notify_owner_on_referral_milestone(uuid,uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION 'verify: notify_owner_on_referral_milestone must not be executable by authenticated';
    END IF;

    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END $verify$;

COMMIT;
