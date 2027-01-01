# 2026-12-25: A Paid Jackpot Share Closes Its Alert

**What stayed open.** An alert from Dec 3, 2:07 PM Chicago said a player was owed 35.42 jackpot chips. The share was paid 39 minutes later, and the alert still said it was owed on Dec 25. A second, critical alert from Nov 30 was an echo of a hand alert that had already been closed.

**Why.** `smarter_private.financial_alerts_proven_over` closes money alerts on receipts, and it had no branch for a parked share, although two writers raise one. For the echo, the original alert was closed by hand in words that did not start with `verified`, so the echo rule never accepted it.

**The fix.** The same resolver now closes a parked-share alert when every share it names has a paid row and a recipient row of the same amount. One unpaid share keeps it open. An echo of a hand alert closed by hand also closes when the hand itself proves it: disposed, no submission, no history row. There is no new job and no chips move.

**How it is held.** `tests/unit/aPaidJackpotShareClosesItsAlert.pg.test.ts` runs the captured production function before and after the migration on real PostgreSQL. `tests/a-paid-jackpot-share-closes-its-alert.law.test.ts` keeps the branch in any later rewrite.
