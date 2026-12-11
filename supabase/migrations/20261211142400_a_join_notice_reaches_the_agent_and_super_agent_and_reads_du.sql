-- A club join from an invite also tells the new member's agent and super agent,
-- and the referral recipient reads durable recorded evidence, not the clock.
--
-- Owner request (December 11, item 14): when a player joins (or asks to join)
-- from an invite, also tell the agent and the super agent responsible for that
-- player. The December 2 rule stays: the inviter gets exactly one notice.
--
-- 1. Upline notices. The upline is read from the recorded hierarchy only:
--    the member's own club_members.agent_id (their agent), then that agent's
--    club_members.agent_id (the super agent). Each level must hold an active
--    agents row in the same club and an active membership; the club owner is
--    the top of every tree and is never an upline level, matching
--    ca_club_member_upline_chain. Nobody is guessed. An upline who is also
--    the inviter or the member gets no second notice. Each distinct upline
--    gets exactly one notice per join, with its own durable receipt row in
--    smarter_private.club_invite_join_notifications (PK club, member,
--    recipient) and the same stable identity rule as the inviter's notice.
--    Upline notices are created only by the call that first records the
--    inviter's receipt, so a later staff reassignment or a replay never tells
--    a new agent about an old join; a failed upline receipt is retried by the
--    original event exactly like the inviter's. The notice uses the existing
--    club_invite_joined type and push event, so the dispatcher's existing
--    preference, consent and quiet-hour gates apply unchanged.
--
-- 2. Durable referral evidence. The recipient's referral branch accepted a
--    referral only while cm.created_at or r.created_at was within one hour of
--    now(). Two Kings Club referees on Dec 10 (referrer number 1025139) have
--    a recorded automatic placement and a completed referral, but their first
--    emit never ran, and after an hour nothing could recover them. A recorded
--    smarter_private.club_referral_placements row now names the referrer for
--    the 30-day attribution horizon, and an ordinary recorded referral is
--    accepted for 30 days after the membership when it was recorded no later
--    than an hour after the join, or is the authentic delayed signup referral.
--    Blocked attributions and self-referral are refused exactly as before, and
--    a member who owns the club (created it) is never an invite join.
--
-- No membership, placement, admission or financial state is changed. No cron,
-- watcher or backfill runs here. The finite recovery of the missing notices
-- since Dec 3 is scripts/ops/recover-missing-join-notices-20261211.sql.
--
-- @live-proof: SELECT to_regprocedure('smarter_private.club_invite_join_upline_recipients(uuid,uuid,uuid)') IS NOT NULL AND to_regprocedure('smarter_private.club_invite_join_deliver(uuid,uuid,uuid,text,uuid)') IS NOT NULL AND NOT has_function_privilege('authenticated','smarter_private.club_invite_join_deliver(uuid,uuid,uuid,text,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_club_invite_emit_joined(uuid,uuid)','EXECUTE') AND (SELECT prosrc LIKE '%club_referral_placements%' FROM pg_proc WHERE oid='smarter_private.club_invite_join_notification_recipient(uuid,uuid)'::regprocedure) AS ok;

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE v_expected record; v_oid regprocedure;
BEGIN
  FOR v_expected IN
    SELECT * FROM (VALUES
      ('public.fn_club_invite_emit_joined(uuid,uuid)','2a8298d2616e5d5eb12bf77379c9b72c'),
      ('smarter_private.club_invite_join_notification_recipient(uuid,uuid)','2f7cfeb4922d4932d9f0bde8cc566355')
    ) AS e(signature, body_md5)
  LOOP
    v_oid := to_regprocedure(v_expected.signature);
    IF v_oid IS NULL OR md5(pg_get_functiondef(v_oid)) IS DISTINCT FROM v_expected.body_md5 THEN
      RAISE EXCEPTION 'club_invite_upline_notification_preimage_changed: %',v_expected.signature
        USING ERRCODE='55000';
    END IF;
  END LOOP;
END;
$preimage$;

