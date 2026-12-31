# A restart keeps the blinds of the hand before a bomb pot

Written September 8 as #3892, which never merged. Rebuilt on today's restore, which reads the posted blinds.

**What happened.** When an engine restarted a table whose last hand was a bomb pot, the table took back a big blind nobody had posted. The first hand after the restart could charge the wrong seat.

**Why it broke.** The live rotation records a big blind only when one is posted, and a bomb pot posts none. The restart restore did not know that rule. It read the latest hand, found no post, and walked from the bomb pot's button instead. The engine is replaced every three hours, so the case comes round on any table that runs bomb pots.

**The fix.** The button still comes from the latest hand. When one of the hands read has no big blind post, which is how a bomb pot looks in the history, the blinds come from the last two hands that posted them. If that read fails, the table restores the button and no blind.

**What stops it returning.** `ARestartKeepsTheBlindsBeforeABombPot.law.test.ts`: one bomb pot, several in a row, a dead small blind with a bomb pot between, a refused read, and one read for an ordinary table.
