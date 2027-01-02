# A Roster Asks About Its Viewer Once (2027-01-02)

A busy standalone club was invented on a copy of production's schema: 1,201 members under 30 agents, 60 open tables,
363,802 ledger rows, 8 weeks of hands and 1,503 events. Every read a club page makes was timed. Five of the slowest asked
one question again for every row.

| Read                   | Before                   | After         | Production today       |
| ---------------------- | ------------------------ | ------------- | ---------------------- |
| Cashier, sort keys     | 193 ms, 81,007 blocks    | 52 ms, 17,370 | 315 ms, 13,125 calls   |
| Cashier, one page      | 227 ms, 96,199 blocks    | 56 ms, 18,590 | 241 ms, 18,825 calls   |
| Cashier, whole roster  | 132 ms, 47,343 blocks    | 48 ms, 17,306 | 198 ms, 3,373 calls    |
| Tournament leaderboard | 1,019 ms, 441,994 blocks | 78 ms, 59,296 | 197 ms, 4,124 calls    |
| Player report          | 164 ms, 41,310 blocks    | 109 ms, 7,738 | not separately counted |

**Why.** Whether the viewer may see the Horse mark was asked for every member. Whether a member is active was asked twice a
member, and his name was worked out twice. The leaderboard's check that a player may be listed sat above a sum, and the
planner moved it below: 43,500 askings for 1,200 players.

**Now.** Each is asked once: per call, or per player. Rows, order and who sees what are unchanged, compared row by row for
owner, admin, agent, player, removed member and stranger.

**What keeps it.** `tests/a-roster-asks-about-its-viewer-once.law.test.ts` counts the askings on PostgreSQL, old beside new.
