# The low-chips notice reads one person at a time

**What broke.** Once an hour a job lists the players who are out of chips, low, or holding idle free chips, and tells them. At 03:17Z on December 31 the list passed the database's 8 second limit, so nobody was told that hour (alert 466237).

**Why it kept coming back.** #15080 and #15186 each made the list faster but left it at 4.5 to 6.3 seconds in ordinary hours. Four steps still read whole history tables to answer for a few hundred people. The last-play step read a 33 million row ledger with no date limit. The cost grew with the platform, not with the list.

**What changed.** Those four steps look each person up through indexes that already exist. The rest of the function is unchanged.

**Proof on production, rolled back.** Both versions returned the same 227 rows in the same order. The new one took 2.4 seconds, run first. The installed one took 6.8 seconds, run second on a warmer cache.

**Pinned by** `tests/low-chips-reads-one-person-at-a-time.law.test.ts`, which refuses the version that failed. `DatabaseCallNearItsTimeLimit` and `SignupFunnelHealth` already report a slow or failed read to the alert store.
