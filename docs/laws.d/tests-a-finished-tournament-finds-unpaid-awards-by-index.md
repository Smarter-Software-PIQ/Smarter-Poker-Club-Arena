# tests/a-finished-tournament-finds-unpaid-awards-by-index.pg.law.test.ts

Guards `ca_promo_profit_unpaid_award_entry` and `ca_promo_profit_slices_earning`, so a finishing tournament asks about each leftover promo lot by index while it holds its players' rows, and never reads every earning on the platform.
