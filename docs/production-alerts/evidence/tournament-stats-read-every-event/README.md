# Tournament statistics read every chip club's events

Read from production on 2026-12-31, read only. No alert row exists; it was found in the database log.

- **API log, 24 hours to 11:18Z:** `ca_player_stats_overview_separated` answered 742 times and failed 18 times with
  HTTP 500, each after 20 seconds. The failures came from 13 of 92 addresses. Successful calls: median 153 ms, 90th
  percentile 5,564 ms.
- **Database log, 24 hours to 11:14Z:** 35 cancelled statements inside the `tournament_rows` read, in 20 different
  hours. That is more than the 18 HTTP 500 answers; the difference was not looked into.
- **Entries per person:** 342 at most.

`EXPLAIN (ANALYZE, BUFFERS)` of the read alone, generic plan, for the person with 342 entries:

| read                                      | pages   | time     | events read              |
| ----------------------------------------- | ------- | -------- | ------------------------ |
| as it was, one month                      | 292,354 | 1,050 ms | every event of 151 clubs |
| entries first, events still joined        | 281,396 | 1,958 ms | 994,217                  |
| entries first, each event looked up by id | 3,037   | 186 ms   | 342                      |

The planner expected 1 club to pass `coalesce(asset,'chips') = 'chips'`; 151 do. The second row shows why reading the
entries first is not enough on its own.

The last row is the text the migration installs (`LATERAL` with `OFFSET 0`), run by itself on production. 265 of its
pages came from disk.

**On disposable PostgreSQL** (12,000 events, 150 clubs): the old body reads the events of every chip club. The new one
reads the player's 40. All 36 combinations of player, window, asset and game mode answer the same.
