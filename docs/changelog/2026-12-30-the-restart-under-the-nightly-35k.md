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

## What Happened To The Hands In Flight (Added December 31, 2026)

Read only, from the same archived log, `hand_history`, `hand_state_snapshots`, `smarter_private.f06_hand_permits`, `smarter_private.hand_continuation_dispositions` and `chip_ledger`. No player and no house wallet was left a chip out.

| Hands                                        | Cash | Tournament | What Became Of Them                                                                                        |
| -------------------------------------------- | ---- | ---------- | ---------------------------------------------------------------------------------------------------------- |
| In progress at SIGTERM (21:25:37.46)         | 10   | 62         |                                                                                                            |
| Finished and saved before the exit           | 3    | 19         | Normal settlement; rake 0.80 and jackpot 0.30 on the three cash hands, booked in `chip_ledger` at 21:25:41 |
| Dealt during the stop                        | 0    | 1          | One Prime Time Free Buy hand, carried over like the others                                                 |
| Carried over and finished by the next engine | 0    | 44         | Same hand number, same cards, finished 21:27:19 to 21:28:31; every pot paid in full to its winners         |
| Voided, every chip returned                  | 7    | 0          | No `hand_history` row, no rake, no jackpot contribution; 54 of 54 seats restarted on their pre-hand stack  |

**Correction to "The Defect" above.** The seven tables that "retain unproven original hand custody" were cash tables in the Midway Union (0347b43f, 7fcde9fb, a43de46f, bcca01ba, 4bc01179, 706560be, d2700a7f), not tables of the jammed event. The next engine logged `CRASH RECOVERY: Found incomplete hand` for each, marked the snapshot complete and dealt a fresh hand from the same button.

### How To Tell The Three Outcomes Apart

- **Carried over (tournament).** One `hand_history` row whose `started_at` is before the stop and whose `ended_at` is after the new engine came up, with `actions[].timestamp` on both sides of the gap. Its permit in `smarter_private.f06_hand_permits` is `accepted` and its row in `hand_continuation_dispositions` is `retained`, as for any settled tournament hand. `hand_continuations` itself only holds hands that are open right now, so it is empty for a finished hand.
- **Voided (cash).** A `hand_state_snapshots` row with no `hand_history` row for the same `(table_id, hand_number)`, `updated_at` at the moment the next engine started the table, and `disposed` in `hand_continuation_dispositions`. Cash stacks are written at settlement only, so "players retain their last-known stacks" means the stacks from before the hand: blinds and bets come back. The proof is the next snapshot on the table, where `stack + totalInvested` per seat equals the voided hand's.
- **Finished in the stop.** An ordinary `hand_history` row with `ended_at` inside the stop window. Seventeen of these also filed a `ServerTableEngine.post_commit_obligations_pending` warning; the outbox finished that work and the alerts were auto-resolved at 21:29.

In every snapshot read here `hand_state_snapshots.stage` was still `preflop` and `state_json` still held only the blinds, finished hands included, so the recovery line's "stage: preflop" does not mean the hand was still preflop. Table d2700a7f had reached an all-in with run it twice offered when it was cut.

Humans touched: one in a voided cash hand (had not put a chip in, stack unchanged at 35.84), three in tournament hands (each folded by their own choice, one through a pre-set fold that ran during the stop; no stack was changed by the restart). `hand_history.players[].stack` is the stack after forced bets are posted, not the stack before the hand.
