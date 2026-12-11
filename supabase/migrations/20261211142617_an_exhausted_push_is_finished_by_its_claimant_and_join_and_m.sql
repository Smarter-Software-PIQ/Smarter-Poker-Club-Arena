-- 20261211142617_an_exhausted_push_is_finished_by_its_claimant_and_join_and_m.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- 1. A PUSH CAN NO LONGER SIT 'pending' FOR EVER (claim_push_outbox_batch).
--    The dispatcher claims only status='pending' AND attempts < p_max_attempts.
--    Two live writers can leave a row pending with attempts already at that
--    ceiling, and after that nothing ever reads it again: no send, no terminal
--    state, no reason.
--      a. requeue_stuck_push_outbox() turns a stale 'processing' row back into
--         'pending' without touching attempts. A claimant that died during the
--         FIFTH attempt (function timeout, crash, an unconfirmed final write)
--         therefore leaves pending + attempts=5.
--      b. Any release that returns a claimed row to 'pending' without giving
--         the attempt back (a bookkeeping failure in the dispatcher, the
--         message helper's unconfirmed release) does the same on attempt five.
--    The claimant itself now finishes such a row before it claims: status
--    'failed' with failure_reason 'attempts_exhausted:<last reason>', the same
--    terminal state and wording the dispatcher writes after a fifth failed
--    send, and the same shape claim_tournament_reminder_pushes already uses for
--    reminders. No new job, sweep or cron: this runs inside the one claim the
--    dispatcher already makes every minute, so the row is finished by the next
--    claim after it was stranded.
--    One exception keeps its documented owner: an owner operational notice
--    released as 'operational_inbox_pending' is routed to Production Alerts by
--    World Hub's operational routing, never sent to a phone; it is left exactly
--    as it was.
--    Read-only production readback 2026-12-11 14:20 UTC: push_outbox holds 0
--    'pending' and 0 'processing' rows (395,022 skipped, 2,761 sent, 0 failed),
--    so no row is stranded today and nothing needs settling; this closes the
--    path.
--
-- 2. JOIN NOTICES, MESSAGES AND OTHER IMPORTANT PUSHES CARRY A PER-DEVICE
--    RECEIPT (fn_mint_push_receipt). The receipt allowlist named only
--    reliability_*, overdue/pre-breach payouts and Notice Board mentions, so a
--    club join notice ('club_invite_joined'), a message ('new_message') or a
--    seat offer reached a phone with no way for its service worker to record
--    that the banner was displayed. The allowlist now also names
--    club_invite_joined, new_message, chip_request, waitlist_seat_open and
--    invoice_reminder (signup/verified invite notices are retired by
--    tests/an-invite-notifies-the-inviter-only-on-join.law.test.ts). World Hub's
--    isReceiptEvent (src/lib/push/device-receipt.js) carries the same list; the
--    service workers acknowledge any receipt they are handed. The function is
--    otherwise unchanged: only a 'processing' row, only an active subscription
--    of its own recipient, only a SHA-256 is stored.
--
-- Both functions are CREATE OR REPLACE with the same signature, owner, ACL and
-- security; one transaction; no table lock beyond the catalog.
--
-- @live-proof: SELECT to_regprocedure('public.claim_push_outbox_batch(integer,integer)') IS NOT NULL AND to_regprocedure('public.fn_mint_push_receipt(uuid,uuid,text)') IS NOT NULL AND position('attempts_exhausted:' in (SELECT prosrc FROM pg_proc WHERE oid='public.claim_push_outbox_batch(integer,integer)'::regprocedure)) > 0 AND position('''club_invite_joined''' in (SELECT prosrc FROM pg_proc WHERE oid='public.fn_mint_push_receipt(uuid,uuid,text)'::regprocedure)) > 0 AND NOT has_function_privilege('anon','public.claim_push_outbox_batch(integer,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_mint_push_receipt(uuid,uuid,text)','EXECUTE') AND has_function_privilege('service_role','public.fn_mint_push_receipt(uuid,uuid,text)','EXECUTE') AS ok;

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.claim_push_outbox_batch(integer,integer)'::regprocedure))
       IS DISTINCT FROM 'b771fe4defe5534fd007532e0502723a'
  THEN RAISE EXCEPTION 'claim_push_outbox_batch changed since 2026-12-11 readback; review before replacing';
  END IF;
  IF md5(pg_get_functiondef('public.fn_mint_push_receipt(uuid,uuid,text)'::regprocedure))
       IS DISTINCT FROM '1f60843ad482e2fb03127f1e509cf69d'
  THEN RAISE EXCEPTION 'fn_mint_push_receipt changed since 2026-12-11 readback; review before replacing';
  END IF;
END
$preimage$;

CREATE OR REPLACE FUNCTION public.claim_push_outbox_batch(p_limit integer DEFAULT 100, p_max_attempts integer DEFAULT 5)
 RETURNS SETOF push_outbox
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- A row pending with no attempt left can never be claimed below. Its
  -- claimant finishes it here, explained, instead of leaving it for ever.
  UPDATE public.push_outbox o
     SET status = 'failed',
         claimed_at = NULL,
         failure_reason = left('attempts_exhausted:' || coalesce(o.failure_reason, 'claim_abandoned'), 300)
   WHERE o.id IN (
     SELECT q.id FROM public.push_outbox q
      WHERE q.status = 'pending'
        AND q.attempts >= p_max_attempts
        AND q.failure_reason IS DISTINCT FROM 'operational_inbox_pending'
      ORDER BY q.created_at, q.id
      LIMIT 300
      FOR UPDATE SKIP LOCKED
   );

  RETURN QUERY
  UPDATE public.push_outbox
     SET status = 'processing',
         attempts = attempts + 1,
         claimed_at = now()
   WHERE id IN (
     SELECT id FROM public.push_outbox
      WHERE status = 'pending'
        AND attempts < p_max_attempts
        AND (next_attempt_at IS NULL OR next_attempt_at <= now())
      ORDER BY created_at, id
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED
   )
  RETURNING *;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_mint_push_receipt(p_outbox_id uuid, p_subscription_id uuid, p_token_sha256 text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_recipient uuid;
  v_event text;
  v_rows integer;
BEGIN
  IF p_outbox_id IS NULL OR p_subscription_id IS NULL
     OR p_token_sha256 IS NULL OR p_token_sha256 !~ '^[0-9a-f]{64}$' THEN
    RETURN false;
  END IF;

  SELECT o.recipient_user_id, o.event INTO v_recipient, v_event
    FROM public.push_outbox o
   WHERE o.id = p_outbox_id
     AND o.status = 'processing'
     AND (
       o.event LIKE 'reliability\_%'
       OR o.event IN ('cashout_overdue', 'cashout_prebreach_warning', 'notice_board_mention', 'notice_board_reply',
                      'club_invite_joined', 'new_message', 'chip_request', 'waitlist_seat_open', 'invoice_reminder')
     );
  IF v_recipient IS NULL THEN
    RETURN false;
  END IF;

  PERFORM 1 FROM public.push_subscriptions s
    WHERE s.id = p_subscription_id AND s.user_id = v_recipient AND s.is_active;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO smarter_private.push_device_receipts AS r
         (push_outbox_id, subscription_id, recipient_user_id, event, token_sha256)
  VALUES (p_outbox_id, p_subscription_id, v_recipient, v_event, p_token_sha256)
  ON CONFLICT (push_outbox_id, subscription_id) DO UPDATE
     SET token_sha256 = EXCLUDED.token_sha256, minted_at = clock_timestamp()
   WHERE r.received_at IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END
$function$;

REVOKE ALL ON FUNCTION public.claim_push_outbox_batch(integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_push_outbox_batch(integer,integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_mint_push_receipt(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_mint_push_receipt(uuid,uuid,text) TO service_role;

-- @probe-for: public.claim_push_outbox_batch
DO $probe$
BEGIN
  -- p_limit 0 claims nothing; the exhausted-row finish runs and is undone.
  PERFORM count(*) FROM public.claim_push_outbox_batch(0, 5);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_mint_push_receipt
DO $probe$
BEGIN
  -- An unknown outbox id reaches the widened allowlist lookup and mints nothing.
  IF public.fn_mint_push_receipt(gen_random_uuid(), gen_random_uuid(), repeat('a', 64)) THEN
    RAISE EXCEPTION 'fn_mint_push_receipt minted a receipt for an unknown outbox row';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.claim_push_outbox_batch(integer,integer)'::regprocedure))
       IS DISTINCT FROM 'a477b930be5940c968686d8852d82eb0'
  THEN RAISE EXCEPTION 'claim_push_outbox_batch post-image differs';
  END IF;
  IF md5(pg_get_functiondef('public.fn_mint_push_receipt(uuid,uuid,text)'::regprocedure))
       IS DISTINCT FROM '54a8fe2372afd4528c3482dcb120324b'
  THEN RAISE EXCEPTION 'fn_mint_push_receipt post-image differs';
  END IF;
END
$postimage$;

COMMIT;
