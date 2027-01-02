# The Stats Rollup Does Only The Work Left (2026-12-31)

**What was wrong.** `ca_roll_hand_stats_forward()` runs every 15 minutes with a 25 second budget. It took 32.5 s on average over 1,588 runs, 234 s at worst, and read about 23,000 pages from disk each time. Its caller gives up at 75 seconds.

**Why.**

- Every hand's rows are already written when the hand is saved. The job worked them all out again and threw them away.
- The trim to 1,000 rows a player read the whole 2.17 million row index to find about 7,000 rows.

**Now.** A chunk whose hands all have their rows is passed over. The trim reads each player's own rows, at most 20,000 deletions a run. The rows kept are the same.

| measured on production, December 31 | before               | after                |
| ----------------------------------- | -------------------- | -------------------- |
| finding the rows to trim            | 6.2 s, 241,930 pages | 0.16 s, 27,007 pages |
| proving 1,009 hands are complete    | not done             | 0.018 s, 4,606 pages |

The new function itself has not run on production; these are its two new reads, timed alone.

**Prime time.** The trim still waits from 19:45 to 22:30 Chicago. The rollup used to fall hours behind in that window and came back to those players later. It now keeps up, so until 02:00 the trim looks back over the evening.

Proof: `tests/unit/theStatsRollupDoesOnlyTheWorkLeft.pg.test.ts`, on real PostgreSQL.
