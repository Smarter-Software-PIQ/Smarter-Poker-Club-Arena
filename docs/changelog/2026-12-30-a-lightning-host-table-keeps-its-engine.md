# A Lightning host table keeps its engine (2026-12-30)

**What was wrong.** Every hand of a Lightning game is dealt at, and settled under the engine lease of, the game's front
table. Its players sit at any table of the game. At 1:18:04 AM Chicago all fourteen players of game f26f6efa sat at its
other tables, so nobody sat at the front table and nobody was watching it. The engine keeps a cash table only while
someone sits or watches, and it let that table go with five hands in play.

- Three hands were voided on the spot. Two had finished: 63836304 (the winner up 2.00) and 63836307 (up 0.50).
- Their results were kept, but nothing brought an engine back to an empty table. Each was asked for eight times with no
  engine to settle it, and was voided at 1:21:15 AM. The bets went back and the winners were not paid.
- The game dealt nothing in between.

This was not the 1:00 AM cutover. That break had ended at 1:05:00 AM.

**Now.** The list the engine works from (`cash_tables_needing_engine`) names the front table of every game whose pool is
open, and the table of every hand still to be settled, whether or not a chair at it is taken. A finished hand is asked
for, and the ask counted, only while its table has a live engine. If no engine comes, the hand is voided and owed at its
own deadline or fifteen minutes after its result was kept, whichever is later.

**Not covered.** The winners of hands 63836304 and 63836307 are not paid by this change.

**Proof.** `scripts/ci/test-a-lightning-host-table-keeps-its-engine.py` replays hand 63836304 on production's bodies in
PostgreSQL 17: the old ones void it, the new ones wait, then settle it as played with chips conserved.
