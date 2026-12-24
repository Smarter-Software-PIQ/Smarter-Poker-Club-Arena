# A VIP Payment Made Through Link Is A Payment (2026-12-23)

**What happened.** At 14:11 UTC a player paid $1. VIP switched on, but the 25 promo
chips and 500 Diamonds were refused with "Invalid VIP invoice identity or paid period".

**Why.** `fn_sp_settle_vip_paid_invoice` (World Hub, 2026-12-20) accepted a charge id
only when it began `ch_`. Stripe names a charge that was not made on a plain card
`py_`. The first fifteen paid signups were all `ch_`. The charge of this payment was
not readable from here, so its prefix is inferred: every other condition of the test
is met.

**The fix.** The settlement and `fn_sp_vip_promo_payment_reversed` accept both. Stripe
redelivers the event, and the award settles through its own idempotent path.

**What else it would have broken.** The $20 renewals of members who pay that way, from
2027-01-11, and any refund or dispute of such a payment.

**Guard.** `tests/a-vip-payment-is-a-payment-whatever-its-charge-is-called.law.test.ts`.
