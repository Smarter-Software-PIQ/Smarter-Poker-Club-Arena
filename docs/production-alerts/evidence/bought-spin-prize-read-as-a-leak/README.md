# Bought-Diamond prizes were reported as promo leaks

Alerts 466638 (`PromoUntrackedLeakDetected`, critical) and 466639 (the club owner's copy), 2026-12-31 16:35Z.

**What the alert said:** 6 untracked promo credits, 6.51 chips, audit run `bd94d7f8-207e-4943-bd97-1eeb0dc26d0a`.

**What happened:** one player in Kings Club won five wheel prizes and one Donkey Cross prize between 16:26:15Z and 16:27:24Z.

- The five wheel spins (`wheel_spins`) each record `purchased_diamonds_used = 100`, `free_diamonds_used = 0`, `payout_unrestricted = true`.
- The Donkey Cross prize came from bonus award `23bb13fa`, started by spin `b5b4f4a3`, which is also `payout_unrestricted = true`.
- The two payment receipts read in full (`chip_transactions`) carry `payout_unrestricted: true`. The rule below reads all six through their spins.

The first spin ever recorded as `payout_unrestricted` was at 16:25:37Z that day, so this was the first time the check could meet one. Of 232 audit runs, this was the only one that reported a leak.

**The rule tried on production, read-only, 17:11Z.** Game prizes paid from a promo wallet since 12:00Z:

| play-through recorded | rule says bought | prizes |
| --------------------- | ---------------- | ------ |
| yes                   | no               | 208    |
| no                    | yes              | 9      |
| yes                   | yes              | 0      |
| no                    | no               | 0      |

**Cost:** 2,405 prizes from four days took 0.7 s, about 0.09 ms each (`EXPLAIN ANALYZE`).

**Regression:** `tests/a-prize-from-bought-diamonds-is-not-a-promo-leak.law.test.ts` runs production's functions on a scratch PostgreSQL. It first shows the old check reporting three bought prizes, then installs the migration and shows none.
