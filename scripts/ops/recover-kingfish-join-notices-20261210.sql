-- Explicit finite recovery of the twelve evidenced missing KingFish invite join notices.
-- Run once only after protected migration 20261210191912 is installed and verified.
-- Read the durable outcome if transport acknowledgment is lost; never change IDs
-- or replay membership/referral/bonus operations. The helper owns deduplication.
-- This script has no DDL and writes only through the canonical notification helper.
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $require_installed_source$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version='20261210191912' AND name='club_invite_join_notification_receipts'
  ) OR to_regprocedure('public.fn_club_invite_emit_joined(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'club_invite_recovery_requires_verified_installed_source';
  END IF;
END;
$require_installed_source$;

-- Finite recovery requested by the owner for the twelve evidenced missing
-- KingFish notices. This does not touch other inviters or guess new membership.
-- The committed event time remains in every recovered notice's body and data.
DO $recover_known_owner_joins$
DECLARE
  v_owner constant uuid := '47965354-0e56-43ef-931c-ddaab82af765';
  v_club constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_members uuid[];
  v_member uuid;
  v_notification uuid;
  v_receipt smarter_private.club_invite_join_notifications%ROWTYPE;
  v_before_memberships jsonb;
  v_before_awards jsonb;
  v_after_memberships jsonb;
  v_after_awards jsonb;
  v_queued integer := 0;
  v_failed integer := 0;
BEGIN
  SELECT array_agg(a.user_id ORDER BY a.user_id) INTO v_members
    FROM public.club_invite_attributions a
    JOIN public.club_members cm ON cm.club_id=a.club_id AND cm.user_id=a.user_id
    JOIN public.profiles p ON p.id=a.user_id
   WHERE a.club_id=v_club AND a.inviter_id=v_owner
     AND a.status='joined' AND a.fresh_signup IS TRUE
     AND a.joined_at>'2026-12-03 13:15:35+00'::timestamptz
     AND a.joined_at<='2026-12-07 04:03:02+00'::timestamptz
     AND cm.status IN ('active','approved','automatic') AND COALESCE(cm.is_active,true)
     AND COALESCE(cm.membership_lifecycle_status::text,'active')='active'
     AND NOT COALESCE(cm.is_bot,false) AND NOT COALESCE(p.is_horse,false)
     AND NOT EXISTS (
       SELECT 1 FROM public.notifications n WHERE n.user_id=v_owner
         AND n.type='club_invite_joined' AND n.data->>'club_id'=v_club::text
         AND (n.actor_id=a.user_id OR n.data->>'referee_id'=a.user_id::text)
     );
  v_members:=COALESCE(v_members,ARRAY[]::uuid[]);
  IF cardinality(v_members)>12 THEN
    RAISE EXCEPTION 'club_invite_recovery_cohort_grew: %',cardinality(v_members);
  END IF;

  -- Only compare rows held in this transaction's stable snapshot, while still
  -- seeing our own writes. Concurrent live hands never require a member lock.
  SELECT COALESCE(jsonb_agg(to_jsonb(cm) ORDER BY cm.club_id,cm.user_id),'[]'::jsonb)
    INTO v_before_memberships FROM public.club_members cm WHERE cm.user_id=ANY(v_members);
  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.user_id),'[]'::jsonb)
    INTO v_before_awards FROM public.sp_signup_welcome_back_awards a WHERE a.user_id=ANY(v_members);

  FOREACH v_member IN ARRAY v_members LOOP
    v_notification:=public.fn_club_invite_emit_joined(v_club,v_member);
    SELECT * INTO v_receipt FROM smarter_private.club_invite_join_notifications j
     WHERE j.club_id=v_club AND j.member_user_id=v_member AND j.recipient_user_id=v_owner;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'club_invite_recovery_receipt_missing';
    END IF;
    IF v_notification IS NOT NULL AND v_receipt.state='queued'
       AND v_receipt.notification_id=v_notification THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.notifications n JOIN public.push_outbox o
          ON o.related_entity_id=n.id AND o.recipient_user_id=n.user_id
         AND o.event='club_invite_joined'
        WHERE n.id=v_notification AND n.user_id=v_owner
          AND n.type='club_invite_joined' AND n.data->>'recovered'='true'
          AND n.data->>'club_id'=v_club::text AND n.data->>'referee_id'=v_member::text
      ) THEN
        RAISE EXCEPTION 'club_invite_recovery_delivery_not_proven';
      END IF;
      v_queued:=v_queued+1;
    ELSIF v_notification IS NULL AND v_receipt.state='failed'
       AND v_receipt.last_error IS NOT NULL AND v_receipt.last_sqlstate IS NOT NULL THEN
      -- Keep the explicit failed intent and its operational alert. Installing
      -- the source is useful even if one delivery dependency remains refused.
      v_failed:=v_failed+1;
    ELSE
      RAISE EXCEPTION 'club_invite_recovery_state_not_authoritative';
    END IF;
  END LOOP;

  SELECT COALESCE(jsonb_agg(to_jsonb(cm) ORDER BY cm.club_id,cm.user_id),'[]'::jsonb)
    INTO v_after_memberships FROM public.club_members cm WHERE cm.user_id=ANY(v_members);
  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.user_id),'[]'::jsonb)
    INTO v_after_awards FROM public.sp_signup_welcome_back_awards a WHERE a.user_id=ANY(v_members);
  IF v_before_memberships IS DISTINCT FROM v_after_memberships
     OR v_before_awards IS DISTINCT FROM v_after_awards THEN
    RAISE EXCEPTION 'club_invite_recovery_changed_membership_or_financial_award';
  END IF;
  RAISE NOTICE 'Known owner join recovery: % candidates, % queued, % failed receipts',
    cardinality(v_members),v_queued,v_failed;
END;
$recover_known_owner_joins$;

COMMIT;
