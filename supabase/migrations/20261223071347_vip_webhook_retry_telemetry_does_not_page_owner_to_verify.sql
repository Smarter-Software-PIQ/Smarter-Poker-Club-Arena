-- 20261223071347_vip_webhook_retry_telemetry_does_not_page_owner_to_verify.sql
--
-- OWNER RULING (Dan, 2026-12-23):
--   "It shouldn't ask me to verify or do anything, this should be 100%
--    automaticly done. payment received, vip, 25 chips and 500 diamonds auto
--    sent to the user."
--
-- WHAT HAPPENED AT 2026-12-23 06:10:45 UTC (12:10 AM Central):
--   1. A duplicate 1 USD VIP intro checkout attempt on a reused card
--      (in_1Upil0QMAlYoh8I4ZqJAqOBC) was automatically denied, refunded in full
--      (evt_3Upil1QMAlYoh8I40e7kMUxS charge.refunded, done) and canceled
--      (evt_1Upil7QMAlYoh8I4LU2ii0hs customer.subscription.deleted, done)
--      within two seconds.
--   2. A concurrent checkout.session.completed delivery
--      (evt_1Upil4QMAlYoh8I4iNW8L5to) raced that compensation by 232 ms and
--      recorded operational_alert_events row 463068
--      (worldhub.stripe-webhook / StripeVipPaymentUnconfirmed) without closing
--      it when the retry completed 15 seconds later.
--   3. Thirty minutes later (06:41 UTC), smarter_private.owner_attention_routes
--      route stripe_vip_payment_unconfirmed (owner_hears = true) paged the
--      owner's personal notification bell asking him to "Verify The Membership
--      And Both Reward Receipts Before Taking Action."
--
-- THE FIX:
--   1. Route stripe_vip_payment_unconfirmed in smarter_private.owner_attention_routes
--      to owner_hears = false, title = NULL. Eligible VIP signups settle VIP +
--      500 Diamonds + 25 promo chips automatically (and reused-card attempts
--      refund and cancel automatically); agents monitor Stripe webhook retry
--      telemetry in operational_alert_events without asking the owner to
--      manually verify receipts. Dedicated financial_alerts routes
--      (vip_signup_promo_chips, vip_signup_promo_diamonds) and Stripe dispute
--      routes remain owner_hears = true.
--   2. Close stale firing operational_alert_events row 463068 for the already
--      refunded and canceled invoice in_1Upil0QMAlYoh8I4ZqJAqOBC through its
--      authoritative :resolved twin in fn_record_operational_alert, and remove
--      the false-positive bell card 9c37f322-9ce8-4467-94ee-f01bf9754e23 while
--      retaining the owner_attention_notices ledger receipt.
--
-- Law test: tests/a-paying-player-left-unpaid-reaches-the-owners-bell.law.test.ts
-- @live-proof: (SELECT EXISTS (SELECT 1 FROM smarter_private.owner_attention_routes r WHERE r.route_key = 'stripe_vip_payment_unconfirmed' AND NOT r.owner_hears AND r.title IS NULL) AND NOT EXISTS (SELECT 1 FROM public.operational_alert_events e WHERE e.id = 463068 AND e.status = 'firing'))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

INSERT INTO smarter_private.owner_attention_routes
  (route_key, alert_store, source, source_is_prefix, alertname, owner_hears, title, hold_seconds, reason)
VALUES
  ('stripe_vip_payment_unconfirmed', 'operational_alert_events', 'worldhub.stripe-webhook', false,
   'StripeVipPaymentUnconfirmed', false, NULL, 1800,
   'Owner direction 2026-12-23: VIP membership, 500 Diamonds and 25 promo chips (or automatic card-reuse refund and cancellation) settle automatically; webhook retry telemetry is handled by agents and never asks the owner to verify receipts.')
ON CONFLICT (route_key) DO UPDATE
SET owner_hears  = EXCLUDED.owner_hears,
    title        = EXCLUDED.title,
    hold_seconds = EXCLUDED.hold_seconds,
    reason       = EXCLUDED.reason;

DO $close_463068$
DECLARE
  v_event record;
BEGIN
  SELECT e.id, e.event_key
    INTO v_event
    FROM public.operational_alert_events e
   WHERE e.id = 463068
     AND e.source = 'worldhub.stripe-webhook'
     AND e.alertname = 'StripeVipPaymentUnconfirmed'
     AND e.status = 'firing'
     AND e.payload->>'invoice_id' = 'in_1Upil0QMAlYoh8I4ZqJAqOBC'
     AND NOT EXISTS (
       SELECT 1 FROM public.vip_paid_invoice_terms t
        WHERE t.stripe_invoice_id = 'in_1Upil0QMAlYoh8I4ZqJAqOBC'
     )
     AND EXISTS (
       SELECT 1 FROM public.stripe_webhook_events w
        WHERE w.event_id = 'evt_3Upil1QMAlYoh8I40e7kMUxS'
          AND w.event_type = 'charge.refunded'
          AND w.processing_status = 'done'
     )
     AND EXISTS (
       SELECT 1 FROM public.stripe_webhook_events w
        WHERE w.event_id = 'evt_1Upil7QMAlYoh8I4LU2ii0hs'
          AND w.event_type = 'customer.subscription.deleted'
          AND w.processing_status = 'done'
     );

  IF FOUND THEN
    PERFORM public.fn_record_operational_alert(
      'worldhub.stripe-webhook',
      v_event.event_key || ':resolved',
      'StripeVipPaymentUnconfirmed',
      'resolved',
      'info',
      jsonb_build_object(
        'invoice_id', 'in_1Upil0QMAlYoh8I4ZqJAqOBC',
        'resolved_by_event_id', 'evt_3Upil1QMAlYoh8I40e7kMUxS',
        'resolves', v_event.event_key,
        'resolves_event_ids', jsonb_build_array(v_event.id),
        'resolved_at', clock_timestamp(),
        'summary', 'VIP payment in_1Upil0QMAlYoh8I4ZqJAqOBC automatically refunded and subscription canceled.',
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'
      )
    );
  END IF;

  DELETE FROM public.notifications n
   WHERE n.id = '9c37f322-9ce8-4467-94ee-f01bf9754e23'::uuid
     AND n.data->>'source' = 'owner-attention'
     AND n.data->>'alert_store' = 'operational_alert_events'
     AND n.data->>'alert_key' = '463068';
END
$close_463068$;

-- Probe: a firing StripeVipPaymentUnconfirmed row past its 30-minute hold
-- never pages the owner's bell.
DO $probe$
DECLARE
  v_alert_id bigint;
  v_out jsonb;
BEGIN
  INSERT INTO public.operational_alert_events
    (source, event_key, alertname, status, severity, received_at, last_received_at, payload)
  VALUES
    ('worldhub.stripe-webhook', 'probe:stripe_vip_payment_unconfirmed_silent_to_owner',
     'StripeVipPaymentUnconfirmed', 'firing', 'critical',
     clock_timestamp() - interval '2 hours', clock_timestamp() - interval '2 hours',
     jsonb_build_object('invoice_id', 'in_probeVipSilent', 'summary', 'Probe VIP webhook retry'))
  RETURNING id INTO v_alert_id;

  v_out := smarter_private.reliability_owner_attention_notices(NULL);
  IF EXISTS (
    SELECT 1 FROM smarter_private.owner_attention_notices n
     WHERE n.alert_store = 'operational_alert_events'
       AND n.alert_key = v_alert_id::text
  ) THEN
    RAISE EXCEPTION 'owner-attention probe: StripeVipPaymentUnconfirmed still paged the owner (%)', v_out;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
