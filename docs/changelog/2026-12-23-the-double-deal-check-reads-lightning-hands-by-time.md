# The Double Deal Check Reads Lightning Hands By Time (2026-12-23)

Every 15 minutes World Hub's `spin-sweep` asks `fn_detect_double_dealing` whether one table was dealt twice at
once. In busy hours the call was canceled at 8 seconds (8 of 95 calls in 24 hours), so the check saw nothing. Two
failures in a row opened alerts 462438 and 462485 on December 22.

**Cause.** Each hand of the two hour window looked up its Lightning record through an index in random uuid order.
Most hands are classic and have no such record. The lookups read 5,075 pages from disk and took 5.9 seconds.

**Fix.** Migration `20261223031647` reads the Lightning hands of the window by time and joins them in memory:
0.23 seconds and 692 pages on production. What counts as a double deal is unchanged.

**Proof.** `scripts/ci/test-double-deal-detector-postgres.py` runs every earlier case against the new body and
counts the lookups: 20,000 before, 0 after. The law test pins the read.
