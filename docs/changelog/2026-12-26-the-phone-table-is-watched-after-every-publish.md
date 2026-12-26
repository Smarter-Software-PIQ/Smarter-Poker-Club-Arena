# The phone table is watched after every publish

A phone-sized live table was only measured inside the hour-long Post-Deploy E2E suite, and a newer publish replaces that
suite's waiting run: most releases on December 26 were never looked at on a phone. The scoped table proof, sent once for
every published revision, now has a phone half after its desktop half: a live full ring and six-max table on a phone
profile, the approved layout, and twenty seconds of live bets at 393x852 and 390x700. Both halves share one table
selection (`tests/e2e/support/dealingTables.ts`) and one spectator, which is always deleted.

Before merge, the real-app bet test now also deals PLO4 with notes, a double-board PLO5 bomb pot and PLO6 with notes.
A wider run over five kinds of table on six screens found no bet that reads as another player's.