-- Durable relationship of each receipt's recipient to the member. Existing
-- rows are inviter receipts. Metadata-only column on a small private table.
ALTER TABLE smarter_private.club_invite_join_notifications
  ADD COLUMN recipient_role text NOT NULL DEFAULT 'inviter'
  CONSTRAINT club_invite_join_notifications_recipient_role_check
  CHECK (recipient_role IN ('inviter','agent','super_agent'));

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
      -- The automatic placement receipt is the durable record that this
      -- membership was placed from this referrer. It is deleted when the
      -- placement is refused or superseded, so it never outlives its evidence.
      WHEN pl.referrer_id IS NOT NULL AND (
          cm.created_at > now() - interval '30 days'
          OR EXISTS (
            SELECT 1 FROM smarter_private.club_invite_join_notifications j
             WHERE j.club_id = cm.club_id AND j.member_user_id = cm.user_id
               AND j.recipient_user_id = pl.referrer_id
          ))
        THEN pl.referrer_id
      WHEN (cm.created_at > now() - interval '30 days' AND (
          -- An ordinary recorded referral that existed by the time of the join
          -- (an hour of slack for the referral trigger landing just after it).
          r.created_at IS NULL OR r.created_at <= cm.created_at + interval '1 hour'
          -- Email confirmation can record the real signup referral hours after
          -- automatic membership. Accept that original event within the same
          -- 30-day attribution horizon, never an unrelated old club membership.
          OR (r.created_at <= p.created_at + interval '30 days'
              AND cm.created_at >= p.created_at
              AND cm.created_at <= p.created_at + interval '1 hour')))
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
    LEFT JOIN smarter_private.club_referral_placements pl
      ON pl.club_id = cm.club_id AND pl.user_id = cm.user_id
    WHERE cm.club_id = p_club_id AND cm.user_id = p_user_id
      AND cm.status IN ('pending','active','approved','automatic')
      AND COALESCE(cm.is_active, true)
      AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
      AND NOT COALESCE(cm.is_bot, false) AND NOT COALESCE(p.is_horse, false)
      -- Creating your own club is not joining from an invite (Dec 11: a
      -- referred player who created a club read as his referrer's join).
      AND COALESCE(cm.role, 'player') <> 'owner'
      AND NOT EXISTS (SELECT 1 FROM public.clubs c
                       WHERE c.id = cm.club_id AND c.owner_id = cm.user_id)
  )
  SELECT e.recipient FROM evidence e
   WHERE e.recipient IS NOT NULL AND e.recipient <> p_user_id
     AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = e.recipient)
$function$;
REVOKE ALL ON FUNCTION smarter_private.club_invite_join_notification_recipient(uuid,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.club_invite_join_notification_recipient(uuid,uuid)
  TO service_role;

-- The member's recorded agent and that agent's recorded agent, in that club.
-- Read-only. The inviter, the member and the club owner are never returned.
CREATE OR REPLACE FUNCTION smarter_private.club_invite_join_upline_recipients(
  p_club_id uuid, p_user_id uuid, p_inviter_id uuid
) RETURNS TABLE (recipient_user_id uuid, upline_role text)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
  WITH club AS (
    SELECT c.owner_id FROM public.clubs c WHERE c.id = p_club_id
  ), level1 AS (
    -- The member's recorded agent. The owner is the top of the tree, so a
    -- member placed directly under the owner has no agent level at all.
    SELECT u.user_id, u.agent_id,
           u.status IN ('active','approved','automatic') AND COALESCE(u.is_active, true)
             AND COALESCE(u.membership_lifecycle_status::text, 'active') = 'active'
             AND EXISTS (SELECT 1 FROM public.agents ag WHERE ag.club_id = p_club_id
                          AND ag.user_id = u.user_id AND ag.status = 'active') AS eligible
      FROM public.club_members m
      JOIN public.club_members u ON u.club_id = p_club_id AND u.user_id = m.agent_id
     WHERE m.club_id = p_club_id AND m.user_id = p_user_id
       AND u.user_id <> p_user_id
       AND u.user_id IS DISTINCT FROM (SELECT owner_id FROM club)
  ), level2 AS (
    -- That agent's own recorded agent, read even when the agent level itself
    -- is suspended: the super agent remains responsible for the downline.
    SELECT s.user_id,
           s.status IN ('active','approved','automatic') AND COALESCE(s.is_active, true)
             AND COALESCE(s.membership_lifecycle_status::text, 'active') = 'active'
             AND EXISTS (SELECT 1 FROM public.agents ag WHERE ag.club_id = p_club_id
                          AND ag.user_id = s.user_id AND ag.status = 'active') AS eligible
      FROM level1 l
      JOIN public.club_members s ON s.club_id = p_club_id AND s.user_id = l.agent_id
     WHERE s.user_id <> p_user_id AND s.user_id <> l.user_id
       AND s.user_id IS DISTINCT FROM (SELECT owner_id FROM club)
  ), chain AS (
    SELECT user_id, 'agent'::text AS upline_role, 1 AS depth FROM level1 WHERE eligible
    UNION ALL
    SELECT user_id, 'super_agent'::text, 2 FROM level2 WHERE eligible
  )
  SELECT ch.user_id, ch.upline_role FROM chain ch
   WHERE ch.user_id IS DISTINCT FROM p_inviter_id
     AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = ch.user_id)
   ORDER BY ch.depth
