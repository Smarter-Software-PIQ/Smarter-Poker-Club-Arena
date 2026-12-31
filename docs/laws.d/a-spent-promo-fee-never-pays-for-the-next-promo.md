# tests/a-spent-promo-fee-never-pays-for-the-next-promo.law.test.ts

Fees an earlier promo spent never make the next promo look paid, so an unlock the state calls due is never refused by `ca_promo_unlock_is_paid_for` and a table close, cash-out or game entry is never rolled back by it. A promo is freed at exactly its own 4x, a lost promo that spent nothing adds nothing, and a promo sweep that fails for any account opens one alert that resolves when none is failing.
