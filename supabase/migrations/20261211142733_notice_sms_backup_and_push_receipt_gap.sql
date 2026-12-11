-- 20261211142733_notice_sms_backup_and_push_receipt_gap.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- TWO DELIVERY CHANNELS FOR NOTICES THAT MUST NOT BE MISSED (2026-12-11)
--
-- 1. SMS BACKUP. An important notice (the reviewed list lives in World Hub
--    src/config/smsBackupNotices.mjs and is passed in as p_rules) that no
--    device displayed within the wait gets ONE text through the existing
--    Twilio sender. The World Hub push dispatcher (pages/api/cron/push-dispatch,
--    the existing worker that drains push_outbox) asks for candidates, decides
--    consent/quiet hours, claims, sends, and finishes. This file holds only the
--    durable, idempotent state:
--      * smarter_private.notice_sms_backups: one row per push_outbox row, ever
--        (UNIQUE push_outbox_id). A row in 'sending' left by a crash is never
--        retried: Twilio has no idempotency key, so "at most one SMS" beats
--        "at least one".
--      * public.fn_notice_sms_backup_candidates: read only. A notice qualifies
--        when the push could not reach any device (skipped no_subscription, or
--        failed after every attempt), or when it was sent, carried a per-device
--        receipt (smarter_private.push_device_receipts, 20261111132958) and no
--        device recorded displayed_at. A sent row WITHOUT any minted receipt is
--        never a candidate: "no proof" is not "not displayed". Which events get
--        minted receipts is the push-proof lane's allowlist; until it covers an
--        event, only undeliverable pushes of that event fall back to SMS.
--        A notice the person already read in the bell never qualifies.
--        Consent gate in SQL: phone_verified, a phone on file, and a recipient
--        with an active non-webpush device (the Club Arena app's FCM transport
--        cannot acknowledge) is never texted for a "sent" notice.
--      * public.fn_claim_notice_sms_backup: inserts the one row (or a declined
--        row with the dispatcher's reason) under a per-recipient advisory lock
--        that enforces the daily cap.
--      * public.fn_finish_notice_sms_backup: records the provider outcome, only
--        from 'sending'.
--
-- 2. DEAD SUBSCRIPTION AT THE MOMENT OF SENDING. iPhone home-screen web push
--    subscriptions can die silently: Apple keeps answering 201 and nothing is
--    shown. 404/410 is already retired in the send path. This adds the second
--    signal, also in the send path: public.fn_note_push_accepted is called by
--    the dispatcher for every provider-accepted send. It counts accepted sends
--    since the endpoint's last service-worker receipt (last_receipt_at, written
--    by confirm_push_subscription_receipt for every displayed push) in
--    smarter_private.push_subscription_receipt_gaps, and retires a webpush
--    subscription with last_failure_reason 'no_receipt_<n>_sends' once it has
--    p_threshold accepted sends and p_min_span_hours without one receipt. The
--    World Hub silent repair treats that reason as a system retirement, so the
--    device re-subscribes on its next open when permission is still granted.
--
-- No cron, no sweep, no backfill: both run inside the existing dispatcher's
-- send pass. No foreign key or trigger is added to push_outbox,
-- push_subscriptions, notifications or profiles. No money moves.
--
-- Native proof: scripts/ci/test-notice-sms-backup.py (PostgreSQL 17 in CI).
--
-- @live-proof: SELECT to_regclass('smarter_private.notice_sms_backups') IS NOT NULL AND to_regclass('smarter_private.push_subscription_receipt_gaps') IS NOT NULL AND to_regprocedure('public.fn_notice_sms_backup_candidates(jsonb,integer,integer,integer)') IS NOT NULL AND to_regprocedure('public.fn_claim_notice_sms_backup(uuid,integer,text)') IS NOT NULL AND to_regprocedure('public.fn_finish_notice_sms_backup(uuid,text,text,text)') IS NOT NULL AND to_regprocedure('public.fn_note_push_accepted(uuid,integer,integer)') IS NOT NULL AND has_function_privilege('service_role','public.fn_claim_notice_sms_backup(uuid,integer,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_notice_sms_backup_candidates(jsonb,integer,integer,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_note_push_accepted(uuid,integer,integer)','EXECUTE') AND NOT has_table_privilege('authenticated','smarter_private.notice_sms_backups','SELECT') AS ok;

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'push_outbox'
         AND column_name IN ('id','recipient_user_id','event','status','failure_reason',
                             'created_at','sent_at','title','body','url','related_entity_id')) <> 11 THEN
    RAISE EXCEPTION 'NOTICE_SMS_PREIMAGE: public.push_outbox changed shape' USING ERRCODE = '55000';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'push_subscriptions'
         AND column_name IN ('id','user_id','is_active','transport','last_receipt_at',
                             'last_failure_reason','updated_at')) <> 7 THEN
    RAISE EXCEPTION 'NOTICE_SMS_PREIMAGE: public.push_subscriptions changed shape' USING ERRCODE = '55000';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'profiles'
         AND column_name IN ('id','phone','phone_verified')) <> 3
     OR (SELECT count(*) FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'notifications'
            AND column_name IN ('id','user_id','data','read','read_at')) <> 5 THEN
    RAISE EXCEPTION 'NOTICE_SMS_PREIMAGE: profiles or notifications changed shape' USING ERRCODE = '55000';
  END IF;
  IF to_regclass('smarter_private.push_device_receipts') IS NULL THEN
    RAISE EXCEPTION 'NOTICE_SMS_PREIMAGE: smarter_private.push_device_receipts (20261111132958) is required' USING ERRCODE = '55000';
  END IF;
  IF to_regclass('smarter_private.notice_sms_backups') IS NOT NULL
     OR to_regclass('smarter_private.push_subscription_receipt_gaps') IS NOT NULL THEN
    RAISE EXCEPTION 'NOTICE_SMS_PREIMAGE: already installed' USING ERRCODE = '55000';
  END IF;
