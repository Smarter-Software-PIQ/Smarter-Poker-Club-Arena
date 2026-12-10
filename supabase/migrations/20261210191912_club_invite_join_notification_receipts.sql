-- Restore one durable inviter notice for the actual club join.
--
-- World Hub's automatic membership door bypassed invite redemption on Dec 3.
-- The Dec 7 attribution correction then marked joins completed without proving
-- that their notification existed. Production readback found 12 KingFish joins
-- after 2026-12-03 13:15:35Z with joined attributions and no joined notice.
-- Signup and phone verification notices remain retired. No global owner feed,
-- membership, attribution, placement, bonus or chip correction is introduced.
--
-- The original join/referral events now commit a durable notification intent.
-- Notification and push inserts succeed together or leave an explicit failed
-- receipt. Replaying that original event retries the same identity. The existing
-- push dispatcher still owns device consent, preferences, quiet hours and sends.
-- No watcher, cron, repeated cleanup or replacement dispatcher is installed.
--
-- Source bodies below are complete current owning definitions. Their preimage
-- hashes refuse a stale installation instead of losing a concurrent source fix.
-- This new private receipt table has no foreign keys to live player tables.
-- Historical recovery is an explicit finite operation after installation, not
-- a bulk backfill during DDL.
--
-- @live-proof: SELECT to_regclass('smarter_private.club_invite_join_notifications') IS NOT NULL AND to_regprocedure('public.fn_club_invite_emit_joined(uuid,uuid)') IS NOT NULL AND NOT has_function_privilege('anon','public.fn_club_invite_emit_joined(uuid,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_club_invite_emit_joined(uuid,uuid)','EXECUTE') AND has_function_privilege('service_role','public.fn_club_invite_emit_joined(uuid,uuid)','EXECUTE') AS ok;

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE v_expected record; v_oid regprocedure;
BEGIN
  FOR v_expected IN
    SELECT * FROM (VALUES
      ('public.fn_ca_signup_bonus(uuid)','83b8b8a9897fecf35e637dd5be0b9c0d'),
      ('public.fn_club_invite_claim(text,text,timestamp with time zone)','87ee931b32aaa01968454c9bbe9d818d'),
      ('public.fn_club_invite_notify(uuid,text,text,text,text,jsonb)','2c3c8d61c496bf284d9c5731e57ce311'),
      ('public.fn_join_club_atomic(text,uuid,text)','293447c4b8d822a6e2d16dc0e1047c36'),
      ('public.fn_redeem_club_invite_code(uuid,uuid,text)','c6c25d9d248746ccecdde5f1cf74f972'),
      ('public.fn_sp_grant_promo_signup_chips(uuid,text)','06c34f61d6a87cd9258cce28485d48cd'),
      ('public.tr_referral_recorded_settles_referral()','1f3b3bb0225dff8dee48d7f96535a443')
    ) AS e(signature, body_md5)
  LOOP
    v_oid := to_regprocedure(v_expected.signature);
    IF v_oid IS NULL OR md5(pg_get_functiondef(v_oid)) IS DISTINCT FROM v_expected.body_md5 THEN
      RAISE EXCEPTION 'club_invite_notification_preimage_changed: %',v_expected.signature
        USING ERRCODE='55000';
    END IF;
  END LOOP;
END;
$preimage$;

CREATE TABLE smarter_private.club_invite_join_notifications (
  club_id uuid NOT NULL,
  member_user_id uuid NOT NULL,
  recipient_user_id uuid NOT NULL,
  notification_id uuid NOT NULL UNIQUE,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'queued', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  last_sqlstate text CHECK (last_sqlstate IS NULL OR length(last_sqlstate) = 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_attempt_at timestamptz,
  queued_at timestamptz,
  PRIMARY KEY (club_id, member_user_id, recipient_user_id),
  CHECK (member_user_id <> recipient_user_id),
  CHECK ((state = 'queued') = (queued_at IS NOT NULL)),
  CHECK (state <> 'queued' OR (last_error IS NULL AND last_sqlstate IS NULL))
);
ALTER TABLE smarter_private.club_invite_join_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.club_invite_join_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE smarter_private.club_invite_join_notifications TO service_role;

-- A read-only canonical recipient rule, shared by the emitter and the legacy
-- notifier. Supplied titles, recipient IDs and JSON cannot invent a join.
CREATE OR REPLACE FUNCTION smarter_private.club_invite_join_notification_recipient(
  p_club_id uuid, p_user_id uuid
) RETURNS uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
  WITH evidence AS (
    SELECT CASE
      WHEN a.status = 'blocked' THEN NULL::uuid
      WHEN a.inviter_id IS NOT NULL
        AND (
          -- Outbox history expires after 30 days and notices after 90 days.
          -- A first receipt for an older membership must not recreate a push
          -- whose delivery evidence has legitimately expired. Once recorded,
          -- the exact recipient's receipt remains retryable indefinitely.
          (a.status = 'joined' AND (
            COALESCE(cm.joined_at, cm.created_at) > now() - interval '30 days'
            OR EXISTS (
              SELECT 1 FROM smarter_private.club_invite_join_notifications j
               WHERE j.club_id = cm.club_id AND j.member_user_id = cm.user_id
                 AND j.recipient_user_id = a.inviter_id
            )
          ))
          OR (a.status IN ('signed_up','verified') AND a.claimed_at > now() - interval '30 days')
        )
        THEN a.inviter_id
      WHEN cm.created_at > now() - interval '1 hour'
        -- Email confirmation can record the real signup referral hours after
        -- automatic membership. Accept that original event within the same
        -- 30-day attribution horizon, never an unrelated old club membership.
        OR (r.created_at > now() - interval '1 hour'
            AND r.created_at >= cm.created_at
            AND r.created_at <= p.created_at + interval '30 days'
            AND cm.created_at >= p.created_at
            AND cm.created_at <= p.created_at + interval '1 hour')
        OR EXISTS (
          SELECT 1 FROM smarter_private.club_invite_join_notifications j
           WHERE j.club_id = cm.club_id AND j.member_user_id = cm.user_id
             AND j.recipient_user_id = COALESCE(cm.invited_by, r.referrer_id, p.referred_by)
        )
        THEN COALESCE(cm.invited_by, r.referrer_id, p.referred_by)
      ELSE NULL::uuid
    END AS recipient
    FROM public.club_members cm
    JOIN public.profiles p ON p.id = cm.user_id
    LEFT JOIN public.club_invite_attributions a
      ON a.club_id = cm.club_id AND a.user_id = cm.user_id
    LEFT JOIN public.referrals r ON r.referee_id = cm.user_id
    WHERE cm.club_id = p_club_id AND cm.user_id = p_user_id
      AND cm.status IN ('pending','active','approved','automatic')
      AND COALESCE(cm.is_active, true)
      AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
      AND NOT COALESCE(cm.is_bot, false) AND NOT COALESCE(p.is_horse, false)
  )
  SELECT e.recipient FROM evidence e
   WHERE e.recipient IS NOT NULL AND e.recipient <> p_user_id
     AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = e.recipient)
