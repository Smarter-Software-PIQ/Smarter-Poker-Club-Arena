# finished-event-keeps-its-bust-clock

Alert rows 466453, 466455, 466456, 466460 and 466466 (`TournamentBustsNotRecorded`, critical, 2026-12-31 07:54 to 08:09 UTC). Read from production at 08:06 and 08:10 UTC, read only.

| tournament                      | last hand    | loser recorded | event closed | alert started |
| ------------------------------- | ------------ | -------------- | ------------ | ------------- |
| `4d2e30b9` NLH Heads-Up 1 Turbo | 07:49:15.209 | 07:49:15.274   | 07:49:16.514 | 07:54:30      |
| `f632cb4e` PLO4 Heads-Up 2      | 07:51:42.281 | 07:51:42.327   | 07:51:44.201 | 07:56:45      |
| `5d96876c` NLH Heads-Up 1 Turbo | 07:51:58.021 | 07:51:58.081   | 07:51:59.568 | 07:57:00      |
| `eed64d65` NLH Heads-Up 1 Turbo | 08:00:23.097 | 08:00:23.180   | 08:00:24.608 | 08:05:30      |
| `5990d2df` PLO4 Heads-Up 5      | 08:04:18.803 | 08:04:18.853   | 08:04:20.844 | not read      |

All five are `COMPLETED` with nobody left `playing`. `select * from public.fn_ca_bust_backlog_stalled(1)` returned no rows at 08:06 UTC.

## Tests

- `server/src/observability/aFinishedEventHasNoBustWaiting.law.test.ts` on `origin/main` 6b462215c: 2 failed, 1 passed (`expected 301000 to be +0`). With the fix: 3 passed.
- Eight neighbouring files (freeze signals, watchdog budget, stalled sweep, rebuilt event, terminal adoption and cleanup, satellite finish, time bank per level): 83 passed.
- `tsc --noEmit` in `server/`: exit 0.
