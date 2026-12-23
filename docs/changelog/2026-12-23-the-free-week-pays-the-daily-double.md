# The free week pays the daily double

Migration `20261223120116`. Installs after `20261223065216` (the one entitlement answer) and
`20261223065439` (the combined activity cap).

## What was wrong

The free first week includes `double_daily_diamonds`, and nothing that pays a daily reward asked for
it. Two bodies decide the rate, each with its own test of `profiles.is_vip`: `daily_v1_is_vip`, for
what is shown and the activity cap, and `award_diamonds_v2`, for what is paid. Changing only the
first would have shown 10 and paid 5.

## What it is now

Both use `fn_vip_entitlement`. Lifetime VIP, a VIP in date and the free week are paid double and have
the 600 a date, 6,000 per 30 dates cap. A pass, an expired VIP and everyone else are paid the
ordinary amount, with 300 and 3,000.

When the week ends the streak goes on: day 4 pays 20 inside the week, day 5 pays 15 after it. Nothing
paid is taken back or paid twice, and what was earned that date counts towards the ordinary cap.

The payment receipt's `is_vip` stays the membership, so a player on the week is not recorded as a VIP.

Nobody is paid differently when it installs: the week is off until `fn_vip_trial_open()` runs.

## Proof

`scripts/ci/test-free-week-daily-double-postgres.mjs`, run by the Daily Missions PostgreSQL step.
