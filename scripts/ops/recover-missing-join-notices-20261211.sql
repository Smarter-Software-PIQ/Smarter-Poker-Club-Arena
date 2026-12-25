-- Explicit finite recovery of every missing invite join notice since Dec 3.
-- Run once only after protected migration 20261211142400 is installed and its
-- function bodies are read back. The December 10 KingFish recovery covered one
-- recipient; production readback on Dec 11 found the same loss for other
-- inviters and for two player-number referrals (referrer 1025139) that the old
-- one-hour referral branch could no longer see.
--
-- Cohort: human memberships created after 2026-12-03 13:15:35Z (World Hub
-- #3612 merge) and before 2026-12-11 23:00:00Z, whose canonical recipient
-- (smarter_private.club_invite_join_notification_recipient) is recorded, and
-- which have neither a queued receipt nor an existing club_invite_joined
-- notice for that recipient. Counted read-only on 2026-12-11: see
-- v_expected_max below. A larger cohort refuses the whole run.
--
-- Only the inviter's notice is restored, through the canonical per-recipient
-- deliverer under the same event lock as fn_club_invite_emit_joined. The new
-- agent and super agent notices are a rule from Dec 11 onward and are not sent
-- retroactively: after this run the inviter receipt exists, so a later emit
-- of the same old join never treats it as a first event.
-- No DDL. No membership, placement, referral, reward or financial write. Each
-- restored notice carries the original join time ("Delayed Notification").
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $require_installed_source$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version='20261211142400'
  ) OR to_regprocedure('smarter_private.club_invite_join_deliver(uuid,uuid,uuid,text,uuid)') IS NULL
    OR (SELECT prosrc NOT LIKE '%club_referral_placements%' FROM pg_proc
         WHERE oid='smarter_private.club_invite_join_notification_recipient(uuid,uuid)'::regprocedure) THEN
    RAISE EXCEPTION 'club_invite_recovery_requires_verified_installed_source';
  END IF;
END;
$require_installed_source$;

DO $recover_missing_join_notices$
DECLARE
  v_expected_max constant integer := 6;
  v_rows jsonb;
  v_row record;
  v_members uuid[];
  v_notification uuid;
  v_receipt smarter_private.club_invite_join_notifications%ROWTYPE;
  v_before_memberships jsonb;
  v_before_awards jsonb;
  v_before_placements jsonb;
  v_after_memberships jsonb;
  v_after_awards jsonb;
  v_after_placements jsonb;
  v_queued integer := 0;
  v_failed integer := 0;
