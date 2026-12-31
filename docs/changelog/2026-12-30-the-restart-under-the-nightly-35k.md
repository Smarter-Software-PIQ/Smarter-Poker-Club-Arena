# The Restart Under The Nightly 35K (December 30, 2026)

All times America/Chicago. Companion to `2026-12-30-nightly-35k-restart-loop.md`. Source: the archived container log `engine-20261231T040032Z-started20261231T032607-05fb5bd69468-efbebf94.log.gz` and `engine_lifecycle_logs`, read only.

## What The Engine Did With Its Thirty Seconds

`docker restart -t 30` sent SIGTERM at 21:25:37.46. The engine exited by itself at about 28.7 s, with status 1. It was not killed.

| Since SIGTERM | Step                                                                                                | Took   |
| ------------- | --------------------------------------------------------------------------------------------------- | ------ |
| 0.0 s         | signal received, bulkheads opened                                                                   |        |
| 1.2 s         | services, ownership barrier, realtime channels                                                      | 1.2 s  |
| 3.6 s         | discovery and admission drain                                                                       | 2.4 s  |
| 15.8 s        | between-hands drain, 89 tables: "Drain window elapsed with 71/89 table(s) still mid-hand"           | 12.2 s |
| 20.0 s        | final lifecycle drain                                                                               | 4.2 s  |
| 25.3 s        | dealer and manager stops (slowest manager 5.3 s)                                                    | 5.3 s  |
| 26.7 s        | equity pool, horse workers and telemetry                                                            | 1.4 s  |
| 26.7 s        | `GameServer.shutdown_failed`: 7 tables "retain unproven original hand custody"; leases not released |        |
| 28.7 s        | exit 1 (the fixed two second wait after a failed shutdown)                                          | 2.0 s  |

## The Defect

The drain parks every table after its current hand with `pauseAfterHand(12 s)` and waits 12 s. The 12 s on the pause is that table's own safety timeout, counted from the moment it parks. The first table parked 3.9 s in, so its pause ran out at 15.9 s, just as the drain window closed, and the others followed. From 15.9 s to 20.0 s seventeen tables logged "Pause safety timeout after 12s - resuming to avoid a wedged table" and went back to dealing (five hand-number allocations, a run-it-twice offer) while shutdown was still running. The dealer stops at 20.0 s cut those hands.

The seven tables that kept custody of an unproved hand were not among the seventeen: they were mid-hand when the window closed, in an event whose settlements were blocked by the jam described in the companion entry. Keeping that custody is the designed, fail-closed answer; the next engine recovers those hands.

## The Fix

`GameServer.performStop` now holds a parked table for `SHUTDOWN_PARK_HOLD_MS` (120 s), longer than the whole shutdown can last (`SHUTDOWN_DEADLINE_MS`, 40 s, exits the process first). The wait for hands to finish is still 12 s. Law: `server/src/aTableParkedForShutdownStaysParked.law.test.ts`.

## What Was Not Changed, And Why

The engine's shutdown budget is 40 s by design: 12 s of drain plus 25 s for the horse journal and telemetry stops, pinned 3 s inside the deadline (`telemetryGapRelay.test.ts`), and the deadline is pinned inside the 45 s grace every release uses (`docker stop -t 45` in `server/scripts/engine-up.sh`; `tests/unit/deployCannotPinStaleCode.test.ts`). A stop with a 30 s grace is shorter than that budget. A manual restart should give the engine the same 45 s the release gives it.
