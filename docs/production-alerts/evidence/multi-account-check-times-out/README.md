# multi-account-check-times-out

Read on production (project PokerIQ-Production), 2027-01-01 01:20Z to 01:25Z. Every query was a read; the trial copy was a temporary function.

| reading                                                         | value                                                      |
| --------------------------------------------------------------- | ---------------------------------------------------------- |
| failed runs, `cron_execution_log`, December 22 to 31            | 6 (December 22, 26, 27 twice, 28, 30)                      |
| `detect_multi_account_v3` mean, board note of December 23       | 4.9 s over 461 calls                                       |
| the same call in the gateway log, 24 hours to 2027-01-01T01:20Z | 48 calls, hourly means 8.1 to 13.7 s, longest 17.0 s (02Z) |
| limit                                                           | 18 s                                                       |
| staff check filters in the plan of the function's first half    | 7,123 + 4,231 rows, 2.0 s of 2.7 s                         |
| the same half with distinct players made first                  | 3,157 players, 0.57 s                                      |
| installed, then new                                             | 6.81 s, 1.96 s; 35 rows each, 0 different                  |
| new, then installed                                             | 2.02 s, 3.46 s; 35 rows each, 0 different                  |

The installed function was faster when it ran second, so part of its 6.81 s was reading pages from disk.

**Not explained:** scheduled calls take about 10 s, longer than either direct run. The whole job takes 27 to 31 s; the rest of it is in `smarter-poker-workers`, which this lane cannot read.

On the installed body the "asks at most twice a player" test fails: it asks once for every sighting.
