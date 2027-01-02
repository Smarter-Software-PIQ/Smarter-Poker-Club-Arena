# club-stats-rollup-over-budget

Read on production (project PokerIQ-Production), 2026-12-31 20:11Z to 20:14Z. Every query was a read.

| reading                                                       | value                                                                                                |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `pg_stat_statements`, `ca_roll_hand_stats_forward`            | 1,588 calls, mean 32,522 ms, max 234,159 ms, 23,202 disk pages a call                                |
| hands from 14:00Z to 20:10Z with no `ca_hand_player_stat` row | 0 of 19,937                                                                                          |
| hands in three hours whose row count equals `n_players`       | 10,986 of 10,986                                                                                     |
| trim's row search as installed (`EXPLAIN ANALYZE`)            | 6,192 ms, 215,074 hit + 26,856 read, 6,748 rows. Parallel index-only scan of the whole table's index |
| the same search player by player                              | 155 ms, 26,975 hit + 32 read, 6,789 rows                                                             |
| completeness check over 15 minutes of hands                   | 18 ms, 4,606 hit, 1,009 hands                                                                        |
| `probe_heartbeats`, `club-stats-maintenance`, last 28 runs    | 2 `partial`: "stat rollup: work budget exhausted" at 75,003 ms                                       |

The two searches ran seconds apart, so the second found pages the first had loaded. The total pages, 241,930 against 27,007, do not depend on that.

**Installed body:** md5 `177492b3a75f5660742ff8e9bf24ac73`. The test rebuilds it from the four migrations that made it and checks that md5.

**On the installed body** three of the nine tests fail: work done again, 300 hands a run in prime time, evening players not trimmed. The other six pass on both bodies, including the one that compares the rows kept.
