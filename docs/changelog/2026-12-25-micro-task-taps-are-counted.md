# Micro Task Taps Are Counted (2026-12-25)

The Promotions page sent `micro_task` for every opened Micro Task, and `fn_club_promo_offer_tap` did not have that name in its list, so none was ever recorded. The name is added (`20261225162815`); the owner's results call it Micro Tasks. `tests/every-offer-tap-is-counted.law.test.ts` compares what the page sends, what the server counts and what the owner reads.