BEGIN
  SELECT COALESCE(jsonb_agg(jsonb_build_object('club_id',c.club_id,'user_id',c.user_id,'recipient',c.recipient)
                            ORDER BY c.club_id, c.user_id),'[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT cm.club_id, cm.user_id,
             smarter_private.club_invite_join_notification_recipient(cm.club_id, cm.user_id) AS recipient
        FROM public.club_members cm
        JOIN public.profiles p ON p.id = cm.user_id
       WHERE cm.created_at > '2026-12-03 13:15:35+00'::timestamptz
         AND cm.created_at < '2026-12-11 23:00:00+00'::timestamptz
         AND NOT COALESCE(cm.is_bot,false) AND NOT COALESCE(p.is_horse,false)
    ) c
   WHERE c.recipient IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM smarter_private.club_invite_join_notifications j
        WHERE j.club_id=c.club_id AND j.member_user_id=c.user_id
          AND j.recipient_user_id=c.recipient AND j.state='queued')
     AND NOT EXISTS (
       SELECT 1 FROM public.notifications n
        WHERE n.user_id=c.recipient AND n.type='club_invite_joined'
          AND n.data->>'club_id'=c.club_id::text
          AND (n.actor_id=c.user_id OR n.data->>'referee_id'=c.user_id::text));

  IF jsonb_array_length(v_rows) > v_expected_max THEN
    RAISE EXCEPTION 'club_invite_recovery_cohort_grew: %', jsonb_array_length(v_rows);
  END IF;
  SELECT COALESCE(array_agg(DISTINCT (e->>'user_id')::uuid),ARRAY[]::uuid[]) INTO v_members
    FROM jsonb_array_elements(v_rows) e;

  SELECT COALESCE(jsonb_agg(to_jsonb(cm) ORDER BY cm.club_id,cm.user_id),'[]'::jsonb)
    INTO v_before_memberships FROM public.club_members cm WHERE cm.user_id=ANY(v_members);
  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.user_id),'[]'::jsonb)
    INTO v_before_awards FROM public.sp_signup_welcome_back_awards a WHERE a.user_id=ANY(v_members);
  SELECT COALESCE(jsonb_agg(to_jsonb(pl) ORDER BY pl.club_id,pl.user_id),'[]'::jsonb)
    INTO v_before_placements FROM smarter_private.club_referral_placements pl WHERE pl.user_id=ANY(v_members);

  FOR v_row IN
    SELECT (e->>'club_id')::uuid AS club_id, (e->>'user_id')::uuid AS user_id,
           (e->>'recipient')::uuid AS recipient
      FROM jsonb_array_elements(v_rows) e
  LOOP
    PERFORM pg_advisory_xact_lock(
      hashtextextended('club-invite-joined:' || v_row.club_id::text || ':' || v_row.user_id::text, 20261210));
    v_notification := smarter_private.club_invite_join_deliver(
      v_row.club_id, v_row.user_id, v_row.recipient, 'inviter', v_row.recipient);
    SELECT * INTO v_receipt FROM smarter_private.club_invite_join_notifications j
     WHERE j.club_id=v_row.club_id AND j.member_user_id=v_row.user_id
       AND j.recipient_user_id=v_row.recipient;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'club_invite_recovery_receipt_missing';
    END IF;
    IF v_notification IS NOT NULL AND v_receipt.state='queued'
       AND v_receipt.notification_id=v_notification AND v_receipt.recipient_role='inviter' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.notifications n JOIN public.push_outbox o
          ON o.related_entity_id=n.id AND o.recipient_user_id=n.user_id
         AND o.event='club_invite_joined'
        WHERE n.id=v_notification AND n.user_id=v_row.recipient
          AND n.type='club_invite_joined' AND n.data->>'recovered'='true'
          AND n.data->>'club_id'=v_row.club_id::text AND n.data->>'referee_id'=v_row.user_id::text
      ) THEN
        RAISE EXCEPTION 'club_invite_recovery_delivery_not_proven';
      END IF;
      v_queued := v_queued + 1;
    ELSIF v_notification IS NULL AND v_receipt.state='failed'
       AND v_receipt.last_error IS NOT NULL AND v_receipt.last_sqlstate IS NOT NULL THEN
      v_failed := v_failed + 1;
    ELSE
      RAISE EXCEPTION 'club_invite_recovery_state_not_authoritative';
    END IF;
  END LOOP;

  -- Only inviter receipts were written: no agent or super agent notice is
  -- created retroactively for a join from before the Dec 11 rule.
  IF EXISTS (
    SELECT 1 FROM smarter_private.club_invite_join_notifications j
      JOIN jsonb_array_elements(v_rows) e
        ON j.club_id=(e->>'club_id')::uuid AND j.member_user_id=(e->>'user_id')::uuid
     WHERE j.recipient_role <> 'inviter'
       AND j.created_at >= now()
  ) THEN
    RAISE EXCEPTION 'club_invite_recovery_sent_an_upline_notice';
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(cm) ORDER BY cm.club_id,cm.user_id),'[]'::jsonb)
    INTO v_after_memberships FROM public.club_members cm WHERE cm.user_id=ANY(v_members);
  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.user_id),'[]'::jsonb)
    INTO v_after_awards FROM public.sp_signup_welcome_back_awards a WHERE a.user_id=ANY(v_members);
  SELECT COALESCE(jsonb_agg(to_jsonb(pl) ORDER BY pl.club_id,pl.user_id),'[]'::jsonb)
    INTO v_after_placements FROM smarter_private.club_referral_placements pl WHERE pl.user_id=ANY(v_members);
  IF v_before_memberships IS DISTINCT FROM v_after_memberships
     OR v_before_awards IS DISTINCT FROM v_after_awards
     OR v_before_placements IS DISTINCT FROM v_after_placements THEN
    RAISE EXCEPTION 'club_invite_recovery_changed_membership_placement_or_award';
  END IF;
  RAISE NOTICE 'Missing join notice recovery: % candidates, % queued, % failed receipts',
    jsonb_array_length(v_rows), v_queued, v_failed;
END;
$recover_missing_join_notices$;

COMMIT;