$function$;
REVOKE ALL ON FUNCTION smarter_private.club_invite_join_notification_recipient(uuid,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.club_invite_join_notification_recipient(uuid,uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public.fn_club_invite_emit_joined(
  p_club_id uuid, p_user_id uuid
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_member public.club_members%ROWTYPE;
  v_receipt smarter_private.club_invite_join_notifications%ROWTYPE;
  v_recipient uuid;
  v_notification uuid;
  v_outbox uuid;
  v_alias text;
  v_club_name text;
  v_title text;
  v_message text;
  v_url text;
  v_event_at timestamptz;
  v_recovered boolean;
  v_data jsonb;
  v_error text;
  v_sqlstate text;
  v_had_failure boolean;
BEGIN
  IF p_club_id IS NULL OR p_user_id IS NULL THEN RETURN NULL; END IF;

  -- One join event at a time, including independent requests and an invite
  -- claim that arrives after the automatic membership was created.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('club-invite-joined:' || p_club_id::text || ':' || p_user_id::text, 20261210));
  v_recipient := smarter_private.club_invite_join_notification_recipient(p_club_id, p_user_id);
  IF v_recipient IS NULL THEN RETURN NULL; END IF;

  SELECT * INTO v_member FROM public.club_members
   WHERE club_id = p_club_id AND user_id = p_user_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Adopt a genuine existing notice. An attribution's status is never a
  -- notification receipt, and an existing notice is never sent twice merely
  -- because its old push used a randomly generated outbox ID.
  SELECT n.id INTO v_notification FROM public.notifications n
   WHERE n.user_id = v_recipient AND n.type = 'club_invite_joined'
     AND n.data->>'club_id' = p_club_id::text
     AND (n.actor_id = p_user_id OR n.data->>'referee_id' = p_user_id::text)
   ORDER BY n.created_at, n.id LIMIT 1;
  v_notification := COALESCE(v_notification,
    md5('club-invite-joined:' || p_club_id::text || ':' ||
        p_user_id::text || ':' || v_recipient::text)::uuid);

  -- This receipt is OUTSIDE the notification subtransaction. A dependency
  -- error cannot turn a successful club join into lost notification intent.
  INSERT INTO smarter_private.club_invite_join_notifications
    (club_id, member_user_id, recipient_user_id, notification_id)
  VALUES (p_club_id, p_user_id, v_recipient, v_notification)
  ON CONFLICT (club_id, member_user_id, recipient_user_id) DO NOTHING;

  SELECT * INTO v_receipt FROM smarter_private.club_invite_join_notifications
   WHERE club_id = p_club_id AND member_user_id = p_user_id AND recipient_user_id = v_recipient
   FOR UPDATE;
  IF NOT FOUND THEN
    -- A future BEFORE trigger may suppress INSERT without an SQL error.
    -- A join cannot report success unless its durable intent really exists.
    RAISE EXCEPTION 'club_invite_join_notification_intent_not_stored' USING ERRCODE = '23514';
  END IF;
  IF v_receipt.state = 'queued' THEN
    -- The durable enqueue receipt survives ordinary downstream retention.
    -- A replay must never resend a previously accepted event.
    RETURN v_receipt.notification_id;
  END IF;
  v_notification := v_receipt.notification_id;
  v_had_failure := v_receipt.state = 'failed';
  UPDATE smarter_private.club_invite_join_notifications
     SET state = 'pending', attempts = attempts + 1,
         last_attempt_at = clock_timestamp(), updated_at = clock_timestamp(),
         last_error = NULL, last_sqlstate = NULL, queued_at = NULL
   WHERE club_id = p_club_id AND member_user_id = p_user_id AND recipient_user_id = v_recipient;

  BEGIN
    SELECT COALESCE(NULLIF(btrim(p.alias), ''), NULLIF(btrim(p.username), ''), 'A New Player')
      INTO v_alias FROM public.profiles p WHERE p.id = p_user_id;
    SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = p_club_id;
    SELECT COALESCE(a.joined_at, v_member.joined_at, v_member.created_at)
      INTO v_event_at FROM public.club_invite_attributions a
     WHERE a.club_id = p_club_id AND a.user_id = p_user_id;
    v_event_at := COALESCE(v_event_at, v_member.joined_at, v_member.created_at);
    v_recovered := v_event_at < now() - interval '30 minutes';
    v_title := CASE WHEN v_member.status = 'pending'
      THEN 'Your Invite Requested To Join' ELSE 'Your Invite Joined The Club' END;
    v_message := COALESCE(v_alias, 'A New Player') ||
      CASE WHEN v_member.status = 'pending' THEN ' Requested To Join ' ELSE ' Joined ' END ||
      COALESCE(v_club_name, 'Your Club') || ' From Your Invite.';
    IF v_recovered THEN
      v_message := v_message ||
        CASE WHEN v_member.status = 'pending' THEN ' Requested On ' ELSE ' Joined On ' END ||
        to_char(v_event_at AT TIME ZONE 'America/Chicago', 'Mon FMDD, YYYY FMHH12:MI AM') ||
        ' Central (Delayed Notification).';
    END IF;
    v_url := '/hub/club-arena/clubs/' || p_club_id::text;
    v_data := jsonb_build_object(
      'club_id', p_club_id, 'referee_id', p_user_id, 'agent_id', v_member.agent_id,
      'membership_status', v_member.status, 'event_at', v_event_at,
      'joined_at', CASE WHEN v_member.status = 'pending' THEN NULL ELSE v_event_at END,
      'recovered', COALESCE(v_recovered, false),
      '_push', 'club_invite_receipt');

    INSERT INTO public.notifications
      (id, user_id, actor_id, type, title, message, data, action_url, read, is_read)
    VALUES
      (v_notification, v_recipient, p_user_id, 'club_invite_joined',
       v_title, v_message, v_data, v_url, false, false)
    ON CONFLICT (id) DO NOTHING;

    -- BEFORE triggers can return NULL without raising. Prove the authoritative
    -- row and its identity rather than treating a successful SQL call as one.
    IF NOT EXISTS (
      SELECT 1 FROM public.notifications n
       WHERE n.id = v_notification AND n.user_id = v_recipient
         AND n.type = 'club_invite_joined' AND n.data->>'club_id' = p_club_id::text
         AND (n.actor_id = p_user_id OR n.data->>'referee_id' = p_user_id::text)
    ) THEN
      RAISE EXCEPTION 'club_invite_notification_receipt_missing_or_conflicting' USING ERRCODE = '23514';
    END IF;

    SELECT o.id INTO v_outbox FROM public.push_outbox o
     WHERE o.recipient_user_id = v_recipient AND o.event = 'club_invite_joined'
       AND o.related_entity_id = v_notification
     ORDER BY o.created_at, o.id LIMIT 1;
    IF v_outbox IS NULL THEN
      -- The normal mirror is deliberately suppressed by our _push marker.
      -- This durable event is not dropped by its generic 20-pending cap.
      -- Consent and delivery policy remain in the existing dispatcher.
      INSERT INTO public.push_outbox
        (id, recipient_user_id, title, body, url, event, tag, status, related_entity_id)
      VALUES
        (v_notification, v_recipient, left(v_title,120), left(v_message,500), v_url,
         'club_invite_joined', 'club_invite_joined:' || p_user_id::text, 'pending', v_notification)
      ON CONFLICT (id) DO NOTHING;
      v_outbox := v_notification;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.push_outbox o
       WHERE o.id = v_outbox AND o.recipient_user_id = v_recipient
         AND o.event = 'club_invite_joined' AND o.related_entity_id = v_notification
    ) THEN
      RAISE EXCEPTION 'club_invite_push_receipt_missing_or_conflicting' USING ERRCODE = '23514';
    END IF;

    UPDATE smarter_private.club_invite_join_notifications
       SET state = 'queued', queued_at = clock_timestamp(), updated_at = clock_timestamp(),
           last_error = NULL, last_sqlstate = NULL
     WHERE club_id = p_club_id AND member_user_id = p_user_id AND recipient_user_id = v_recipient;
    IF NOT EXISTS (
      SELECT 1 FROM smarter_private.club_invite_join_notifications j
       WHERE j.club_id=p_club_id AND j.member_user_id=p_user_id AND j.recipient_user_id=v_recipient
         AND j.notification_id=v_notification AND j.state='queued' AND j.queued_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'club_invite_join_notification_enqueue_not_recorded' USING ERRCODE='23514';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
    UPDATE smarter_private.club_invite_join_notifications
       SET state = 'failed', queued_at = NULL, updated_at = clock_timestamp(),
           last_error = left(v_error,2000), last_sqlstate = v_sqlstate
     WHERE club_id = p_club_id AND member_user_id = p_user_id AND recipient_user_id = v_recipient;
    BEGIN
      PERFORM public.fn_record_operational_alert(
        'club-invite-notifications', 'club-invite-joined:' || v_notification::text,
        'ClubInviteJoinNotificationFailed', 'firing', 'warning',
        jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca',
          'club_id',p_club_id,'member_user_id',p_user_id,
          'recipient_user_id',v_recipient,'notification_id',v_notification,
          'sqlstate',v_sqlstate,'error',left(v_error,1000),
          'summary','A club join committed but its inviter notification needs the original event retried.'));
    EXCEPTION WHEN OTHERS THEN
      -- The failed receipt remains authoritative even when alert intake also
      -- fails. The original request still returns no notification receipt.
      RAISE WARNING 'club_invite_join_notification_alert_failed for % SQLSTATE=%',v_notification,SQLSTATE;
    END;
    RETURN NULL;
  END;

  IF v_had_failure THEN
    BEGIN
      -- Resolve this producer's original failure row. The existing status-
      -- change intake binds the same incident episode even when failure and
      -- recovery occur in one transaction. Preserve its original error,
      -- summary, received time and delivery count as evidence.
      UPDATE public.operational_alert_events
         SET status='resolved',
             payload=COALESCE(payload,'{}'::jsonb) || jsonb_build_object(
               'resolved_at',clock_timestamp(),
               'recovery_summary','The original club join notification is now durably queued.')
       WHERE source='club-invite-notifications'
         AND event_key='club-invite-joined:' || v_notification::text
         AND alertname='ClubInviteJoinNotificationFailed' AND status='firing';
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'club_invite_join_notification_resolution_alert_failed for % SQLSTATE=%',v_notification,SQLSTATE;
    END;
  END IF;
  RETURN v_notification;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_club_invite_emit_joined(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_invite_emit_joined(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_club_invite_notify(p_user_id uuid, p_type text, p_title text, p_message text, p_action_url text, p_data jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_club uuid;
  v_member uuid;
  v_expected uuid;
BEGIN
  -- One notice when an invite joins or asks to join. Signup/verification
  -- remain retired, including legacy and future callers of this function.
  IF p_type IS DISTINCT FROM 'club_invite_joined' THEN RETURN; END IF;
  IF p_user_id IS NULL OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' THEN RETURN; END IF;
  BEGIN
    v_club := NULLIF(p_data->>'club_id','')::uuid;
    v_member := NULLIF(p_data->>'referee_id','')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;
  v_expected := smarter_private.club_invite_join_notification_recipient(v_club,v_member);
  IF v_expected IS NULL OR v_expected IS DISTINCT FROM p_user_id THEN RETURN; END IF;
  -- The canonical source derives content and routing from persisted evidence.
  -- A supplied recipient/title/body cannot create an unrelated notification.
  PERFORM public.fn_club_invite_emit_joined(v_club,v_member);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_join_club_atomic(p_identifier text, p_request_id uuid, p_referral_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_uid uuid := auth.uid(); v_value text := btrim(COALESCE(p_identifier,''));
  v_ref text := NULLIF(btrim(COALESCE(p_referral_code,'')),'');
  v_club record; v_cached jsonb; v_cached_club uuid; v_membership jsonb; v_redeem jsonb; v_result jsonb; v_attempts integer; v_claimed uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='28000'; END IF;
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'A join request ID is required' USING ERRCODE='22023'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.club_entry_feature_flags f WHERE f.key='join_club'
      AND (NOT f.enabled OR ((hashtextextended(v_uid::text || ':' || f.key,44119) & 9223372036854775807) % 100) >= f.rollout_percent)
  ) THEN RAISE EXCEPTION 'Club joining is temporarily unavailable.' USING ERRCODE='P0001'; END IF;

  SELECT result, club_id INTO v_cached, v_cached_club FROM public.club_join_idempotency
   WHERE user_id=v_uid AND request_id=p_request_id;
  IF FOUND THEN
    -- A successful membership result is not a notification receipt. Replaying
    -- this exact request retries its original stored club, never a new input.
    IF v_cached->'success' = 'true'::jsonb AND v_cached_club IS NOT NULL THEN
      PERFORM public.fn_club_invite_emit_joined(v_cached_club,v_uid);
    END IF;
    RETURN v_cached;
  END IF;

  -- Eight code/invite attempts per rolling ten minutes. Record failed lookups
  -- too, because enumeration is the abuse this protects against.
  SELECT count(*) INTO v_attempts FROM public.rate_limits
   WHERE user_id=v_uid AND action='club_join' AND created_at>now()-interval '10 minutes';
  IF v_attempts>=8 THEN
    RAISE EXCEPTION 'Too many join attempts. Please wait a few minutes.' USING ERRCODE='P0001';
  END IF;
  INSERT INTO public.rate_limits(user_id,action) VALUES(v_uid,'club_join');

  SELECT c.* INTO v_club FROM public.clubs c
   WHERE (v_value ~ '^[0-9]{5,6}$' AND c.club_id=v_value::integer)
      OR (v_value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND c.id=v_value::uuid)
      OR lower(COALESCE(c.slug,''))=lower(v_value)
   LIMIT 1;
  IF NOT FOUND THEN
    v_result := jsonb_build_object('success',false,'code','not_found','error','Club not found');
    INSERT INTO public.club_join_idempotency(user_id,request_id,club_id,result)
    VALUES(v_uid,p_request_id,NULL,v_result);
    RETURN v_result;
  END IF;

  -- Serialize every membership-consuming operation for this user, including
  -- creates and simultaneous joins into different clubs. A user+club lock
  -- lets two distinct clubs both observe the fourth slot as available.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_uid::text, 77431));

  SELECT result, club_id INTO v_cached, v_cached_club FROM public.club_join_idempotency
   WHERE user_id=v_uid AND request_id=p_request_id;
  IF FOUND THEN
    -- A successful membership result is not a notification receipt. Replaying
    -- this exact request retries its original stored club, never a new input.
    IF v_cached->'success' = 'true'::jsonb AND v_cached_club IS NOT NULL THEN
      PERFORM public.fn_club_invite_emit_joined(v_cached_club,v_uid);
    END IF;
    RETURN v_cached;
  END IF;

  BEGIN
    -- fn_join_club owns role, approval status, membership limit, zero-balance,
    -- and conflict handling. This exception block is a subtransaction: an
    -- invalid referral rolls its new membership back while preserving the
    -- rate-limit and idempotency records outside the block.
    v_membership := public.fn_join_club(v_club.id);
    IF COALESCE(v_membership->>'status','') NOT IN ('active','approved','pending') THEN
      RAISE EXCEPTION 'This membership cannot be activated' USING ERRCODE='P0004';
    END IF;

    -- The caller passed no code, but this player claimed an invite to this
    -- club: it decides the upline, is marked joined, and tells the inviter. A
    -- refusal here never undoes the join, because nobody typed this code.
    IF v_ref IS NULL THEN
      SELECT a.inviter_id INTO v_claimed FROM public.club_invite_attributions a
       WHERE a.club_id=v_club.id AND a.user_id=v_uid
         AND a.status IN ('signed_up','verified')
         AND a.claimed_at>now()-interval '30 days';
      IF v_claimed IS NOT NULL THEN
        v_redeem := public.fn_redeem_club_invite_code(v_club.id,v_uid,v_claimed::text);
        SELECT to_jsonb(cm) INTO v_membership FROM public.club_members cm
         WHERE cm.club_id=v_club.id AND cm.user_id=v_uid;
      END IF;
    END IF;

    IF v_ref IS NOT NULL THEN
      v_redeem := public.fn_redeem_club_invite_code(v_club.id,v_uid,v_ref);
      IF COALESCE((v_redeem->>'success')::boolean,false) IS NOT TRUE THEN
        RAISE EXCEPTION '%', COALESCE(v_redeem->>'error','Invalid invitation') USING ERRCODE='P0003';
      END IF;
      SELECT to_jsonb(cm) INTO v_membership FROM public.club_members cm
       WHERE cm.club_id=v_club.id AND cm.user_id=v_uid;
    END IF;

    -- Covers automatic no-code joins and ordinary recorded referrals too.
    PERFORM public.fn_club_invite_emit_joined(v_club.id,v_uid);

    v_result := jsonb_build_object(
      'success',true,
      'club',jsonb_build_object('id',v_club.id,'club_id',v_club.club_id,'slug',v_club.slug,
        'name',v_club.name,'logo_url',COALESCE(v_club.logo_url,v_club.avatar_url)),
      'membership',v_membership,
      'status',v_membership->>'status',
      'invitation_redeemed',COALESCE((v_redeem->>'success')::boolean,false)
    );
  EXCEPTION
    WHEN SQLSTATE 'P0003' THEN
      v_result := jsonb_build_object('success',false,'code','invalid_invitation',
        'error',COALESCE(v_redeem->>'error','Invalid invitation'));
    WHEN SQLSTATE 'P0004' THEN
      v_result := jsonb_build_object('success',false,'code','membership_blocked',
        'error','This membership cannot be activated');
  END;
  INSERT INTO public.club_join_idempotency(user_id,request_id,club_id,result)
  VALUES(v_uid,p_request_id,v_club.id,v_result);
  RETURN v_result;
END $function$;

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

  RETURN jsonb_build_object(
    'success', true,
    'status', v_status,
    'fresh_signup', v_fresh,
    'club', jsonb_build_object('id', v_club.id, 'club_id', v_club.club_id, 'slug', v_club.slug, 'name', v_club.name),
    'join_path', public.fn_club_invite_join_path(v_link.club_id, v_link.inviter_id, v_code)
  );
END $function$;

CREATE OR REPLACE FUNCTION public.fn_redeem_club_invite_code(p_club_id uuid, p_user_id uuid, p_referral_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_caller            uuid := auth.uid();
  v_code              text := btrim(coalesce(p_referral_code, ''));
  v_inviter           record;
  v_inviter_member    record;
  v_member            record;
  v_effective_agent   uuid;
  v_is_agent          boolean;
  v_agent_name        text;
  v_new_status        text;
  v_attr              record;
  v_inviter_settled   boolean;
  v_club_name         text;
  v_link_code         text;
  v_joiner_alias      text;
  v_code_inviter      uuid;
  v_prev_status       text;
  v_prev_agent        uuid;
  v_prev_invited      uuid;
  v_changed           boolean;
BEGIN
  -- ── Authorization ────────────────────────────────────────────────────────
  IF v_caller IS NOT NULL AND v_caller <> p_user_id THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_your_membership',
                              'error', 'You can only redeem an invite for yourself.');
  END IF;

  IF v_code = '' THEN
    RETURN jsonb_build_object('success', false, 'code', 'empty_code',
                              'error', 'No referral code supplied.');
  END IF;

  -- ── KingFish's referral ID is his name (Dan, 2026-10-16) ─────────────────
  -- Player 1 is the only named referral ID on the platform; everyone else's
  -- is their player number. The name is matched case-insensitively and turned
  -- back into his player number here, so every check below (first link wins,
  -- self-referral, membership) runs exactly as it does for a number. Mirrors
  -- src/lib/referralId.ts.
  IF lower(v_code) = 'kingfish' THEN
    v_code := '1';
  END IF;

  -- ── 0. First link wins ───────────────────────────────────────────────────
  -- A player who arrived through an attributed invite belongs to THAT inviter,
  -- whatever ?ref= a later link carries.
  SELECT p.id INTO v_code_inviter
    FROM profiles p
   WHERE p.player_number = v_code
      OR (v_code ~ '^[0-9]+$' AND p.player_number ~ '^[0-9]+$'
          AND p.player_number::bigint = v_code::bigint)
      OR (v_code ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND p.id = v_code::uuid)
   LIMIT 1;

  -- An unjoined attribution lapses after 30 days, as it does everywhere else.
  DELETE FROM club_invite_attributions
   WHERE user_id = p_user_id AND club_id = p_club_id
     AND status IN ('signed_up', 'verified')
     AND claimed_at <= now() - interval '30 days';

  SELECT * INTO v_attr FROM club_invite_attributions
   WHERE user_id = p_user_id AND club_id = p_club_id
   FOR UPDATE;

  -- A self-referral block binds only the inviter it was raised against. A
  -- different inviter's code places the player normally.
  IF v_attr.id IS NOT NULL AND v_attr.status = 'blocked'
     AND v_code_inviter IS NOT NULL AND v_code_inviter <> v_attr.inviter_id THEN
    DELETE FROM club_invite_attributions WHERE id = v_attr.id;
    SELECT * INTO v_attr FROM club_invite_attributions
     WHERE user_id = p_user_id AND club_id = p_club_id;
  END IF;

  IF v_attr.id IS NOT NULL AND v_attr.status = 'blocked' THEN
    -- A refused self-referral neither admits nor places. The player keeps the
    -- membership exactly as fn_join_club made it (pending clubs stay pending
    -- for the owner).
    SELECT * INTO v_member FROM club_members WHERE club_id = p_club_id AND user_id = p_user_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'code', 'not_a_member',
                                'error', 'User is not a member of this club.');
    END IF;
    RETURN jsonb_build_object('success', true, 'status', v_member.status,
                              'agent_id', v_member.agent_id, 'referral_skipped', v_attr.block_reason);
  END IF;

  -- ── 1. Resolve the inviter ───────────────────────────────────────────────
  IF v_attr.id IS NOT NULL THEN
    SELECT p.id, p.username, p.player_number INTO v_inviter FROM profiles p WHERE p.id = v_attr.inviter_id;
  ELSE
    SELECT p.id, p.username, p.player_number INTO v_inviter FROM profiles p WHERE p.id = v_code_inviter;
  END IF;

  IF v_inviter.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'unknown_inviter',
                              'error', 'Invalid referral code.');
  END IF;

  IF v_inviter.id = p_user_id THEN
    RETURN jsonb_build_object('success', false, 'code', 'self_referral',
                              'error', 'You cannot invite yourself.');
  END IF;

  -- ── 2. Inviter standing ──────────────────────────────────────────────────
  -- An inviter who has left the club or been suspended no longer fails the
  -- join (Dan 2026-10-15): the player is routed to the club owner instead. Such
  -- an invite does not ADMIT on its own, though - the owner approves.
  SELECT * INTO v_inviter_member
    FROM club_members
   WHERE club_id = p_club_id AND user_id = v_inviter.id;

  v_inviter_settled := FOUND AND v_inviter_member.status IN ('active', 'approved', 'automatic');

  -- ── 3. Effective upline ──────────────────────────────────────────────────
  IF v_inviter_settled THEN
    SELECT true INTO v_is_agent
      FROM agents
     WHERE club_id = p_club_id AND user_id = v_inviter.id AND status = 'active';

    IF coalesce(v_is_agent, false) THEN
      v_effective_agent := v_inviter.id;
    ELSE
      v_effective_agent := v_inviter_member.agent_id;
    END IF;
  ELSE
    v_effective_agent := NULL;   -- directly under the club owner
  END IF;

  -- ── 4. The joining user must already have a membership row ───────────────
  SELECT * INTO v_member
    FROM club_members
   WHERE club_id = p_club_id AND user_id = p_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_a_member',
                              'error', 'User is not a member of this club.');
  END IF;

  IF v_member.status NOT IN ('active', 'approved', 'automatic', 'pending') THEN
    RETURN jsonb_build_object('success', false, 'code', 'membership_blocked',
                              'error', 'This membership cannot be activated.');
  END IF;

  -- ── 5. Attach and admit ──────────────────────────────────────────────────
  v_new_status := CASE WHEN v_member.status = 'pending' AND v_inviter_settled THEN 'active' ELSE v_member.status END;
  -- ca-commerce-admission: an invite admitting a PENDING member makes a NEW
  -- approved member (R2 4.3, D22). Shadow records and proceeds; enforced
  -- keeps the member pending for the owner instead.
  IF v_member.status = 'pending' AND v_new_status = 'active' THEN
    PERFORM public.fn_club_membership_lock(p_user_id);
    DECLARE
      v_ca_admission jsonb := public.fn_ca_commerce_admit('club', p_club_id, 'join_member', 'fn_redeem_club_invite_code', p_user_id);
    BEGIN
      IF NOT COALESCE((v_ca_admission->>'allowed')::boolean, true) THEN
        v_new_status := 'pending';
      END IF;
    END;
  END IF;

  v_prev_status := v_member.status;
  v_prev_agent  := v_member.agent_id;
  v_prev_invited := v_member.invited_by;

  UPDATE club_members
     SET agent_id   = CASE
                        -- An owner placement nobody chose (made at join, Dan
                        -- 2026-10-25) yields to the first invite, as no upline did.
                        WHEN EXISTS (SELECT 1 FROM public.club_assignment_operations o
                                      WHERE o.club_id=p_club_id AND o.created_at>=club_members.created_at
                                        AND p_user_id=ANY(o.member_user_ids)) THEN agent_id
                        WHEN agent_id IS NULL
                          OR (agent_id = (SELECT c.owner_id FROM clubs c WHERE c.id = p_club_id)
                              AND invited_by IS NULL)
                          -- The join placed them from a recorded referral a
                          -- moment ago; the link they actually used decides.
                          OR (invited_by IS NULL AND created_at > now() - interval '1 hour'
                              AND agent_id = public.fn_club_recorded_upline(p_club_id, p_user_id)
                              AND EXISTS (SELECT 1 FROM smarter_private.club_referral_placements rp
                               WHERE rp.club_id=p_club_id AND rp.user_id=p_user_id
                                 AND rp.agent_id=club_members.agent_id AND rp.member_created_at=club_members.created_at))
                        THEN smarter_private.remember_club_referral(p_club_id,p_user_id,v_inviter.id,
                                 coalesce(v_effective_agent,(SELECT c.owner_id FROM clubs c
                                  WHERE c.id=p_club_id AND c.owner_id<>p_user_id)))
                        ELSE agent_id
                      END,
         invited_by = coalesce(invited_by, v_inviter.id),
         status     = v_new_status,
         updated_at = now()
   WHERE club_id = p_club_id AND user_id = p_user_id
  RETURNING * INTO v_member;

  -- ── 6. Re-derive the upline's player counts ──────────────────────────────
  IF v_member.agent_id IS NOT NULL THEN
    UPDATE agents
       SET total_players = (SELECT count(*) FROM club_members
                             WHERE agent_id = v_member.agent_id AND club_id = p_club_id),
           active_player_count = (SELECT count(*) FROM club_members
                                   WHERE agent_id = v_member.agent_id AND club_id = p_club_id
                                     AND status IN ('active', 'approved')),
           updated_at = now()
     WHERE club_id = p_club_id AND user_id = v_member.agent_id;
  END IF;

  -- ── 7. Record the join against the invite and tell the inviter ───────────
  -- Only a call that actually did something is a join: the first redemption
  -- of a join in progress (it sets invited_by on a member still pending or
  -- created within the hour), an admission of a pending member, or a
  -- placement of one who had no upline. A long-standing member redeeming a
  -- code for the first time is not a join. Re-running an invite for a settled
  -- member records nothing and notifies nobody. The first redemption counts
  -- even when nothing else moves: a member the owner must still approve, or
  -- one placed directly under an owner who has no upline above them.
  v_changed := (v_prev_invited IS NULL AND v_member.invited_by IS NOT NULL
                AND (v_prev_status = 'pending' OR v_member.created_at > now() - interval '1 hour'))
               OR (v_prev_status = 'pending' AND v_member.status <> 'pending')
               OR (v_member.agent_id IS DISTINCT FROM v_prev_agent
                   AND v_member.agent_id IS DISTINCT FROM
                       (SELECT c.owner_id FROM clubs c WHERE c.id = p_club_id))
               OR v_attr.id IS NOT NULL;
  SELECT code INTO v_link_code FROM club_invite_links
   WHERE club_id = p_club_id AND inviter_id = v_inviter.id;

  IF v_attr.id IS NOT NULL THEN
    UPDATE club_invite_attributions
       SET status = 'joined', joined_at = COALESCE(joined_at, now())
     WHERE id = v_attr.id AND status IN ('signed_up', 'verified');
  ELSIF v_changed THEN
    INSERT INTO club_invite_attributions (code, club_id, inviter_id, user_id, status, joined_at)
    VALUES (v_link_code, p_club_id, v_inviter.id, p_user_id, 'joined', now())
    ON CONFLICT (user_id, club_id) DO NOTHING;
  END IF;

  -- Attribution state is not delivery evidence. This idempotent source also
  -- repairs a joined attribution whose earlier automatic door missed the notice.
  PERFORM public.fn_club_invite_emit_joined(p_club_id,p_user_id);

  SELECT username INTO v_agent_name FROM profiles WHERE id = v_member.agent_id;

  RETURN jsonb_build_object(
    'success',     true,
    'status',      v_member.status,
    'agent_id',    v_member.agent_id,
    'agent_name',  v_agent_name,
    'inviter_id',  v_inviter.id,
    'inviter_name', v_inviter.username,
    'routed_to_owner', NOT v_inviter_settled
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  -- SIGNUP_BONUS_FOR_EVERYONE_20261202
  -- BANKROLL_CHALLENGE_ENROLLMENT_20261202
  -- NEW_PLAYERS_ONLY_20261203
  -- OWNER_REVIEW_20261203
  -- BANKROLL_CHALLENGE_45D_AND_CHIP_DUMPING_20261206
  -- PHONE_NOT_EMAIL_20261208: verifying the phone earns the 25 chips; the email is not a condition.
  v_union     constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kings     constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_kf_from   constant timestamptz := '2026-12-03 00:55:00+00';
  v_open_from constant timestamptz := '2026-12-03 05:30:00+00';
  v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';
  v_amount    constant numeric := 25;
  v_kingfish uuid;
  v_kings_lifecycle text;
  v_kings_approval boolean;
  v_profile record;
  v_open boolean;
  v_kf boolean;
  v_human record;
  v_email text;
  v_club uuid;
  v_club_name text;
  v_member record;
  v_active_count integer;
  v_admission jsonb;
  v_prev_source text := coalesce(current_setting('app.club_membership_source', true), '');
  v_prev_lifecycle text := coalesce(current_setting('app.club_membership_lifecycle_write', true), '');
  v_op uuid;
  v_identity jsonb;
  v_payment jsonb;
  v_err text;
  v_state text;
  v_try integer := 0;
  v_clean boolean;
  v_auth_created timestamptz;
  v_existing text;
  v_review text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_signup_bonus is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;

  SELECT c.owner_id, COALESCE(to_jsonb(c) ->> 'lifecycle_status', 'active'), COALESCE(c.requires_approval, false)
    INTO v_kingfish, v_kings_lifecycle, v_kings_approval
    FROM public.clubs c
   WHERE c.id = v_kings;
  IF NOT FOUND OR v_kingfish IS NULL OR v_kings_lifecycle = 'retired' THEN
    RETURN jsonb_build_object('success', false, 'status', 'club_unavailable', 'amount', 0);
  END IF;

  SELECT p.id, p.created_at, p.phone, p.phone_verified, p.email_verified, p.referred_by
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;

  SELECT u.created_at INTO v_auth_created FROM auth.users u WHERE u.id = p_user_id;
  v_open := v_auth_created IS NOT NULL
    AND LEAST(v_profile.created_at, v_auth_created) >= v_open_from
    AND GREATEST(v_profile.created_at, v_auth_created) < v_open_to;
  v_kf := v_auth_created IS NOT NULL
    AND v_profile.referred_by = v_kingfish
    AND LEAST(v_profile.created_at, v_auth_created) >= v_kf_from
    AND p_user_id <> v_kingfish;
  IF NOT COALESCE(v_open, false) AND NOT COALESCE(v_kf, false) THEN
    RETURN jsonb_build_object('success', false, 'amount', 0, 'status',
      CASE WHEN v_profile.referred_by IS DISTINCT FROM v_kingfish OR p_user_id = v_kingfish
           THEN 'not_signed_up_under_kingfish' ELSE 'signed_up_before_the_law' END);
  END IF;
  IF v_profile.phone_verified IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
  END IF;

  -- The email is kept on the award record only; it is not a condition.
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
  END IF;

  -- Players caught dumping or receiving dumped chips are not eligible for the promo.
  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified', 'amount', 0);
  END IF;

  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));

  -- An original promo-request retry can retry a failed event already recorded
  -- for this player without replaying a chip payment or historical cohort.
  PERFORM public.fn_club_invite_emit_joined(j.club_id,p_user_id)
    FROM smarter_private.club_invite_join_notifications j
   WHERE j.member_user_id=p_user_id AND j.state IN ('pending','failed');

  IF EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
     WHERE a.user_id = p_user_id AND a.status = 'awarded'
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;

  SELECT h.id, h.created_at INTO v_human
    FROM smarter_private.sp_real_humans h
   WHERE h.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible_account', 'amount', 0);
  END IF;

  SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
  IF v_review = 'denied' THEN
    RETURN jsonb_build_object('success', false, 'status', 'review_denied', 'amount', 0);
  END IF;
  IF v_review IS DISTINCT FROM 'approved' THEN
    v_existing := public.fn_ca_signup_bonus_existing_player(p_user_id);
    IF v_existing IS NOT NULL THEN
      RETURN jsonb_build_object('success', false, 'status', 'existing_player', 'reason', v_existing, 'amount', 0);
    END IF;
  END IF;

  SELECT a.club_id INTO v_club
    FROM public.club_invite_attributions a
    JOIN public.union_clubs uc ON uc.club_id = a.club_id AND uc.union_id = v_union
    JOIN public.club_members cm ON cm.club_id = a.club_id AND cm.user_id = a.user_id
   WHERE a.user_id = p_user_id AND a.status = 'joined'
     AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
     AND COALESCE(cm.status, 'active') IN ('active', 'approved')
     AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
   ORDER BY a.joined_at DESC NULLS LAST
   LIMIT 1;
  IF v_club IS NULL THEN
    SELECT cm.club_id INTO v_club
      FROM public.club_members cm
      JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
     WHERE cm.user_id = p_user_id
       AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
     ORDER BY cm.joined_at DESC NULLS LAST, cm.created_at DESC NULLS LAST
     LIMIT 1;
  END IF;

  IF v_club IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.club_invite_attributions a
                WHERE a.user_id = p_user_id AND a.status IN ('signed_up', 'verified')) THEN
      RETURN jsonb_build_object('success', false, 'status', 'waiting_for_club_join', 'amount', 0);
    END IF;
    IF NOT v_open THEN
      RETURN jsonb_build_object('success', false, 'status', 'not_a_member_yet', 'amount', 0);
    END IF;

    SELECT cm.status, COALESCE(cm.membership_lifecycle_status::text, 'active') AS lifecycle_status, cm.role
      INTO v_member
      FROM public.club_members cm
     WHERE cm.club_id = v_kings AND cm.user_id = p_user_id
     FOR UPDATE;
    IF NOT FOUND THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
      v_admission := public.fn_ca_commerce_admit('club', v_kings, 'join_member', 'fn_ca_signup_bonus', p_user_id);
      IF NOT COALESCE((v_admission ->> 'allowed')::boolean, true) THEN
        RETURN jsonb_build_object('success', false, 'status', 'commerce_refused', 'error', v_admission ->> 'message', 'amount', 0);
      END IF;
      PERFORM set_config('app.club_membership_source', 'join_club', true);
      PERFORM set_config('app.signup_bonus_door', '1', true);
      BEGIN
        INSERT INTO public.club_members
          (club_id, user_id, role, status, tier, rank_level, orange_ball_status, chip_balance, agent_id)
        VALUES
          (v_kings, p_user_id, 'player',
           CASE WHEN NOT v_kings_approval THEN 'active' ELSE 'pending' END,
           'bronze', 0, 'cold', 0, COALESCE(public.fn_club_recorded_upline(v_kings, p_user_id), v_kingfish))
        ON CONFLICT (club_id, user_id) DO NOTHING;
        IF FOUND THEN
          PERFORM smarter_private.remember_club_referral(v_kings,p_user_id,
            smarter_private.club_placement_referrer(v_kings,p_user_id),public.fn_club_recorded_upline(v_kings,p_user_id));
        END IF;
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
      EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
        RAISE;
      END;
    ELSIF v_member.lifecycle_status = 'departed' THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
      PERFORM set_config('app.club_membership_source', 'join_club', true);
      PERFORM set_config('app.club_membership_lifecycle_write', 'rejoin', true);
      PERFORM set_config('app.signup_bonus_door', '1', true);
      BEGIN
        UPDATE public.club_members cm
           SET membership_lifecycle_status = 'active',
               status = CASE WHEN NOT v_kings_approval THEN 'active' ELSE 'pending' END,
               is_active = true, departed_at = NULL, departed_by = NULL, departure_reason = NULL,
               updated_at = clock_timestamp()
         WHERE cm.club_id = v_kings AND cm.user_id = p_user_id
           AND cm.membership_lifecycle_status = 'departed';
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
      EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
        RAISE;
      END;
    END IF;

    -- Membership and its notice are independent of whether the bonus pays.
    PERFORM public.fn_club_invite_emit_joined(v_kings,p_user_id);

    IF NOT EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = v_kings AND cm.user_id = p_user_id AND cm.role <> 'owner'
         AND COALESCE(cm.is_active, true)
         AND COALESCE(cm.status, 'active') IN ('active', 'approved')
         AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
    ) THEN
      RETURN jsonb_build_object('success', false, 'status', 'membership_not_active_player', 'amount', 0);
    END IF;
    v_club := v_kings;
  END IF;

  -- Only this recent membership event or its existing failed receipt. A bonus
  -- retry is not a blanket historical notification backfill.
  PERFORM public.fn_club_invite_emit_joined(v_club,p_user_id)
    FROM public.club_members cm
   WHERE cm.club_id=v_club AND cm.user_id=p_user_id
     AND (cm.created_at>now()-interval '1 hour' OR EXISTS (
       SELECT 1 FROM smarter_private.club_invite_join_notifications j
        WHERE j.club_id=v_club AND j.member_user_id=p_user_id AND j.state IN ('pending','failed')));

  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_club;
  v_op := md5('kingfish-signup-bonus:' || p_user_id::text)::uuid;

  LOOP
    v_try := v_try + 1;
    BEGIN
      v_identity := public.fn_ca_signup_promo_claim_identity(p_user_id, v_op);
      IF COALESCE((v_identity ->> 'success')::boolean, false) IS NOT TRUE THEN
        RETURN jsonb_build_object(
          'success', false,
          'status', COALESCE(v_identity ->> 'error_code', 'identity_refused'),
          'error', COALESCE(v_identity ->> 'error', 'Signup Bonus Identity Refused'),
          'amount', 0
        );
      END IF;

      v_payment := public.fn_promo_disburse(
        'union', v_union, 'player', p_user_id, v_amount,
        format('Signup Bonus - 25 free chips from the Midway Union in %s', COALESCE(v_club_name, 'your club')),
        v_club, v_op
      );
      IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION '%', COALESCE(v_payment ->> 'error', 'Signup Bonus Credit Was Refused')
          USING ERRCODE = 'PPT02';
      END IF;
      v_err := NULL;
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state = '55P03' AND v_try < 8 THEN
        PERFORM pg_sleep(0.15);
        CONTINUE;
      END IF;
      EXIT;
    END;
  END LOOP;

  IF v_err IS NOT NULL THEN
    INSERT INTO public.sp_signup_welcome_back_awards AS a
      (user_id, signed_up_at, status, amount, union_id, club_id, op_id, email, phone, last_error, failed_at)
    VALUES
      (p_user_id, v_human.created_at, 'failed', v_amount, v_union, v_club, v_op, v_email,
       NULLIF(btrim(v_profile.phone), ''), 'signup bonus: ' || v_err, clock_timestamp())
    ON CONFLICT (user_id) DO UPDATE
      SET status = 'failed',
          last_error = EXCLUDED.last_error,
          failed_at = EXCLUDED.failed_at,
          updated_at = clock_timestamp()
      WHERE a.status <> 'awarded';
    RETURN jsonb_build_object('success', false, 'status', 'disburse_refused', 'error', v_err, 'amount', 0);
  END IF;

  INSERT INTO public.sp_signup_welcome_back_awards AS a
    (user_id, signed_up_at, status, amount, union_id, club_id, op_id, transaction_id, awarded_at, email, phone, last_error)
  VALUES
    (p_user_id, v_human.created_at, 'awarded',
     COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
     v_union, v_club, v_op,
     NULLIF(v_payment ->> 'transaction_id', '')::uuid,
     clock_timestamp(), v_email, NULLIF(btrim(v_profile.phone), ''), NULL)
  ON CONFLICT (user_id) DO UPDATE
    SET status = 'awarded',
        amount = EXCLUDED.amount,
        union_id = EXCLUDED.union_id,
        club_id = EXCLUDED.club_id,
        op_id = EXCLUDED.op_id,
        transaction_id = EXCLUDED.transaction_id,
        awarded_at = EXCLUDED.awarded_at,
        email = EXCLUDED.email,
        phone = EXCLUDED.phone,
        last_error = NULL,
        failed_at = NULL,
        updated_at = clock_timestamp();

  IF NOT COALESCE((v_payment ->> 'replayed')::boolean, false) THEN
    v_clean := COALESCE(NULLIF(v_payment ->> 'recipient_after', '')::numeric, v_amount) <= v_amount
      AND COALESCE((SELECT cm.promo_balance FROM public.club_members cm
                     WHERE cm.club_id = v_club AND cm.user_id = p_user_id), 0) <= 0
      AND NOT EXISTS (
        SELECT 1 FROM public.chip_ledger l
         WHERE l.to_entity_id = p_user_id
           AND l.to_type IN ('player_wallet', 'promo_wallet')
           AND l.amount > 0
           AND COALESCE(l.correlation_id::text, l.metadata ->> 'op_id', '') <> v_op::text
           AND NOT (l.to_type = 'player_wallet'
                    AND smarter_private.bankroll_challenge_earned_credit(l.from_type, l.category)));
    INSERT INTO public.ca_bankroll_challenge_entries
      (user_id, club_id, started_at, time_limit_days, status, ended_reason, ended_detail, ended_at)
    VALUES (p_user_id, v_club, clock_timestamp(), 45,
            CASE WHEN v_clean THEN 'active' ELSE 'ended' END,
            CASE WHEN v_clean THEN NULL ELSE 'transfer' END,
            CASE WHEN v_clean THEN NULL ELSE 'chips_before_signup_bonus' END,
            CASE WHEN v_clean THEN NULL ELSE clock_timestamp() END)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id,
      'welcome_back_chips',
      format('25 Free Chips Added To Your %s Wallet', COALESCE(v_club_name, 'Club')),
      format('Your 25 Free Signup Chips From The Midway Union Are Ready In %s. Turn Them Into 1,000 Within 45 Days To Claim A 2,500 Chip Bonus.', COALESCE(v_club_name, 'Your Club')),
      '/hub/club-arena/bankroll-challenge',
      jsonb_build_object('amount', v_amount, 'club_id', v_club, 'club', v_club_name, 'op_id', v_op,
                         'promotion', CASE WHEN v_open THEN 'open_signup_bonus' ELSE 'kingfish_signup_bonus' END)
    );
    UPDATE public.sp_signup_welcome_back_awards
       SET notification_at = clock_timestamp(), updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    UPDATE public.sp_signup_welcome_back_awards
       SET last_error = 'notification: ' || v_err, updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_claimed' ELSE 'granted' END,
    'amount', COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
    'club_id', v_club,
    'club', v_club_name,
    'law', CASE WHEN v_open THEN 'open_signup' ELSE 'kingfish' END,
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid,
    'op_id', v_op,
    'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_sp_grant_promo_signup_chips(p_user_id uuid, p_device_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kings constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_amount numeric := round(public.fn_sp_setting('welcome_back_chips', 25), 2);
  v_amount_txt text := to_char(round(public.fn_sp_setting('welcome_back_chips', 25), 2), 'FM999999990.##');
  v_device text := lower(NULLIF(btrim(COALESCE(p_device_id, '')), ''));
  v_human record;
  v_owner uuid;
  v_requires_approval boolean;
  v_club_name text;
  v_lifecycle text;
  v_member record;
  v_active_count integer;
  v_admission jsonb;
  v_previous_source text := coalesce(current_setting('app.club_membership_source', true), '');
  v_previous_lifecycle text := coalesce(current_setting('app.club_membership_lifecycle_write', true), '');
  v_op uuid;
  v_identity jsonb;
  v_payment jsonb;
  v_err text;
  v_email text;
  v_phone text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_grant_promo_signup_chips is service_role only' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'error', 'User ID is required');
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'error', 'Platform maintenance in progress');
  END IF;

  -- Serialize with all signup promo and membership operations for this player.
  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));

  -- Retry only existing failed intent before returning an already-paid result.
  PERFORM public.fn_club_invite_emit_joined(j.club_id,p_user_id)
    FROM smarter_private.club_invite_join_notifications j
   WHERE j.member_user_id=p_user_id AND j.state IN ('pending','failed');

  -- Already awarded under the single lifetime guard.
  IF EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
     WHERE a.user_id = p_user_id AND a.status = 'awarded'
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;

  -- Must be a verified-phone real human account (excludes horses, anon, disposable/internal test domains).
  SELECT h.id, h.username, h.created_at, h.phone_verified
    INTO v_human
    FROM smarter_private.sp_real_humans h
   WHERE h.id = p_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible_account', 'amount', 0);
  END IF;

  IF v_human.phone_verified IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
  END IF;

  -- Signup promo chips are strictly for brand-new players who have never played a hand or received chips.
  IF public.fn_sp_player_has_played(p_user_id) OR public.fn_sp_player_has_received_chips(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_active_player', 'amount', 0);
  END IF;

  -- NEW_PLAYERS_ONLY_20261203 (Dan, 2026-12-03 14:02 America/Chicago): "INSURE
  -- THAT NO OLD PLAYERS GET THIS 25 CREDITED TO THEM, ONLY NEW PLAYERS". An
  -- account older than this promotion (2026-11-23 Chicago), read from
  -- auth.users as well as the profile, is not a signup through it. Refused
  -- before any write.
  IF COALESCE((SELECT LEAST(p.created_at, u.created_at)
                 FROM public.profiles p JOIN auth.users u ON u.id = p.id
                WHERE p.id = p_user_id) < '2026-11-23 06:00:00+00'::timestamptz, true) THEN
    RETURN jsonb_build_object('success', false, 'status', 'existing_player', 'amount', 0);
  END IF;

  -- Record the install UUID before fn_ca_signup_promo_claim_identity checks anti_cheat_device_sightings,
  -- because /hub/verify-phone runs in World Hub right before the player enters the Club Arena SPA.
  IF v_device IS NOT NULL
     AND v_device ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    INSERT INTO public.anti_cheat_device_sightings AS s
      (user_id, device_id, ip, user_agent, first_seen, last_seen, hits)
    VALUES (p_user_id, v_device, '', 'verify-phone-promo-signup', now(), now(), 1)
    ON CONFLICT (user_id, device_id, ip) DO UPDATE
      SET last_seen = now(),
          hits = s.hits + 1
      WHERE s.last_seen < now() - interval '5 minutes';
  END IF;

  -- NEW_PLAYERS_ONLY_20261203: a new account on a phone number or device an
  -- older account already uses is an existing player. Asked only now, after
  -- this request's device is on record: verify-phone runs before the player
  -- has opened Club Arena, so the device was unknown a moment ago. Refused
  -- before any membership or chip write.
  -- OWNER_REVIEW_20261203 (Dan, 2026-12-03 16:23): the owner may rule on a
  -- signup this check refuses. Approved skips this one check; the account-age
  -- refusal above is never reviewed. Denied is refused by name.
  IF (SELECT r.decision FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id) = 'denied' THEN
    RETURN jsonb_build_object('success', false, 'status', 'review_denied', 'amount', 0);
  END IF;
  IF (SELECT r.decision FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id) IS DISTINCT FROM 'approved'
     AND public.fn_ca_signup_bonus_existing_player(p_user_id) IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'existing_player', 'amount', 0);
  END IF;

  -- Ensure active membership in KINGS CLUB (25450) so the 25 chips land directly in their KINGS CLUB wallet.
  SELECT c.owner_id, COALESCE(c.requires_approval, false), c.name,
         COALESCE(to_jsonb(c) ->> 'lifecycle_status', 'active')
    INTO v_owner, v_requires_approval, v_club_name, v_lifecycle
    FROM public.clubs c
   WHERE c.id = v_kings;

  IF NOT FOUND OR v_lifecycle = 'retired' THEN
    RETURN jsonb_build_object('success', false, 'status', 'club_unavailable', 'amount', 0);
  END IF;

  SELECT cm.status, COALESCE(cm.membership_lifecycle_status::text, 'active') AS lifecycle_status, cm.role
    INTO v_member
    FROM public.club_members cm
   WHERE cm.club_id = v_kings AND cm.user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    IF p_user_id IS DISTINCT FROM v_owner THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
      v_admission := public.fn_ca_commerce_admit('club', v_kings, 'join_member', 'fn_sp_grant_promo_signup_chips', p_user_id);
      IF NOT COALESCE((v_admission ->> 'allowed')::boolean, true) THEN
        RETURN jsonb_build_object('success', false, 'status', 'commerce_refused', 'error', v_admission ->> 'message', 'amount', 0);
      END IF;
    END IF;

    PERFORM set_config('app.club_membership_source', 'join_club', true);
    BEGIN
      INSERT INTO public.club_members
        (club_id, user_id, role, status, tier, rank_level, orange_ball_status, chip_balance, agent_id)
      VALUES
        (v_kings, p_user_id,
         CASE WHEN p_user_id = v_owner THEN 'owner' ELSE 'player' END,
         CASE WHEN p_user_id = v_owner OR NOT v_requires_approval THEN 'active' ELSE 'pending' END,
         'bronze', 0, 'cold', 0,
         CASE WHEN p_user_id = v_owner THEN NULL
              ELSE COALESCE(public.fn_club_recorded_upline(v_kings, p_user_id), v_owner) END)
      ON CONFLICT (club_id, user_id) DO NOTHING;
      IF FOUND THEN
        PERFORM smarter_private.remember_club_referral(v_kings,p_user_id,
          smarter_private.club_placement_referrer(v_kings,p_user_id),public.fn_club_recorded_upline(v_kings,p_user_id));
      END IF;
      PERFORM set_config('app.club_membership_source', v_previous_source, true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.club_membership_source', v_previous_source, true);
      RAISE;
    END;
  ELSIF v_member.lifecycle_status = 'departed' THEN
    IF p_user_id IS DISTINCT FROM v_owner THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
    END IF;
    PERFORM set_config('app.club_membership_source', 'join_club', true);
    PERFORM set_config('app.club_membership_lifecycle_write', 'rejoin', true);
    BEGIN
      UPDATE public.club_members cm
         SET membership_lifecycle_status = 'active',
             status = CASE WHEN p_user_id = v_owner OR NOT v_requires_approval THEN 'active' ELSE 'pending' END,
             is_active = true,
             departed_at = NULL,
             departed_by = NULL,
             departure_reason = NULL,
             updated_at = clock_timestamp()
       WHERE cm.club_id = v_kings
         AND cm.user_id = p_user_id
         AND cm.membership_lifecycle_status = 'departed';
      PERFORM set_config('app.club_membership_source', v_previous_source, true);
      PERFORM set_config('app.club_membership_lifecycle_write', v_previous_lifecycle, true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.club_membership_source', v_previous_source, true);
      PERFORM set_config('app.club_membership_lifecycle_write', v_previous_lifecycle, true);
      RAISE;
    END;
  END IF;

  -- The authoritative membership door emits the same event even when no
  -- manual join or typed invite code was involved. Existing old memberships
  -- without a pending receipt are not a historical broadcast.
  PERFORM public.fn_club_invite_emit_joined(v_kings,p_user_id)
    FROM public.club_members cm
   WHERE cm.club_id=v_kings AND cm.user_id=p_user_id
     AND (cm.created_at>now()-interval '1 hour' OR EXISTS (
       SELECT 1 FROM smarter_private.club_invite_join_notifications j
        WHERE j.club_id=v_kings AND j.member_user_id=p_user_id AND j.state IN ('pending','failed')));

  IF NOT EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = v_kings
       AND cm.user_id = p_user_id
       AND cm.role = 'player'
       AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'membership_not_active_player', 'amount', 0);
  END IF;

  v_op := md5('signup-welcome-back:' || p_user_id::text)::uuid;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;
  SELECT NULLIF(btrim(p.phone), '') INTO v_phone FROM public.profiles p WHERE p.id = p_user_id;

  -- Claim verified-phone + device identity and disburse 25 chips in one atomic
  -- subtransaction so any disbursement refusal rolls back the identity claim.
  BEGIN
    v_identity := public.fn_ca_signup_promo_claim_identity(p_user_id, v_op);
    IF COALESCE((v_identity ->> 'success')::boolean, false) IS NOT TRUE THEN
      RETURN jsonb_build_object(
        'success', false,
        'status', COALESCE(v_identity ->> 'error_code', 'identity_refused'),
        'error', COALESCE(v_identity ->> 'error', 'Signup Promo Identity Refused'),
        'amount', 0
      );
    END IF;

    v_payment := public.fn_promo_disburse(
      'union',
      v_union,
      'player',
      p_user_id,
      v_amount,
      format('Promotional Signup Bonus - %s free chips from the Midway Union in %s', v_amount_txt, COALESCE(v_club_name, 'KINGS CLUB')),
      v_kings,
      v_op
    );

    IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION '%', COALESCE(v_payment ->> 'error', 'Signup Promo Credit Was Refused')
        USING ERRCODE = 'PPT02';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    RETURN jsonb_build_object('success', false, 'status', 'disburse_refused', 'error', v_err, 'amount', 0);
  END;

  INSERT INTO public.sp_signup_welcome_back_awards AS a
    (user_id, signed_up_at, status, amount, union_id, club_id, op_id, transaction_id, awarded_at, email, phone, last_error)
  VALUES
    (p_user_id, v_human.created_at, 'awarded',
     COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
     v_union, v_kings, v_op,
     NULLIF(v_payment ->> 'transaction_id', '')::uuid,
     clock_timestamp(), v_email, v_phone, NULL)
  ON CONFLICT (user_id) DO UPDATE
    SET status = 'awarded',
        amount = EXCLUDED.amount,
        union_id = EXCLUDED.union_id,
        club_id = EXCLUDED.club_id,
        op_id = EXCLUDED.op_id,
        transaction_id = EXCLUDED.transaction_id,
        awarded_at = EXCLUDED.awarded_at,
        email = EXCLUDED.email,
        phone = EXCLUDED.phone,
        last_error = NULL,
        failed_at = NULL,
        updated_at = clock_timestamp();

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id,
      'welcome_back_chips',
      format('%s Free Chips Added To Your %s Wallet', v_amount_txt, COALESCE(v_club_name, 'KINGS CLUB')),
      format('Your %s promotional free chips from the Midway Union are ready in %s. Sit down and play your first hand.', v_amount_txt, COALESCE(v_club_name, 'KINGS CLUB')),
      '/hub/club-arena/?welcome=chips',
      jsonb_build_object('amount', v_amount, 'club_id', v_kings, 'club', v_club_name, 'op_id', v_op, 'promotion', 'promo_signup_campaign')
    );
    UPDATE public.sp_signup_welcome_back_awards
       SET notification_at = clock_timestamp(), updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    UPDATE public.sp_signup_welcome_back_awards
       SET last_error = 'notification: ' || v_err, updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_claimed' ELSE 'granted' END,
    'amount', COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
    'club_id', v_kings,
    'club_code', 25450,
    'club', COALESCE(v_club_name, 'KINGS CLUB'),
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid,
    'op_id', v_op,
    'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.tr_referral_recorded_settles_referral()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
    BEGIN
        PERFORM public.fn_club_membership_lock(NEW.referee_id);
        UPDATE public.club_members cm
           SET agent_id = smarter_private.remember_club_referral(cm.club_id,cm.user_id,
             smarter_private.club_placement_referrer(cm.club_id,cm.user_id),public.fn_club_recorded_upline(cm.club_id,cm.user_id)), updated_at = now()
         WHERE cm.user_id = NEW.referee_id
           AND public.fn_club_new_member_is_unplaced(cm.club_id, cm.user_id)
           AND public.fn_club_recorded_upline(cm.club_id, cm.user_id) IS NOT NULL
           AND public.fn_club_recorded_upline(cm.club_id, cm.user_id) IS DISTINCT FROM cm.agent_id;
    EXCEPTION WHEN OTHERS THEN
        -- A referral is never lost because the placement could not be made.
        RAISE WARNING 'referral placement for % failed: % (%)', NEW.referee_id, SQLERRM, SQLSTATE;
    END;
    -- A recorded referral can arrive after automatic membership. This original
    -- event completes its notification intent without changing placement or financial state.
    PERFORM public.fn_club_invite_emit_joined(cm.club_id,NEW.referee_id)
      FROM public.club_members cm
     WHERE cm.user_id=NEW.referee_id
       AND (cm.created_at>now()-interval '1 hour'
            OR (NEW.created_at>now()-interval '1 hour' AND NEW.created_at>=cm.created_at)
            OR EXISTS (
         SELECT 1 FROM smarter_private.club_invite_join_notifications j
          WHERE j.club_id=cm.club_id AND j.member_user_id=cm.user_id AND j.state IN ('pending','failed')));
    IF current_setting('ca.settling_referral', true) IS DISTINCT FROM NEW.referee_id::text THEN
        BEGIN
            PERFORM public.fn_settle_signup_referral(NEW.referee_id);
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'referral settlement for % failed: % (%)', NEW.referee_id, SQLERRM, SQLSTATE;
        END;
    END IF;
    RETURN NULL;
