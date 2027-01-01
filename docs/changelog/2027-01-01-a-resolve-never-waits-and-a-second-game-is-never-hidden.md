# A resolve never waits, and a second game is never hidden (2027-01-01)

**What was wrong.** A payout or a hand that resolves an alert waited for the incident of that alert, without a limit, and when it lost a deadlock the incident stayed open for good. The alert of a held tournament day could fail the stage write itself. And on December 31 the Nightly's delay at 8:44 PM kept two other real delays, PLO4 0.25/0.50 Classic and PLO5 1/2 Madness, from being sent.

**Why it broke.** The roll-up of a resolved alert was written as part of the write that resolves it. Hand delay and money were limited per kind of alert, so the first game or problem used the limit of all the others. The watch behind hand delay kept one open alert per shape of hand, and the page ledger dropped the tournament from a finding's key.

**The fix.** The roll-up keeps its text and waits 50 ms; what it cannot take it queues, and the ten second job closes the incident after the commit. Hand delay is sent once per game in three hours, at most two messages in any hour, and then one summary that names every slow game and is brought up to date at most once an hour. Money is sent once per problem. From the real grades of December 31 that is three messages where the watch opened 17 alerts. The watch opens an alert for every game that is proven slow.

**What keeps it fixed.** `tests/unit/aSecondGameIsNeverHidden.pg.test.ts` replays that evening and each wait on the bodies production held, then on the fix. A law keeps the marks, and the weekly drill sends two games and two problems and expects two messages of each.
