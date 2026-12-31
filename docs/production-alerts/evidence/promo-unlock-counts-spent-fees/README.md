# promo-unlock-counts-spent-fees (read 2026-12-31, 02:06Z to 02:12Z)

Read-only queries against production. Accounts are named by the first eight characters of the promo or account id.

## Refusals of `ca_promo_unlock_is_paid_for`, by caller (postgres logs, 24 hours to 02:08Z)

| caller                                       | promo               | refusals | first            | last                             |
| -------------------------------------------- | ------------------- | -------- | ---------------- | -------------------------------- |
| `fn_cash_hourly_table_close`                 | 9a7f1f0a            | 253      | 01:51:24Z        | 02:08:11Z, still going at 02:14Z |
| `fn_wheel_plinko_begin`                      | a8d26686 (a person) | 40       | 21:43:02Z Dec 30 | 21:46:54Z Dec 30                 |
| `fn_register_horse_for_tournament_to_target` | a7c73d96, 9a7f1f0a  | 6        | 01:17:24Z        | 01:51:22Z                        |
| `fn_cashout_seat_occupancy`                  | 9a7f1f0a            | 1        | 02:08:01Z        | 02:08:01Z                        |
| not named in the log                         | a7c73d96            | 2        | 12:57:21Z Dec 30 | 23:02:11Z Dec 30                 |

## Accounts whose state says "paid" and whose unlock is refused (state cache)

| account  | person | fees since the pool began | open promos need | already spent on closed promos |
| -------- | ------ | ------------------------- | ---------------- | ------------------------------ |
| 94e0ade5 | yes    | 4.60                      | 3.28             | 3.72                           |
| 61dfa2a0 | yes    | 1.36                      | 1.20             | 1.00                           |
| 9913f900 | yes    | 4.19                      | 1.20             | 4.00                           |
| c40e0d3a | yes    | 10.66                     | 10.00            | 6.04                           |
| 4e5a0000 | no     | 436.05                    | 416.40           | 419.24                         |

`ca_promo_profit_sweep_state.last_error` held the refusal for the same five accounts. The table close is 0b7b31ad, whose cached state was being recomputed as fees arrived. Eleven accounts were due in the cache; the other six are not refused and are unchanged by the fix.

## The law, before and after

Without the migration: 3 of 4 cases fail, two with `violates check constraint "ca_promo_unlock_is_paid_for"`. With it: 4 of 4 pass.

## What the fix decides

"Already spent" is what `fn_ca_promo_unlock_paid` has always charged: the whole 4x of a promo closed after the pool began, including fees paid before the pool began. The fix keeps that figure, so nobody's promo unlocks later than it does today. Charging only the part paid after the pool began would be a rule change.
