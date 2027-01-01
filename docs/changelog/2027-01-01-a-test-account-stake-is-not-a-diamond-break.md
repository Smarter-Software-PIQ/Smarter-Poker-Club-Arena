# A test account's stake is not a Diamond break (2027-01-01)

**What was wrong.** At 12:35Z the owner was told that one Diamond account did not reconcile. No Diamond was missing.

**Why it broke.** The trial balance's total row leaves the test accounts out of the player balances. It still counted their stakes in the arena. At 12:27Z a certification account put 2 Diamonds into an open spins day, so the total read 2 apart.

**Why it was rare.** The next hourly snapshot, at :10, stores the stake and the two agree again. Only a test account that plays between :10 and the check at :35 sets it off.

**The fix.** Where the player row leaves the test accounts out, the total leaves their arena stakes out too. No other row, threshold or alert changes. A real break still moves the total by its full amount.

**What keeps it fixed.** `tests/unit/aTestAccountStakeIsNotADiamondBreak.pg.test.ts` runs production's own function on PostgreSQL: the false alert before, and real breaks in players, house and stakes after.
