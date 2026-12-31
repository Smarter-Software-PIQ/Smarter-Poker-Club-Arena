# trivia-standings-hit-the-time-limit

Found by hand on 2026-12-31 while tracing alert row 466415. No alert was raised for it.

Gateway log (`edge_logs`), 2026-12-30 07:45Z to 2026-12-31 07:40Z:

| Call                                       | Last 200  | 500s                             | Median of the 500s |
| ------------------------------------------ | --------- | -------------------------------- | ------------------ |
| `trivia_monthly_championship_standings_v1` | 19:29:36Z | 173, from 19:32:05Z to 06:43:05Z | 8,073 ms           |
| `trivia_championship_event_status_v1`      | 19:29:36Z | 174, over the same time          | 8,080 ms           |

Before 17:35Z on December 30 the standings had a median of 155 ms over 10 calls.

December 2026 had 54 settled public tournaments, 13,824 results and 1,036 players. The old body asked `fn_ca_listed_player` for each result.

Old and new bodies on production, in one self-aborting block with the new body in `pg_temp` (nothing was written):

```
PROBE new=185ms old=9204ms same=t items=100
```

`trivia_championship_awards` held no rows for any month when it was read.
