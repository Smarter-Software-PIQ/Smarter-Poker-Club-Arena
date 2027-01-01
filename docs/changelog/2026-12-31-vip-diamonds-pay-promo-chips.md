# VIP Diamonds pay promo chips (2026-12-31)

The owner's rule: Diamonds from a purchased pack, its bonus included, pay regular chips on Diamond Spins. Diamonds
received in a $1 VIP month or a VIP renewal are restricted, so they pay promo chips.

That is already how it works, because only a settled Diamond purchase writes a `diamond_purchase_lots` row. Nothing held
it in place. Now:

- `tests/purchased-diamond-spins-pay-unrestricted-chips.law.test.ts` runs production's own three VIP grants (the $1
  month, a renewal, the lifetime month) and spends each on a spin. All pay promo chips. The same player's purchased
  Diamonds still pay regular chips.
- `tests/only-paid-diamond-purchases-create-purchase-lots.law.test.ts` refuses a VIP grant that writes a lot, and now
  also sees one written by `MERGE`, `COPY` or by raising `issued` on a lot that exists.
- `scripts/ci/test-diamond-pack-bonus-postgres.mjs` shows that a VIP checkout, by card or through the app store, cannot
  settle as a Diamond purchase.

Tests only. No function, balance or player row changes.
