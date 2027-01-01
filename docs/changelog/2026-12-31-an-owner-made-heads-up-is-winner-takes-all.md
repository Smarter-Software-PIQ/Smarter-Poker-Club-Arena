# An Owner Made Heads Up Is Winner Takes All

**What was wrong.** The owner's form sent the six-seat payout, 65/35, for a two-player game, so the loser would have been paid 35% of the pool. Choosing Heads Up also opened the form at six players. And Restart Every was offered for Spins and Heads Up games, which the engine never restarts on a clock, so it did nothing.

**Why it was not seen.** Owner-made Heads Up games had no table (see the note of the same day), so none was ever played or paid.

**Fix.** The owner's door sets winner takes all for two players, whatever is sent. The form shows the same payout, opens Heads Up at two players, and offers Restart Every only where it works.

**Cannot come back.** `anOwnerMadeHeadsUpHasATable.pg.test.ts` and `createTournamentModalAxesAndRecurrence.test.tsx`.
