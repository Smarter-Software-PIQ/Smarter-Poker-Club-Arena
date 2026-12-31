# A spent promo fee never pays for the next promo

**What players saw.** From December 30 a promo unlock was refused by the database, and the refusal undid whatever asked for it: one player's Plinko start (40 times in four minutes), tournament entries, a cash-out, and a cash table's close (over 280 times in 20 minutes).

**Why it broke.** `20261230075000` starts the fee pool at the oldest open promo and leaves older promos out of the requirement. `fn_ca_promo_unlock_paid` still charges the fees of every promo closed after the pool began. Where an older promo had closed while a newer one was open, the state said "paid" and the unlock was refused.

**Why no check caught it.** `tests/promo-cashout-v2-hardening.law.test.ts` replaces the fixture's fee reader with production's, which has no fees to read there, so no unlock is ever due in that suite. In production the sweep wrote the refusal to `ca_promo_profit_sweep_state.last_error`, and nothing read it.

**What holds it now.** The requirement counts the same spent fees the unlock charges. The sweep's error opens one alert, `PromoUnlockSweepFailing`.
