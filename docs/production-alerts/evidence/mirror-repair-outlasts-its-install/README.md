# mirror-repair-outlasts-its-install (alerts 463579, 463594 to 463601, 2026-12-24)

After #14230 merged at 13:10 UTC, four waiting migrations installed. `20261224043100` was refused at about 13:16 and 13:17
UTC with `ERROR 57014: canceling statement due to statement timeout` (apply runs 51592026300 and 51592031691). Four files
wait behind it. The last, `20261224105002`, lets players accept the December 24 terms.

**Cause.** The file repairs old alert rows while it installs. The repair is meant to stop after 4.5 s, but that limit is
read only between passes, and one pass takes longer than the 8 s the whole file has. The hourly retention job already
calls the same function under a 10 s limit, so installing the slow version would have put that job at risk too.

Timings of the search in each step, read-only on production at 13:18 UTC, without parallel workers unless noted:

| step | before | after | rows found |
|---|---|---|---|
| incident mirrors | over 8 s (refused) | 18 ms | 0 |
| financial mirrors | 1,484 ms | 1 ms | 0 |
| named recoveries | 6,299 ms | 78 ms | 234 both ways |
| Alertmanager (unchanged) | 2 ms | 2 ms | 0 |
| engine alerts (unchanged, may have used workers) | 22 ms | 22 ms | 500 (the limit) |
| single streams (unchanged) | 58 ms | 58 ms | 257 |

**Same result.** `compare.sh <old.sql> <new.sql>` runs both versions on the same random rows in a throwaway PostgreSQL 16:
1,941 rows closed by each, 0 rows differ, first pass 1,349 ms before and 47 ms after.

**Also read:** the versions of the functions and the view that this file and the three behind it say they replace match
production, and three of this file's own probes take 5, 23 and 136 ms against today's functions.

**Not proven:** the whole file, end to end, on production's rows.