$function$;
REVOKE ALL ON FUNCTION smarter_private.club_invite_join_upline_recipients(uuid,uuid,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.club_invite_join_upline_recipients(uuid,uuid,uuid)
  TO service_role;

-- One recipient's durable notice for one join: receipt, notification and push
-- succeed together or leave a failed receipt and an operational alert. This is
-- the December 10 delivery body, unchanged except that the recipient and its
-- relationship to the member are parameters.
CREATE OR REPLACE FUNCTION smarter_private.club_invite_join_deliver(
  p_club_id uuid, p_user_id uuid, p_recipient uuid, p_role text, p_inviter_id uuid
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_member public.club_members%ROWTYPE;
  v_receipt smarter_private.club_invite_join_notifications%ROWTYPE;
  v_recipient uuid := p_recipient;
  v_role text := COALESCE(p_role, 'inviter');
  v_notification uuid;
  v_outbox uuid;
  v_alias text;
  v_inviter_alias text;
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
  IF p_club_id IS NULL OR p_user_id IS NULL OR v_recipient IS NULL OR v_recipient = p_user_id THEN
    RETURN NULL;
  END IF;
  IF v_role NOT IN ('inviter','agent','super_agent') THEN
    RAISE EXCEPTION 'club_invite_join_notification_role_unknown: %', v_role USING ERRCODE = '22023';
  END IF;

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
    (club_id, member_user_id, recipient_user_id, notification_id, recipient_role)
  VALUES (p_club_id, p_user_id, v_recipient, v_notification, v_role)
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
  -- The role recorded with the original event names the relationship.
  v_role := v_receipt.recipient_role;
  v_had_failure := v_receipt.state = 'failed';
  UPDATE smarter_private.club_invite_join_notifications
     SET state = 'pending', attempts = attempts + 1,
         last_attempt_at = clock_timestamp(), updated_at = clock_timestamp(),
         last_error = NULL, last_sqlstate = NULL, queued_at = NULL
   WHERE club_id = p_club_id AND member_user_id = p_user_id AND recipient_user_id = v_recipient;

  BEGIN
    SELECT COALESCE(NULLIF(btrim(p.alias), ''), NULLIF(btrim(p.username), ''), 'A New Player')
      INTO v_alias FROM public.profiles p WHERE p.id = p_user_id;
    SELECT COALESCE(NULLIF(btrim(p.alias), ''), NULLIF(btrim(p.username), ''))
      INTO v_inviter_alias FROM public.profiles p WHERE p.id = p_inviter_id;
    SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = p_club_id;
    SELECT COALESCE(a.joined_at, v_member.joined_at, v_member.created_at)
      INTO v_event_at FROM public.club_invite_attributions a
     WHERE a.club_id = p_club_id AND a.user_id = p_user_id;
    v_event_at := COALESCE(v_event_at, v_member.joined_at, v_member.created_at);
    v_recovered := v_event_at < now() - interval '30 minutes';
    IF v_role = 'inviter' THEN
      v_title := CASE WHEN v_member.status = 'pending'
        THEN 'Your Invite Requested To Join' ELSE 'Your Invite Joined The Club' END;
      v_message := COALESCE(v_alias, 'A New Player') ||
        CASE WHEN v_member.status = 'pending' THEN ' Requested To Join ' ELSE ' Joined ' END ||
        COALESCE(v_club_name, 'Your Club') || ' From Your Invite.';
    ELSE
      v_title := CASE WHEN v_member.status = 'pending'
        THEN 'A Player In Your Downline Requested To Join'
        ELSE 'A Player In Your Downline Joined The Club' END;
      v_message := COALESCE(v_alias, 'A New Player') ||
        CASE WHEN v_member.status = 'pending' THEN ' Requested To Join ' ELSE ' Joined ' END ||
        COALESCE(v_club_name, 'Your Club') ||
        CASE WHEN v_inviter_alias IS NOT NULL
          THEN ' From ' || v_inviter_alias || '''s Invite.' ELSE ' From An Invite.' END;
    END IF;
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
      'recipient_role', v_role, 'inviter_id', p_inviter_id,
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
          'recipient_user_id',v_recipient,'recipient_role',v_role,'notification_id',v_notification,
          'sqlstate',v_sqlstate,'error',left(v_error,1000),
          'summary','A club join committed but its ' || replace(v_role,'_',' ') ||
            ' notification needs the original event retried.'));
    EXCEPTION WHEN OTHERS THEN
      -- The failed receipt remains authoritative even when alert intake also
      -- fails. The original request still returns no notification receipt.
      RAISE WARNING 'club_invite_join_notification_alert_failed for % SQLSTATE=%',v_notification,SQLSTATE;
    END;
    RETURN NULL;
  END;

  IF v_had_failure THEN
    BEGIN
      -- Resolve this producer's original failure row. Preserve its original
      -- error, summary, received time and delivery count as evidence.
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
REVOKE ALL ON FUNCTION smarter_private.club_invite_join_deliver(uuid,uuid,uuid,text,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.club_invite_join_deliver(uuid,uuid,uuid,text,uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public.fn_club_invite_emit_joined(
  p_club_id uuid, p_user_id uuid
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_recipient uuid;
  v_first_event boolean;
  v_result uuid;
  v_upline record;
  v_retry record;
BEGIN
  IF p_club_id IS NULL OR p_user_id IS NULL THEN RETURN NULL; END IF;

  -- One join event at a time, including independent requests and an invite
  -- claim that arrives after the automatic membership was created.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('club-invite-joined:' || p_club_id::text || ':' || p_user_id::text, 20261210));
  v_recipient := smarter_private.club_invite_join_notification_recipient(p_club_id, p_user_id);
  IF v_recipient IS NULL THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.club_members
                  WHERE club_id = p_club_id AND user_id = p_user_id) THEN
    RETURN NULL;
  END IF;

  -- The first call that records the inviter's receipt is the join event. Only
  -- that call reads the upline, so a replay or a later reassignment never
  -- tells somebody about a join that happened before they were responsible.
  v_first_event := NOT EXISTS (
    SELECT 1 FROM smarter_private.club_invite_join_notifications j
     WHERE j.club_id = p_club_id AND j.member_user_id = p_user_id
       AND j.recipient_user_id = v_recipient);

  -- The inviter: exactly one notice (December 2 rule). The return value stays
  -- the inviter's notification identity, or NULL while it is not queued.
  v_result := smarter_private.club_invite_join_deliver(
    p_club_id, p_user_id, v_recipient, 'inviter', v_recipient);

  IF v_first_event THEN
    FOR v_upline IN
      SELECT u.recipient_user_id, u.upline_role
        FROM smarter_private.club_invite_join_upline_recipients(p_club_id, p_user_id, v_recipient) u
    LOOP
      PERFORM smarter_private.club_invite_join_deliver(
        p_club_id, p_user_id, v_upline.recipient_user_id, v_upline.upline_role, v_recipient);
    END LOOP;
  ELSE
    -- The original event retries its own failed or pending upline receipts.
    FOR v_retry IN
      SELECT j.recipient_user_id, j.recipient_role AS upline_role
        FROM smarter_private.club_invite_join_notifications j
       WHERE j.club_id = p_club_id AND j.member_user_id = p_user_id
         AND j.recipient_role <> 'inviter' AND j.recipient_user_id <> v_recipient
         AND j.state <> 'queued'
       ORDER BY j.created_at, j.recipient_user_id
    LOOP
      PERFORM smarter_private.club_invite_join_deliver(
        p_club_id, p_user_id, v_retry.recipient_user_id, v_retry.upline_role, v_recipient);
    END LOOP;
  END IF;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_club_invite_emit_joined(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_invite_emit_joined(uuid,uuid) TO service_role;

-- @probe-for: smarter_private.club_invite_join_deliver
DO $probe_deliver$
DECLARE v_any uuid := gen_random_uuid();
BEGIN
  IF smarter_private.club_invite_join_deliver(NULL::uuid,NULL::uuid,NULL::uuid,'inviter',NULL::uuid) IS NOT NULL
     OR smarter_private.club_invite_join_deliver(v_any,v_any,gen_random_uuid(),'agent',NULL::uuid) IS NOT NULL THEN
    RAISE EXCEPTION 'club_invite_deliver_without_member_not_refused';
  END IF;
  BEGIN
    PERFORM smarter_private.club_invite_join_deliver(v_any,gen_random_uuid(),v_any,'owner',v_any);
    RAISE EXCEPTION 'club_invite_deliver_unknown_role_not_refused';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;
  IF EXISTS (SELECT 1 FROM smarter_private.club_invite_join_upline_recipients(v_any,v_any,NULL::uuid)) THEN
    RAISE EXCEPTION 'club_invite_upline_without_member_not_empty';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_deliver$;

-- @probe-for: public.fn_club_invite_emit_joined
DO $probe_emit$
BEGIN
  IF public.fn_club_invite_emit_joined(NULL::uuid,NULL::uuid) IS NOT NULL
     OR public.fn_club_invite_emit_joined(gen_random_uuid(),gen_random_uuid()) IS NOT NULL THEN
    RAISE EXCEPTION 'club_invite_emit_without_member_not_refused';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_emit$;

COMMIT;
