# First Place Is Never Nearly Double Second (2026-12-23)

Dan: "the payouts in the mtt's are too top heavy. there is too much of a gap between 1st and 2nd, and that money should be given more to 2nd place."

**Cause.** `fn_ca_payout_structure` weighed every place 1 / place^0.8, so first was paid 1.74 times second in every field.

**Change.** Places 1 to 9 carry their own weights (multiples of tenth place): 5.23, 3.90, 2.92, 2.28, 1.87, 1.585, 1.38, 1.22, 1.10. Jumps from first down: 34, 34, 28, 22, 18, 15, 13, 11, 10 percent. The nine take the same share of the pool as before, so tenth place down is unchanged (at most 0.01 of a percent, from rounding).

| Place | 35K, 59,979.50 pool: was | now      | 40K Mystery, 74,400 pool: was | now      |
| ----- | ------------------------ | -------- | ----------------------------- | -------- |
| 1     | 6,939.63                 | 5,752.03 | 9,657.12                      | 8,005.44 |
| 2     | 3,988.64                 | 4,288.53 | 5,542.80                      | 5,966.88 |
| 3     | 2,879.02                 | 3,214.90 | 4,010.16                      | 4,471.44 |
| 4     | 2,291.22                 | 2,507.14 | 3,184.32                      | 3,489.36 |
| 5     | 1,913.35                 | 2,057.30 | 2,663.52                      | 2,864.40 |
| 6     | 1,655.43                 | 1,745.40 | 2,298.96                      | 2,425.44 |
| 7     | 1,463.50                 | 1,517.48 | 2,038.56                      | 2,112.96 |
| 8     | 1,313.55                 | 1,343.54 | 1,830.24                      | 1,867.44 |
| 9     | 1,199.59                 | 1,211.59 | 1,666.56                      | 1,681.44 |

**Checked.** On private PostgreSQL 16, old against new for every field from 1 to 2,000 entries: each ladder sums to exactly 100.00, no place pays more than the one above it, paid places are unchanged, first is at most 1.343 times second. In production (read only, 14 days) every cash MTT ladder with entries equals this function's output, so no format has a second curve.

**Not changed.** Finalized pools keep their booked ladder. Spins pay their tier, satellites pay seats, Sit & Gos are winner take all, and a Mystery Bounty of ten or fewer entries keeps the owner's 50/30/20. `AShortStackJamPricesThePayJump.test-support.ts` keeps the older ladder on purpose: it rebuilds a hand played under it.