END;
$function$;


-- Explicitly preserve the inspected production ACLs of all replaced public
-- entry points. Signup promo/notifier internals remain service-only; the three
-- authenticated join/claim/redeem APIs keep their existing caller authorization.
REVOKE ALL ON FUNCTION public.fn_club_invite_notify(uuid,text,text,text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_invite_notify(uuid,text,text,text,text,jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_bonus(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_sp_grant_promo_signup_chips(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_grant_promo_signup_chips(uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.fn_join_club_atomic(text,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_join_club_atomic(text,uuid,text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_club_invite_claim(text,text,timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_invite_claim(text,text,timestamp with time zone) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_redeem_club_invite_code(uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_redeem_club_invite_code(uuid,uuid,text) TO authenticated, service_role;

DO $entrypoint_acl_proof$
DECLARE v_entry record; v_oid regprocedure;
BEGIN
  FOR v_entry IN SELECT * FROM (VALUES
    ('public.fn_club_invite_notify(uuid,text,text,text,text,jsonb)',false),
    ('public.fn_ca_signup_bonus(uuid)',false),
    ('public.fn_sp_grant_promo_signup_chips(uuid,text)',false),
    ('public.fn_join_club_atomic(text,uuid,text)',true),
    ('public.fn_club_invite_claim(text,text,timestamp with time zone)',true),
    ('public.fn_redeem_club_invite_code(uuid,uuid,text)',true)
  ) AS e(signature,authenticated_execute)
  LOOP
    v_oid:=to_regprocedure(v_entry.signature);
    IF v_oid IS NULL OR has_function_privilege('anon',v_oid,'EXECUTE')
       OR has_function_privilege('authenticated',v_oid,'EXECUTE') IS DISTINCT FROM v_entry.authenticated_execute
       OR NOT has_function_privilege('service_role',v_oid,'EXECUTE') THEN
      RAISE EXCEPTION 'club_invite_entrypoint_acl_changed: %',v_entry.signature;
    END IF;
  END LOOP;
END;
$entrypoint_acl_proof$;


-- Refused-input probes execute every changed PL/pgSQL definer before commit.
-- Their sentinel subtransactions always unwind; no synthetic account, club,
-- wallet, reward, notification or external delivery is created.

-- @probe-for: public.fn_club_invite_emit_joined
DO $probe_emit$
BEGIN
  IF public.fn_club_invite_emit_joined(NULL::uuid,NULL::uuid) IS NOT NULL THEN
    RAISE EXCEPTION 'club_invite_emit_null_input_not_refused';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_emit$;

-- @probe-for: public.fn_club_invite_notify
DO $probe_notify$
BEGIN
  PERFORM public.fn_club_invite_notify(
    NULL::uuid,'club_invite_signup','Retired Event','Retired Event',NULL,'{}'::jsonb);
  PERFORM public.fn_club_invite_notify(
    NULL::uuid,'club_invite_verified','Retired Event','Retired Event',NULL,'{}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_notify$;

-- @probe-for: public.fn_join_club_atomic
DO $probe_join$
BEGIN
  BEGIN
    PERFORM public.fn_join_club_atomic(NULL::text,NULL::uuid,NULL::text);
    RAISE EXCEPTION 'club_join_missing_auth_or_request_not_refused';
  EXCEPTION WHEN SQLSTATE '28000' OR SQLSTATE '22023' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_join$;

-- @probe-for: public.fn_club_invite_claim
DO $probe_claim$
DECLARE v_result jsonb;
BEGIN
  BEGIN
    v_result:=public.fn_club_invite_claim('invalid!',NULL::text,NULL::timestamptz);
    IF v_result->>'code' IS DISTINCT FROM 'invalid_code' THEN
      RAISE EXCEPTION 'club_invite_invalid_claim_not_refused';
    END IF;
  EXCEPTION WHEN SQLSTATE '28000' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_claim$;

-- @probe-for: public.fn_redeem_club_invite_code
DO $probe_redeem$
DECLARE v_result jsonb;
BEGIN
  v_result:=public.fn_redeem_club_invite_code(NULL::uuid,NULL::uuid,''::text);
  IF v_result->>'code' IS DISTINCT FROM 'empty_code' THEN
    RAISE EXCEPTION 'club_invite_empty_redemption_not_refused';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_redeem$;

-- @probe-for: public.fn_ca_signup_bonus
DO $probe_signup_bonus$
DECLARE v_result jsonb;
BEGIN
  BEGIN
    v_result:=public.fn_ca_signup_bonus(NULL::uuid);
    IF v_result->>'status' IS DISTINCT FROM 'invalid_user' THEN
      RAISE EXCEPTION 'signup_bonus_invalid_user_not_refused';
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_signup_bonus$;

-- @probe-for: public.fn_sp_grant_promo_signup_chips
DO $probe_signup_promo$
DECLARE v_result jsonb;
BEGIN
  BEGIN
    v_result:=public.fn_sp_grant_promo_signup_chips(NULL::uuid,NULL::text);
    IF v_result->>'status' IS DISTINCT FROM 'invalid_user' THEN
      RAISE EXCEPTION 'signup_promo_invalid_user_not_refused';
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_signup_promo$;

DO $emitter_acl_proof$
BEGIN
  IF has_function_privilege('anon','public.fn_club_invite_emit_joined(uuid,uuid)','EXECUTE')
     OR has_function_privilege('authenticated','public.fn_club_invite_emit_joined(uuid,uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.fn_club_invite_emit_joined(uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'club_invite_join_notification_execute_grants_invalid';
  END IF;
END;
$emitter_acl_proof$;

COMMIT;
