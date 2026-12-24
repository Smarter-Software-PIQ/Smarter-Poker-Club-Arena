# Player Stats timed out for a member with a long history

Read from production on 2026-12-23. No alert row existed.

- API log, 14:06Z to 16:13Z: 6 HTTP 500 answers from `ca_player_stats_overview_separated`, all from one iPhone. The
  three read in detail (16:12:46Z twice, 16:13:02Z) are one member and ran 8.08 s. Other members: 0.1 to 0.8 s.
- Postgres log: each was cancelled inside `ca_player_recorded_hand_coverage`.
- That member has 6,357 hands. Saved times exist for all of them, and a saved postflop pair for 6,200.

`EXPLAIN (ANALYZE, BUFFERS)` of the function's joins for the member's 4,356 tournament hands, read-only:

|                      | old join                 | new join |
| -------------------- | ------------------------ | -------- |
| time                 | 3,642 ms                 | 102 ms   |
| `hand_history` pages | 17,424 (5,552 from disk) | 384      |

The old join ran first, so part of its time is cold storage. The page counts do not depend on that.
