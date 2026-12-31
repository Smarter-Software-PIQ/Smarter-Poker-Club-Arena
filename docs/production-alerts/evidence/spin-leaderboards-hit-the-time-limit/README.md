# spin-leaderboards-hit-the-time-limit

Read from production on 2026-12-31 between 08:20 and 08:25 UTC. Nothing was written.

| read                                                                  | result                                                                                                         |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Requests in the 24 hours to 07:45 UTC (earlier run, `edge_logs`)      | 2 of 2 failed at 8 s; 2 more on December 30                                                                    |
| Plan with the argument unknown (`force_generic_plan`, `EXPLAIN` only) | 192,458 Spins expected; sequential scan of `tournament_players` with the filter `fn_ca_listed_player(user_id)` |
| Plan with the date known                                              | index on `ended_at`, then each Spin's entries                                                                  |
| Real week (`EXPLAIN ANALYZE`)                                         | 335 Spins, 1,005 seats, 392 ms before the listing rule                                                         |
| Rows in `tournament_players` (`pg_class` estimate)                    | 3,356,033                                                                                                      |
| New shape, in one self-aborting block                                 | 511 ms; 1,005 seats, 607 players                                                                               |
| Old rules with the date known, same block                             | 809 ms; the same seats, players and row checksum                                                               |

The installed function does not finish on production, so its own answer was not compared there. `scripts/ci/test-spin-leaderboards-are-planned-for-their-window.py` compares the two bodies for five windows on a small database. It passed on PostgreSQL 16 locally. CI runs it on 17.