END
$preimage$;

-- ---------------------------------------------------------------------------
-- 1. SMS backup record: one row per notice, ever.
-- ---------------------------------------------------------------------------
CREATE TABLE smarter_private.notice_sms_backups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  push_outbox_id uuid NOT NULL,
  recipient_user_id uuid NOT NULL,
  event text NOT NULL,
  status text NOT NULL CHECK (status IN ('sending', 'sent', 'failed', 'unconfirmed', 'declined')),
  reason text CHECK (reason IS NULL OR length(reason) <= 300),
  provider_message_id text CHECK (provider_message_id IS NULL OR length(provider_message_id) <= 64),
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  CONSTRAINT notice_sms_backups_one_per_notice UNIQUE (push_outbox_id)
);
CREATE INDEX notice_sms_backups_recipient_recent
  ON smarter_private.notice_sms_backups (recipient_user_id, claimed_at DESC);
COMMENT ON TABLE smarter_private.notice_sms_backups IS
  'One SMS backup decision per push_outbox row (UNIQUE). sending -> sent | failed | unconfirmed, or declined with the reason. Never retried. See 20261211142733.';
ALTER TABLE smarter_private.notice_sms_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.notice_sms_backups FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Candidates (read only)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_notice_sms_backup_candidates(
  p_rules jsonb, p_wait_minutes integer, p_max_age_minutes integer, p_limit integer)
