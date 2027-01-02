# January 2, 2027: a table waiting for a second player is not a late hand

**What was wrong.** The late-hand record gave 52.1 s, 46.1 s, 34.8 s and 31.1 s as the longest cash delays of January 1 and 2. Each was a heads-up table. One player left, and the next sat down 30 to 55 seconds later. The real longest delay was under 4.2 seconds.

**Why.** The engine writes the step a gap was spent in on the next hand (`cadence.top_phase`) and leaves these waits out of its own next-hand line. The ruler in the database never read it.

**Change.** `20270102152636` changes three functions for cash tables only. `fn_ca_hand_gap_unintended_delay` leaves the pair out, the classification runbook names it `waiting_for_players`, and `fn_ca_felt_latency` marks it idle. Tournament tables are still graded.

**Guard.** `scripts/ci/test-hand-gap-watch.py` runs on production's own text: before the file the wait is graded late, after it is not, and a slow step at a cash table is still late. The law pins the step names to the engine.

Rows already written to `ca_hand_gap_watch_history` are not rewritten.
