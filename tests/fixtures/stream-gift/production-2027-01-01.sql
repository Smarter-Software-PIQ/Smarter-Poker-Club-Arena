-- public.send_stream_gift as production ran it on 2027-01-01, md5 25475bbc6f79c3ddca5bb44a90b58d59, and the one table it writes that the diamond-prize-splits fixture lacks.
CREATE TABLE public.live_gifts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), stream_id uuid, sender_id uuid, receiver_id uuid, amount integer NOT NULL, message text, created_at timestamptz DEFAULT now());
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

  -- ── Idempotency guard ────────────────────────────────────────────────────
  -- The rows this function writes are <ref>:sender and <ref>:recipient. Looking for the bare
  -- <ref> found nothing, ever, so a retry with the same reference gifted a second time.
  IF EXISTS (SELECT 1 FROM diamond_transactions WHERE reference_id IN (v_ref, v_ref || ':sender', v_ref || ':recipient')) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate reference_id', 'duplicate', true);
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

  -- ── Lock both profile rows, in uuid order ────────────────────────────────
  -- ORDER BY does not fix the order locks are TAKEN in, so two players gifting each other at
  -- the same moment could deadlock. Locking the lower uuid first is deterministic.
  PERFORM 1 FROM profiles WHERE id = LEAST(v_sender, v_recipient) FOR UPDATE;
  PERFORM 1 FROM profiles WHERE id = GREATEST(v_sender, v_recipient) FOR UPDATE;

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
