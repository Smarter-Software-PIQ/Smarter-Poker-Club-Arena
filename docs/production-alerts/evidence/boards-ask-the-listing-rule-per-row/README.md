# boards-ask-the-listing-rule-per-row

Found on 2026-12-31 by listing every database call the gateway answered with a 500 after 2.9 seconds or more. No alert had named it.

`fn_ca_club_preflop_board` at the gateway (`edge_logs`, POST requests):

| When                              | Answers                                      |
| --------------------------------- | -------------------------------------------- |
| 2026-12-29 17Z to 2026-12-30 06Z  | all 200, hourly means from 126 to 1,525 ms   |
| 2026-12-30 07:42Z to 23:10Z       | 139 requests, all 500, at the 8 second limit |
| after 23:10Z to 2026-12-31 07:00Z | not asked                                    |

`client_error_events` for `/hub/club-arena/leaderboard` over the same time: 155 reports, one person.

The new reads on production for Midway, in a self-aborting block (nothing was written). The old body was not timed, because it does not finish inside the limit:

```
PROBE [weekly rows=526 players=149 listed=149 new=285ms] [monthly rows=1509 players=285 listed=285 new=353ms] [all_time rows=43575 players=896 listed=851 new=970ms]
```
