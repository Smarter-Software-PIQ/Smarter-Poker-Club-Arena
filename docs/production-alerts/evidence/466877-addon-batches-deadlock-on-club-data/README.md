# 466877, 466870: add-on batches deadlocked on a club's event total

All times UTC, January 1, 2027. Event: Nightly 35K (NLH), `d66a661a-4d55-423d-be3c-b2672c0b3041`.

| what                                        | read from                          | value                                                |
| ------------------------------------------- | ---------------------------------- | ---------------------------------------------------- |
| add-on period                               | `tournaments`                      | 02:53:05.9 to 02:54:05.9                             |
| alert 466870 `TournamentAddOnBreakSlow`     | `operational_alert_events`         | started 02:54:26                                     |
| alert 466877 `DatabaseDeadlocksElevated`    | `operational_alert_events`         | started 02:58:59, 30 in 10 minutes, cleared by 03:05 |
| lock log, `detected deadlock while waiting` | Postgres log, 02:52:30 to 02:56:00 | 29 lines, 02:53:08 to 02:54:07                       |
| relation in those 29 lines                  | `parsed.context`                   | `ca_club_data_game_ct`, all 29                       |
| caller in those 29 lines                    | `parsed.context`                   | `fn_process_tournament_horse_addons_batch`, all 29   |
| installed side-by-side batches              | `schema_migrations`                | `20261231203646`, merged 01:10 (#15532)              |

The same two transactions (4196373549 and 4196373551) deadlocked with each other six times from 02:53:08 to 02:53:12: a refused
purchase is undone, but the batch keeps the club row its earlier purchases took.

## Proof

`scripts/ci/test-an-events-add-on-batches-sell-side-by-side-postgres.py`, PostgreSQL 16, real functions:

- Writer and batch as installed: fails. With the first check made non-fatal, the crossing of two clubs gives `1 deadlocks`
  and one batch sells 1 of 2.
- With `20270101030935_an_add_on_batch_writes_each_clubs_event_total_once_at_its_en.sql`: passes, 0 deadlocks, both batches sell 2 of 2, and each club's total equals its players' added up.

## Not shown

How many seconds of the break this cost in total. Other waits in the same minute (a person's or a single purchase waiting for the
event's line) are by design and unchanged.
