-- A gift asks what may be given after it holds the two wallets, not before.
--
-- WHY. Purchased Diamonds are never gifted (rulings 1, 4 and 27). send_stream_gift asked how many
-- Diamonds may be gifted and only then locked the two players. Two gifts sent at the same moment each
-- read the same answer. A player with 100 reward and 100 purchased Diamonds could send both hundreds,
-- and the pack went on counting 100 over an empty wallet. The next 100 reward Diamonds the Mint gave
-- read as purchased, and a Diamond Spin paid regular chips for them. No Diamond or chip was created.
-- Found by an audit: nobody had ever sent a stream gift, and no pack counted more than its wallet
-- (both read in production on 2027-01-01).
-- WHAT. The two rows are locked first, in the same order as before. Then the repeat, the sending limits
-- and the giftable balance are asked, then the sender pays, and the packs are told
-- (fn_ca_clip_purchase_lots, 20270101034500). A repeat of one reference sent at the same moment is now
-- answered as a repeat. Every other answer, amount, row and grant is unchanged.
-- ORDER. Needs 20270101034500 and refuses without it. No row is written by this file.
-- OWNER. The World Hub created this function in May 2026. Every change since 20260908031918 is Club Arena's.
-- @replaces-md5: public.send_stream_gift(uuid,integer,text,text)=25475bbc6f79c3ddca5bb44a90b58d59
-- @live-proof: md5(pg_get_functiondef('public.send_stream_gift(uuid,integer,text,text)'::regprocedure)) = '3dfd6d35956b9fa09f3036d9c9c69309'
-- @live-proof: NOT has_function_privilege('anon','public.send_stream_gift(uuid,integer,text,text)','EXECUTE') AND has_function_privilege('authenticated','public.send_stream_gift(uuid,integer,text,text)','EXECUTE') AND has_function_privilege('service_role','public.send_stream_gift(uuid,integer,text,text)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF to_regprocedure('public.fn_ca_clip_purchase_lots(uuid)') IS NULL THEN
    RAISE EXCEPTION 'INSTALL_20270101034500_FIRST';
  END IF;
  IF md5(pg_get_functiondef('public.send_stream_gift(uuid,integer,text,text)'::regprocedure))
     IS DISTINCT FROM '25475bbc6f79c3ddca5bb44a90b58d59' THEN
    RAISE EXCEPTION 'STREAM_GIFT_PREIMAGE_MISMATCH';
  END IF;
END
$before$;

CREATE OR REPLACE FUNCTION public.send_stream_gift(p_stream_id uuid, p_amount integer, p_message text DEFAULT NULL::text, p_reference_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_sender             uuid := auth.uid();
  v_recipient          uuid;
  v_stream_status      text;
  v_sender_balance     integer;
  v_recipient_balance  integer;
  v_gift_id            uuid;
  v_ref                text := COALESCE(p_reference_id, gen_random_uuid()::text);
  v_cap_check          jsonb;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  -- ── Auth + arg validation ────────────────────────────────────────────────
  IF v_sender IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not authenticated');
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount must be positive');
  END IF;

  -- ── Resolve stream + broadcaster ─────────────────────────────────────────
  SELECT broadcaster_id, status INTO v_recipient, v_stream_status
    FROM live_streams WHERE id = p_stream_id;

  IF v_recipient IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Stream not found');
  END IF;
  IF v_stream_status <> 'live' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Stream not live', 'status', v_stream_status);
  END IF;
  IF v_recipient = v_sender THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot gift yourself');
  END IF;

  -- ── Lock both profile rows, in uuid order ────────────────────────────────
  -- ORDER BY does not fix the order locks are TAKEN in, so two players gifting each other at
  -- the same moment could deadlock. Locking the lower uuid first is deterministic.
  -- EVERY QUESTION COMES AFTER THIS (2027-01-01). Two gifts at once each read the same giftable balance
  -- before either had paid, and both were sent: the second one was paid in purchased Diamonds.
  -- @lifecycle-exclusive-lock: one of the two wallets this gift reads and writes, as strong as it was before; held for this gift only
  PERFORM 1 FROM profiles WHERE id = LEAST(v_sender, v_recipient) FOR UPDATE;
  -- @lifecycle-exclusive-lock: one of the two wallets this gift reads and writes, as strong as it was before; held for this gift only
  PERFORM 1 FROM profiles WHERE id = GREATEST(v_sender, v_recipient) FOR UPDATE;

  -- ── Idempotency guard ────────────────────────────────────────────────────
  -- The rows this function writes are <ref>:sender and <ref>:recipient. Looking for the bare
  -- <ref> found nothing, ever, so a retry with the same reference gifted a second time.
  IF EXISTS (SELECT 1 FROM diamond_transactions WHERE reference_id IN (v_ref, v_ref || ':sender', v_ref || ':recipient')) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate reference_id', 'duplicate', true);
  END IF;

  -- ── GFT-5: anti-farming cap check (unified layer) ────────────────────────
  v_cap_check := public.fn_check_anti_farming_gift_cap(v_sender, v_recipient, p_amount);
  IF NOT (v_cap_check->>'allowed')::boolean THEN
    RETURN jsonb_build_object(
      'success', false,
      'error',   v_cap_check->>'reason',
      'code',    v_cap_check->>'code',
      'cap_check', v_cap_check
    );
  END IF;

  -- ── What may be gifted (ruling 4 with ruling 1) ──────────────────────────
  IF public.fn_ca_giftable_balance(v_sender) < p_amount THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Purchased Diamonds Cannot Be Sent As A Gift',
      'code', 'purchased_diamonds_not_giftable',
      'giftable', public.fn_ca_giftable_balance(v_sender));
  END IF;

  -- ── Atomic balance check + deduct ────────────────────────────────────────
  UPDATE profiles
     SET diamonds        = diamonds - p_amount,
         diamond_balance = COALESCE(diamond_balance, diamonds) - p_amount,
         updated_at      = now()
   WHERE id = v_sender
     AND diamonds >= p_amount
   RETURNING diamonds INTO v_sender_balance;

  IF v_sender_balance IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Insufficient diamonds');
  END IF;
  -- A pack never counts more Diamonds than the wallet still holds (Ruling 27).
  PERFORM public.fn_ca_clip_purchase_lots(v_sender);

  -- ── Credit broadcaster ───────────────────────────────────────────────────
  UPDATE profiles
     SET diamonds        = diamonds + p_amount,
         diamond_balance = COALESCE(diamond_balance, diamonds) + p_amount,
         updated_at      = now()
   WHERE id = v_recipient
   RETURNING diamonds INTO v_recipient_balance;

  -- ── Log gift in stream feed ──────────────────────────────────────────────
  INSERT INTO live_gifts (stream_id, sender_id, receiver_id, amount, message)
  VALUES (p_stream_id, v_sender, v_recipient, p_amount, p_message)
  RETURNING id INTO v_gift_id;

  -- ── Sender debit (trigger re-validates) ──────────────────────────────────
  INSERT INTO diamond_transactions (
    user_id, amount, transaction_type, type, source, description,
    balance_after, reference_id, counterparty, issuance_class, metadata
  ) VALUES (
    v_sender, -p_amount, 'spend', 'spend', 'stream_gift',
    'Gift sent in live stream',
    v_sender_balance, v_ref || ':sender',
    'player:' || v_recipient::text, 'transferred',
    jsonb_build_object(
      'stream_id',    p_stream_id,
      'recipient_id', v_recipient,
      'gift_id',      v_gift_id,
      'message',      p_message
    )
  );

  -- ── Recipient credit ─────────────────────────────────────────────────────
  INSERT INTO diamond_transactions (
    user_id, amount, transaction_type, type, source, description,
    balance_after, reference_id, counterparty, issuance_class, metadata
  ) VALUES (
    v_recipient, p_amount, 'earn', 'earn', 'stream_gift',
    'Gift received in live stream',
    v_recipient_balance, v_ref || ':recipient',
    'player:' || v_sender::text, 'transferred',
    jsonb_build_object(
      'stream_id', p_stream_id,
      'sender_id', v_sender,
      'gift_id',   v_gift_id,
      'message',   p_message
    )
  );

  RETURN jsonb_build_object(
    'success',         true,
    'gift_id',         v_gift_id,
    'sender_balance',  v_sender_balance,
    'amount',          p_amount,
    'reference_id',    v_ref
  );
END;
$function$;

-- Who may call it is unchanged.
REVOKE ALL ON FUNCTION public.send_stream_gift(uuid,integer,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_stream_gift(uuid,integer,text,text) TO authenticated, service_role;

DO $after$
BEGIN
  IF md5(pg_get_functiondef('public.send_stream_gift(uuid,integer,text,text)'::regprocedure))
     IS DISTINCT FROM '3dfd6d35956b9fa09f3036d9c9c69309' THEN
    RAISE EXCEPTION 'STREAM_GIFT_POSTIMAGE_MISMATCH';
  END IF;
END
$after$;

-- @probe-for: public.send_stream_gift
-- Nobody is signed in here, so it must stop before any row. The law plays whole gifts, two at once.
DO $probe$
DECLARE
  r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  r := public.send_stream_gift(gen_random_uuid(), 1, NULL, 'probe-20270101165802');
  IF r->>'error' IS DISTINCT FROM 'Not authenticated' THEN
    RAISE EXCEPTION 'STREAM_GIFT_PROBE: %', r;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