RETURNS TABLE (push_outbox_id uuid, recipient_user_id uuid, event text, title text,
               body text, url text, phone text, push_status text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $fn$
DECLARE
  v_events text[];
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_rules IS NULL OR jsonb_typeof(p_rules) <> 'object'
     OR p_wait_minutes IS NULL OR p_wait_minutes < 1 OR p_wait_minutes > 60
     OR p_max_age_minutes IS NULL OR p_max_age_minutes <= p_wait_minutes OR p_max_age_minutes > 180
     OR p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'notice_sms_invalid_arguments' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(k) INTO v_events FROM jsonb_object_keys(p_rules) AS k;
  IF v_events IS NULL THEN RETURN; END IF;

  RETURN QUERY
  SELECT o.id, o.recipient_user_id, o.event, o.title, o.body, o.url, btrim(p.phone), o.status
    FROM public.push_outbox o
    JOIN public.profiles p ON p.id = o.recipient_user_id
    LEFT JOIN public.notifications n
           ON n.id = o.related_entity_id AND n.user_id = o.recipient_user_id
   WHERE o.event = ANY (v_events)
     AND o.created_at > v_now - make_interval(mins => p_max_age_minutes)
     AND o.recipient_user_id IS NOT NULL
     AND p.phone_verified IS TRUE
     AND nullif(btrim(p.phone), '') IS NOT NULL
     -- Read in the bell = seen. A missing notification row is not "read".
     AND NOT COALESCE(n.read, false) AND n.read_at IS NULL
     -- Optional minimum amount (e.g. a large transfer), from the notice's data.
     AND (
       jsonb_typeof(p_rules -> o.event -> 'min_amount') IS DISTINCT FROM 'number'
       OR (n.data ->> 'amount' ~ '^-?[0-9]+(\.[0-9]+)?$'
           AND (n.data ->> 'amount')::numeric >= (p_rules -> o.event ->> 'min_amount')::numeric)
     )
     AND (
       -- No device could be reached at all.
       (o.status = 'skipped' AND o.failure_reason = 'no_subscription'
          AND o.created_at <= v_now - make_interval(mins => p_wait_minutes))
       OR (o.status = 'failed' AND o.created_at <= v_now - make_interval(mins => p_wait_minutes))
       -- Sent with a per-device receipt, and no device displayed it.
       OR (o.status = 'sent' AND o.sent_at IS NOT NULL
           AND o.sent_at <= v_now - make_interval(mins => p_wait_minutes)
           AND EXISTS (SELECT 1 FROM smarter_private.push_device_receipts r
                        WHERE r.push_outbox_id = o.id)
           AND NOT EXISTS (SELECT 1 FROM smarter_private.push_device_receipts r
                            WHERE r.push_outbox_id = o.id AND r.displayed_at IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM public.push_subscriptions s
                            WHERE s.user_id = o.recipient_user_id AND s.is_active
                              AND COALESCE(s.transport, 'webpush') <> 'webpush'))
     )
     AND NOT EXISTS (SELECT 1 FROM smarter_private.notice_sms_backups b WHERE b.push_outbox_id = o.id)
   ORDER BY o.created_at
   LIMIT p_limit;
END
$fn$;

-- ---------------------------------------------------------------------------
-- 3. Claim: the one decision per notice, with the daily cap.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_claim_notice_sms_backup(
  p_push_outbox_id uuid, p_daily_cap integer, p_decline_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $fn$
DECLARE
  o record;
  v_sent_today integer;
  v_status text := 'sending';
  v_reason text := NULL;
  v_id uuid;
BEGIN
  IF p_push_outbox_id IS NULL OR p_daily_cap IS NULL OR p_daily_cap < 1 OR p_daily_cap > 20
     OR (p_decline_reason IS NOT NULL AND (length(p_decline_reason) = 0 OR length(p_decline_reason) > 120)) THEN
    RAISE EXCEPTION 'notice_sms_invalid_arguments' USING ERRCODE = '22023';
  END IF;

  SELECT x.id, x.recipient_user_id, x.event, x.related_entity_id INTO o
    FROM public.push_outbox x WHERE x.id = p_push_outbox_id;
  IF NOT FOUND OR o.recipient_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'result', 'not_found');
  END IF;

  -- Serialise one recipient's claims so the daily cap is exact.
  PERFORM pg_advisory_xact_lock(hashtextextended('notice_sms_backup:' || o.recipient_user_id::text, 0));

  IF EXISTS (SELECT 1 FROM smarter_private.notice_sms_backups b WHERE b.push_outbox_id = o.id) THEN
    RETURN jsonb_build_object('ok', false, 'result', 'already_decided');
  END IF;

  IF p_decline_reason IS NOT NULL THEN
    v_status := 'declined'; v_reason := p_decline_reason;
  ELSIF EXISTS (SELECT 1 FROM smarter_private.push_device_receipts r
                 WHERE r.push_outbox_id = o.id AND r.displayed_at IS NOT NULL) THEN
    v_status := 'declined'; v_reason := 'displayed_before_claim';
  ELSIF EXISTS (SELECT 1 FROM public.notifications n
                 WHERE n.id = o.related_entity_id AND n.user_id = o.recipient_user_id
                   AND (COALESCE(n.read, false) OR n.read_at IS NOT NULL)) THEN
    v_status := 'declined'; v_reason := 'read_before_claim';
  ELSE
    SELECT count(*) INTO v_sent_today FROM smarter_private.notice_sms_backups b
     WHERE b.recipient_user_id = o.recipient_user_id
       AND b.status IN ('sending', 'sent', 'failed', 'unconfirmed')
       AND b.claimed_at > clock_timestamp() - interval '24 hours';
    IF v_sent_today >= p_daily_cap THEN
      v_status := 'declined'; v_reason := 'daily_cap_' || p_daily_cap;
    END IF;
  END IF;

  INSERT INTO smarter_private.notice_sms_backups
         (push_outbox_id, recipient_user_id, event, status, reason, finished_at)
  VALUES (o.id, o.recipient_user_id, o.event, v_status, v_reason,
          CASE WHEN v_status = 'declined' THEN clock_timestamp() END)
  ON CONFLICT (push_outbox_id) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'result', 'already_decided');
  END IF;
  RETURN jsonb_build_object('ok', true, 'result', v_status, 'backup_id', v_id, 'reason', v_reason);
