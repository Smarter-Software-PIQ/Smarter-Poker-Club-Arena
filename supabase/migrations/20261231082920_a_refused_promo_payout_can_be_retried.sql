-- 20261231082920_a_refused_promo_payout_can_be_retried.sql
-- A REFUSED PROMO PAYOUT CAN BE RETRIED (2026-12-31).
-- fn_bbj_promo_payout_atomic claimed its once-only key before it read the pool
-- and the float. A payout refused for a short float returned normally, so the
-- key stayed: the retry answered already_paid and nobody was paid. The key is
-- now claimed after the last refusal, under the pool's row lock.
-- Nobody was affected: production holds no bbjpromo key at all.
-- @replaces-md5: public.fn_bbj_promo_payout_atomic(uuid,numeric,uuid[],text,text)=f9379afc5c4f6ec712f0e854e4c09082
-- @live-proof: md5(pg_get_functiondef('public.fn_bbj_promo_payout_atomic(uuid,numeric,uuid[],text,text)'::regprocedure)) = '5c3e7606f83255ce9bd953dcd00d3b45'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  v_sig constant regprocedure := 'public.fn_bbj_promo_payout_atomic(uuid,numeric,uuid[],text,text)'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_before text;
BEGIN
  IF md5(v_def) <> 'f9379afc5c4f6ec712f0e854e4c09082' THEN
    RAISE EXCEPTION 'PROMO_PAYOUT_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile, p.proconfig::text, p.proacl::text)
    INTO v_before FROM pg_proc p WHERE p.oid = v_sig;
  v_def := replace(v_def, $old$  INSERT INTO public.wallet_credit_idempotency (key, user_id, amount)
  VALUES (left(v_op_key, 255), p_recipient_user_ids[1], p_amount)
  ON CONFLICT (key) DO NOTHING;
  GET DIAGNOSTICS v_claimed = ROW_COUNT;
  IF v_claimed = 0 THEN
    RETURN jsonb_build_object('success', true, 'already_paid', true);
  END IF;

  SELECT * INTO v_pool FROM bbj_pools WHERE id = p_pool_id FOR UPDATE;
  IF v_pool.id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'pool_not_found'); END IF;
$old$, $new$  /* THE KEY IS SPENT BY A PAYMENT, NOT BY A REFUSAL (2026-12-31). It was
     claimed here, before the balance was read, so a payout refused for a short
     float answered already_paid when it was retried and nobody was paid. The
     pool's row lock serialises two calls; the claim is below, after the last
     refusal. */
  SELECT * INTO v_pool FROM bbj_pools WHERE id = p_pool_id FOR UPDATE;
  IF v_pool.id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'pool_not_found'); END IF;
  IF EXISTS (SELECT 1 FROM public.wallet_credit_idempotency w WHERE w.key = left(v_op_key, 255)) THEN
    RETURN jsonb_build_object('success', true, 'already_paid', true);
  END IF;
$new$);
  v_def := replace(v_def, $old$                              'available', COALESCE(v_float, 0), 'requested', p_amount);
  END IF;
$old$, $new$                              'available', COALESCE(v_float, 0), 'requested', p_amount);
  END IF;

  INSERT INTO public.wallet_credit_idempotency (key, user_id, amount)
  VALUES (left(v_op_key, 255), p_recipient_user_ids[1], p_amount)
  ON CONFLICT (key) DO NOTHING;
  GET DIAGNOSTICS v_claimed = ROW_COUNT;
  IF v_claimed = 0 THEN
    RETURN jsonb_build_object('success', true, 'already_paid', true);
  END IF;
$new$);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_sig)) <> '5c3e7606f83255ce9bd953dcd00d3b45' THEN
    RAISE EXCEPTION 'PROMO_PAYOUT_POSTIMAGE_MISMATCH';
  END IF;
  IF (SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile, p.proconfig::text, p.proacl::text)
        FROM pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'PROMO_PAYOUT_SECURITY_CHANGED';
  END IF;
END $edit$;

-- @probe-for: public.fn_bbj_promo_payout_atomic
DO $probe$
BEGIN
  IF public.fn_bbj_promo_payout_atomic(gen_random_uuid(), 1, ARRAY[gen_random_uuid()], 'probe', 'probe')->>'error'
     IS DISTINCT FROM 'pool_not_found' THEN
    RAISE EXCEPTION 'PROMO_PAYOUT_PROBE_FAILED';
  END IF;
  IF EXISTS (SELECT 1 FROM public.wallet_credit_idempotency WHERE key LIKE 'bbjpromo:%:probe:probe:%') THEN
    RAISE EXCEPTION 'PROMO_PAYOUT_A_REFUSAL_SPENT_ITS_KEY';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
