-- 20261223142406_a_vip_payment_made_through_link_is_a_payment.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A VIP PAYMENT IS A PAYMENT WHATEVER STRIPE CALLS ITS CHARGE.
--
-- WHAT WENT WRONG. On 2026-12-23 at 14:11 UTC a player paid $1 for VIP. The
-- subscription was projected and VIP switched on, then fn_sp_settle_vip_paid_invoice
-- raised "Invalid VIP invoice identity or paid period" on every delivery, so the 25
-- promo chips and 500 Diamonds were never awarded. The function accepts a charge id
-- only as ch_. Stripe gives a charge that was not made on a plain card (Link and other
-- wallets and bank methods) an id that begins py_. All fifteen signups before this one
-- were ch_, so the test had never met the other form. The same line stands in
-- fn_sp_vip_promo_payment_reversed, where it would have refused a refund or a dispute of
-- such a payment.
--
-- HOW FAR THIS IS PROVEN. The refusal, its message and the untouched award are read from
-- production. That this payment's charge is py_ is inferred: every other part of the
-- same test is met by the subscription row and by the World Hub code that builds the
-- call. The live Stripe record was not readable from where this was written.
--
-- WHAT THIS DOES. Both functions accept ch_ and py_ and still refuse anything else.
-- Nothing else in either body changes. No row is written here: Stripe redelivers the
-- event, and the award then settles through its own idempotent path.
--
-- LOCKS: none on any table. MONEY: none moved by installing.
-- ROLLBACK: a new migration that restores the two bodies.
--
-- @replaces-md5: public.fn_sp_settle_vip_paid_invoice(uuid,text,text,integer,timestamptz,text,text,text,text,timestamptz,timestamptz,text)=0baa1c84b97c9374ddde7c0e873f245a
-- @replaces-md5: public.fn_sp_vip_promo_payment_reversed(text,text,text,text)=4f934fc546ec31dcd6c5df5d8aa010e0
-- @live-proof: position('^(ch|py)_[A-Za-z0-9]+$' in pg_get_functiondef('public.fn_sp_settle_vip_paid_invoice(uuid,text,text,integer,timestamptz,text,text,text,text,timestamptz,timestamptz,text)'::regprocedure)) > 0 AND position('^(ch|py)_[A-Za-z0-9]+$' in pg_get_functiondef('public.fn_sp_vip_promo_payment_reversed(text,text,text,text)'::regprocedure)) > 0
-- @live-proof: has_function_privilege('service_role', 'public.fn_sp_settle_vip_paid_invoice(uuid,text,text,integer,timestamptz,text,text,text,text,timestamptz,timestamptz,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_sp_settle_vip_paid_invoice(uuid,text,text,integer,timestamptz,text,text,text,text,timestamptz,timestamptz,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_sp_settle_vip_paid_invoice(uuid,text,text,integer,timestamptz,text,text,text,text,timestamptz,timestamptz,text)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_sp_settle_vip_paid_invoice(uuid,text,text,integer,timestamptz,text,text,text,text,timestamptz,timestamptz,text)', '0baa1c84b97c9374ddde7c0e873f245a'),
    ('public.fn_sp_vip_promo_payment_reversed(text,text,text,text)', '4f934fc546ec31dcd6c5df5d8aa010e0')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'vip-link-payment-20261223: pre-image drift on %', r.signature;
    END IF;
  END LOOP;
END $pin$;

-- The installed bodies with one pattern replaced, found exactly once in each.
DO $edit$
DECLARE
  v_sig  text;
  v_def  text;
  v_acl  aclitem[];
  v_old  constant text := $q$'^ch_[A-Za-z0-9]+$'$q$;
  v_new  constant text := $q$'^(ch|py)_[A-Za-z0-9]+$'$q$;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.fn_sp_settle_vip_paid_invoice(uuid,text,text,integer,timestamptz,text,text,text,text,timestamptz,timestamptz,text)',
    'public.fn_sp_vip_promo_payment_reversed(text,text,text,text)'
  ] LOOP
    v_def := pg_get_functiondef(v_sig::regprocedure);
    SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = v_sig::regprocedure;
    IF length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) THEN
      RAISE EXCEPTION 'vip-link-payment-20261223: the charge test was not found exactly once in %', v_sig;
    END IF;
    EXECUTE replace(v_def, v_old, v_new);
    IF NOT EXISTS (SELECT 1 FROM pg_proc p
                    WHERE p.oid = v_sig::regprocedure AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
      RAISE EXCEPTION 'vip-link-payment-20261223: grants changed on %', v_sig;
    END IF;
  END LOOP;
END $edit$;

-- A py_ charge now gets past the identity test and stops at the next one (no such
-- subscription); any other prefix is still refused at the first. Both always unwind.
-- @probe-for: public.fn_sp_settle_vip_paid_invoice
-- @probe-for: public.fn_sp_vip_promo_payment_reversed
DO $probe$
DECLARE
  v_prefix text;
  v_said   text;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  FOREACH v_prefix IN ARRAY ARRAY['ch_', 'py_', 'xx_'] LOOP
    v_said := NULL;
    BEGIN
      PERFORM public.fn_sp_settle_vip_paid_invoice(gen_random_uuid(), 'sub_probe', 'in_probe', 100, now(),
        'signup', 'cus_probe', v_prefix || 'probe', 'pi_probe', now() - interval '1 minute',
        now() + interval '30 days', 'usd');
    EXCEPTION WHEN raise_exception THEN
      v_said := SQLERRM;
    END;
    IF v_said IS DISTINCT FROM (CASE WHEN v_prefix = 'xx_' THEN 'Invalid VIP invoice identity or paid period'
                                     ELSE 'VIP paid period or owner changed' END) THEN
      RAISE EXCEPTION 'vip-link-payment-20261223: settle answered % for %', v_said, v_prefix;
    END IF;
    v_said := NULL;
    BEGIN
      IF public.fn_sp_vip_promo_payment_reversed('in_probe', 'sub_probe', 'charge.refunded', v_prefix || 'probe') THEN
        RAISE EXCEPTION 'reversed an unknown payment';
      END IF;
      v_said := 'unknown payment';
    EXCEPTION WHEN raise_exception THEN
      v_said := SQLERRM;
    END;
    IF v_said IS DISTINCT FROM (CASE WHEN v_prefix = 'xx_' THEN 'Invalid VIP reversal' ELSE 'unknown payment' END) THEN
      RAISE EXCEPTION 'vip-link-payment-20261223: reversal answered % for %', v_said, v_prefix;
    END IF;
  END LOOP;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_sp_settle_vip_paid_invoice(uuid,text,text,integer,timestamptz,text,text,text,text,timestamptz,timestamptz,text)', 'a7ddd8f705edb4082218fdbad24da746'),
    ('public.fn_sp_vip_promo_payment_reversed(text,text,text,text)', 'cf26875870e1a86e6aa9985062f934d0')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'vip-link-payment-20261223: post-image mismatch on %: %', r.signature,
        md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
