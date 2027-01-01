# tests/the-promo-fee-readers-move-together.law.test.ts

A migration that changes what counts as a promo fee (`fn_ca_promo_fee_events`) also changes the independent recount (`fn_ca_promo_recount_unlocks`) and the member statement (`fn_ca_promo_statement`), or names each reader it leaves alone with `-- @fee-reader-unchanged: <function> - <reason>`. `20261230055000` credited embedded Spin rake in the first only, and 73.36 chips of correct unlocks were reported as ledger drift (2026-12-30).