END
$fn$;

-- ---------------------------------------------------------------------------
-- 4. Finish: the provider outcome, once, only from 'sending'.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_finish_notice_sms_backup(
  p_backup_id uuid, p_status text, p_reason text, p_provider_message_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $fn$
DECLARE
  v_rows integer;
BEGIN
  IF p_backup_id IS NULL OR p_status IS NULL OR p_status NOT IN ('sent', 'failed', 'unconfirmed') THEN
    RAISE EXCEPTION 'notice_sms_invalid_arguments' USING ERRCODE = '22023';
  END IF;
  UPDATE smarter_private.notice_sms_backups
     SET status = p_status,
         reason = left(p_reason, 300),
         provider_message_id = left(p_provider_message_id, 64),
         finished_at = clock_timestamp()
   WHERE id = p_backup_id AND status = 'sending';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END
$fn$;

-- ---------------------------------------------------------------------------
-- 5. Accepted sends since the last device receipt, per subscription.
-- ---------------------------------------------------------------------------
CREATE TABLE smarter_private.push_subscription_receipt_gaps (
  subscription_id uuid PRIMARY KEY,
  window_started_at timestamptz NOT NULL,
  accepted_since_receipt integer NOT NULL CHECK (accepted_since_receipt >= 0),
  last_accepted_at timestamptz NOT NULL
);
COMMENT ON TABLE smarter_private.push_subscription_receipt_gaps IS
  'Provider-accepted sends since the subscription''s last service-worker receipt. Written only by public.fn_note_push_accepted in the send path. See 20261211142733.';
ALTER TABLE smarter_private.push_subscription_receipt_gaps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.push_subscription_receipt_gaps FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.fn_note_push_accepted(
  p_subscription_id uuid, p_threshold integer, p_min_span_hours integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $fn$
DECLARE
  s record;
  g smarter_private.push_subscription_receipt_gaps;
  v_now timestamptz := clock_timestamp();
  v_rows integer;
BEGIN
  IF p_subscription_id IS NULL OR p_threshold IS NULL OR p_threshold < 3 OR p_threshold > 100
     OR p_min_span_hours IS NULL OR p_min_span_hours < 12 OR p_min_span_hours > 720 THEN
    RAISE EXCEPTION 'push_gap_invalid_arguments' USING ERRCODE = '22023';
  END IF;

  SELECT x.id, x.is_active, x.last_receipt_at, COALESCE(x.transport, 'webpush') AS transport INTO s
    FROM public.push_subscriptions x WHERE x.id = p_subscription_id;
  -- Only a Web Push worker sends receipts; the app's FCM transport cannot.
  IF NOT FOUND OR s.is_active IS NOT TRUE OR s.transport <> 'webpush' THEN
    RETURN jsonb_build_object('retired', false, 'counted', false);
  END IF;

  INSERT INTO smarter_private.push_subscription_receipt_gaps AS gap
         (subscription_id, window_started_at, accepted_since_receipt, last_accepted_at)
  VALUES (s.id, v_now, 1, v_now)
  ON CONFLICT (subscription_id) DO UPDATE
     SET accepted_since_receipt = CASE WHEN s.last_receipt_at IS NOT NULL
                                            AND s.last_receipt_at >= gap.window_started_at
                                       THEN 1 ELSE gap.accepted_since_receipt + 1 END,
         window_started_at = CASE WHEN s.last_receipt_at IS NOT NULL
                                       AND s.last_receipt_at >= gap.window_started_at
                                  THEN v_now ELSE gap.window_started_at END,
         last_accepted_at = v_now
  RETURNING gap.* INTO g;

  IF g.accepted_since_receipt >= p_threshold
     AND g.window_started_at <= v_now - make_interval(hours => p_min_span_hours) THEN
    UPDATE public.push_subscriptions
       SET is_active = false,
           last_failure_reason = 'no_receipt_' || g.accepted_since_receipt || '_sends',
           updated_at = v_now
     WHERE id = s.id AND is_active;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 1 THEN
      DELETE FROM smarter_private.push_subscription_receipt_gaps WHERE subscription_id = s.id;
      RETURN jsonb_build_object('retired', true, 'counted', true, 'accepted_since_receipt', g.accepted_since_receipt);
    END IF;
  END IF;
  RETURN jsonb_build_object('retired', false, 'counted', true, 'accepted_since_receipt', g.accepted_since_receipt);
END
$fn$;

REVOKE ALL ON FUNCTION public.fn_notice_sms_backup_candidates(jsonb, integer, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_claim_notice_sms_backup(uuid, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_finish_notice_sms_backup(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_note_push_accepted(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_notice_sms_backup_candidates(jsonb, integer, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_claim_notice_sms_backup(uuid, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_finish_notice_sms_backup(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_note_push_accepted(uuid, integer, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Probes: every new body runs once before COMMIT, in a subtransaction that
--    is always undone (scripts/ci/templates/function-probe.sql).
-- ---------------------------------------------------------------------------
-- @probe-for: public.fn_notice_sms_backup_candidates
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_notice_sms_backup_candidates('{"club_invite_joined": {}, "tournament_cash": {"min_amount": 25}}'::jsonb, 5, 60, 5);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_claim_notice_sms_backup
DO $probe$
BEGIN
  IF public.fn_claim_notice_sms_backup(gen_random_uuid(), 3, NULL) ->> 'result' IS DISTINCT FROM 'not_found' THEN
    RAISE EXCEPTION 'notice_sms_probe_unexpected_claim';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_finish_notice_sms_backup
DO $probe$
BEGIN
  IF public.fn_finish_notice_sms_backup(gen_random_uuid(), 'sent', NULL, NULL) THEN
    RAISE EXCEPTION 'notice_sms_probe_unexpected_finish';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_note_push_accepted
DO $probe$
BEGIN
  IF (public.fn_note_push_accepted(gen_random_uuid(), 8, 48) ->> 'counted')::boolean THEN
    RAISE EXCEPTION 'push_gap_probe_unexpected_count';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
