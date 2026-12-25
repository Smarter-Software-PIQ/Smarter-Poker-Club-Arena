# Every promo unlock is counted again from the raw fees

Dan approved a second count on 2026-12-24: "recalculate every unlock from the raw fees and alert you if any were released early."

An unlock is refused when its fees were already spent, but the figure it is checked against came from the same code that asks for the unlock. When that code counted a fee twice, as it did until 2026-12-24, the receipt agreed with the mistake.

- Each unlock receipt now says from when its fees were counted (`pool_from`). A trigger writes it, never the caller.
- `fn_ca_promo_recount_unlocks` adds up the same period straight from the fee tables, sharing no code with the unlock. An account that comes up short raises one critical incident.
- It runs in the hourly promo audit, so there is no new job.

Checked on production with the same reading at midnight Chicago, December 25: 426 accounts, none short, median difference 0.00. The unlocks made before this file have no `pool_from`; that reading is their check.

Pinned by `tests/promo-unlock-rules.law.test.ts`.
