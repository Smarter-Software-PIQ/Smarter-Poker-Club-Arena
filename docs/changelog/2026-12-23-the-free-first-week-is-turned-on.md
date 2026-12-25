# The free first week is turned on

Migration `20261223121933`. It is one call, `SELECT public.fn_vip_trial_open()`, behind a check.

It refuses, and turns nothing on, unless the entitlement answer (`20261223065216`) and the daily
double (`20261223120116`) are installed, an engine is running, and the statement statistics show
that the engine (`service_role`) and players (`authenticated`) have asked the entitlement answer
through the API at least 20 times each. Only the engine and client of this programme ask it.

It cannot see that an engine or client which asked was rolled back since. Check the release first.

It also builds the two indexes the free week's reads lacked: `vip_paid_invoice_terms (user_id)` and
`ca_signup_promo_verified_phones (phone_hash)`.

`tests/unit/freeWeekSwitch.pg.test.ts` runs the real file through every refusal.
