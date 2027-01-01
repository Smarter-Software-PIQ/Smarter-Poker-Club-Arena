# Rolling Back The December 30 Freeze Fixes

For the agent on duty if the tournament freeze fixes misbehave while people are playing. Written December 31, 2026 by the independent review of those fixes. All times are America/Chicago.

Read this first: there is no button that puts an earlier engine back. The engine release route only moves forward (the seal keeps a high-water release and refuses any target that is not ahead of it, `server/scripts/engine-release-seal.py`). "Rolling back" here means merging a revert to main and letting the next three-hourly cutover carry it. That takes between about ninety minutes and four and a half hours. Nothing in this runbook restarts, replaces or reconfigures the live engine, and you must not either (`docs/ENGINE-RELEASE-RUNBOOK.md` section 1.2).

## What Is Serving And What Each Release Holds

| Release        | Served                                 | Holds                                                                        |
| -------------- | -------------------------------------- | ---------------------------------------------------------------------------- |
| `2216a34965b8` | December 30 until 22:00                | None of the fixes. This is the engine the Nightly 35K froze on.              |
| `5c6dd7145dce` | December 30 22:00 to December 31 01:00 | None of the fixes. It differs from `2216a34965b8` only by unrelated changes. |
| `8e283ab2228a` | December 31 from 01:00                 | #15296, #15302, #15313, #15303.                                              |
| Next seal      | Expected December 31 04:00             | Adds #15351, #15356, #15358, #15353.                                         |
| Not merged     | Held for review                        | #15349 (a resumed tournament reopens its tables in batches), #15388.         |

Check what is serving before you decide anything:

```sh
curl -fsS https://engine.smarter.poker/health | jq '{releaseSha, engineStartedAt, liveness, stalledTableCount, settlementStatus}'
```

The cutover log is issue #11599. Its entry for the December 30 22:00 cycle says REFUSED because a canary step failed after the seal; the seal file on the engine host and the audit that followed both show `5c6dd7145dce` serving, and the 01:00 entry names `2216a34965b8` as the previous seal for the same reason. Treat `5c6dd7145dce` as the release before the fixes.

Neither earlier release is a place to go back to. Both freeze the same way the Nightly 35K did: time in the engine's own queue read as a slow database, and a stall watchdog with no budget. A full rollback trades the new risk for the old incident. Prefer reverting the one change that is misbehaving.

## What Each Change Does In One Line

| PR     | Change                                                                                                                                                                                     |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| #15296 | Queue time is not database time. A stalled bust watchdog hands an event on once per ten minutes while its calls are parked.                                                                |
| #15302 | A request that never left the engine has no database time, in the metrics and in the lane.                                                                                                 |
| #15313 | One restart budget (three hand-offs per event per hour) and one clock for every watchdog. A due blind level is saved and retried. No call of an event waits for ever behind its own hands. |
| #15303 | Metrics and alerts: `TournamentRestartLoop`, `TournamentDatabaseLaneStarved`, `TournamentBustsNotRecorded`.                                                                                |
| #15351 | A throttled lane gives itself its full bound back when the database is answering fast. A large event's floor is its size (10 for 83 tables, never above 12).                               |
| #15356 | Time the engine's own event loop was stalled is not database time.                                                                                                                         |
| #15358 | A table parked for shutdown stays parked until the stop.                                                                                                                                   |
| #15353 | A seat roster read that timed out is not answered with two more reads. An event that has dealt is not counted again.                                                                       |
| #15349 | A resumed event reopens its tables in batches, with a floor pace so no table waits more than two minutes.                                                                                  |

None of these has a runtime switch. The only way to turn one off is a revert.

## How To Recognise Each Failure

Read `/health` and `/metrics` on the engine host (read only) and the engine log. `docs/runbooks/event-db-bulkhead.md`, `docs/runbooks/tournament-frozen.md` and `docs/runbooks/database-replies-lost.md` explain the series named below.

### Hands Wait For A Database Slot (#15313 Fairness Hold, #15351 Floor)

The new rule holds an event's hand calls after four of them have passed a parked sweep or bust call, until that call gets a slot. If it misbehaves, hands stall while the lane is not full.

- `/metrics`: `poker_event_db_bulkhead_parked_by_priority{priority="high"}` stays above zero and `poker_event_db_bulkhead_oldest_parked_ms{priority="high"}` climbs past 2000 while `poker_event_db_bulkhead_in_flight` is well under 24.
- `/metrics`: `poker_event_db_bulkhead_queue_wait_ms_bucket{priority="high",le="1000"}` falls behind `poker_event_db_bulkhead_queue_wait_ms_count{priority="high"}`. Healthy on December 31: 164 of 164 high waits under one second.
- Log: `[TournamentNextHandStart.breach]` lines with `"counted":true` for one tournament, many per minute. Lines with `"counted":false` and `"excluded":"tournament_break"` or `"balance_park"` are normal.
- `/health`: `stalledTableCount` above zero, `eventDbBulkhead.events` showing the event with `parked` high and `inFlight` low.

Revert: #15313 (see the order below). If only the floor is suspect (pool pressure, next section), revert #15351.

### The Engine Does Not See A Database That Really Is Slow (#15296, #15302, #15351, #15356)

These four all make the engine slower to believe the database is slow. If they go too far, a slow database is hit at full rate.

- `/health`: `cashAndServiceDb.poolHeldEstimate` at or near 40 and staying there, `eventDbBulkhead.totalInFlight` at or above 24 for minutes, while `eventDbBulkhead.events[].limit` stays 16.
- `/metrics`: `poker_event_db_bulkhead_throttled_events` is 0 while `poker_event_db_bulkhead_park_timeouts_total` and `poker_event_db_bulkhead_refused_full_total` climb. Healthy on December 31: both 0 after an hour.
- `/metrics` (after the 04:00 release): `poker_event_db_bulkhead_self_heals_total` climbing by more than a few per minute, with `[EventDbBulkhead] tournament <id> healed itself` and `is congested (slow); bound lowered` lines alternating for the same tournament. That is a lane flapping: the heal and the throttle disagree.
- `/metrics` (after the 04:00 release): `poker_event_db_bulkhead_disbelieved_slow_labels_total` climbing while the Supabase gateway really is slow (check the database's own latency before blaming the engine).
- Log: `supabase_timeout` lines rising across every tournament at once, and the `DatabaseRepliesLost` alert.

Revert: #15351 first if the heal is flapping, #15356 if the event loop measure is wrong (`poker_event_loop_delay_recent_max_ms` is small while the engine discounts seconds). Reverting #15296 or #15302 brings back the cause of the December 30 freeze; do that only as part of a full rollback.

### An Event Is Stuck And The Engine Has Stopped Trying (#15313 Budget)

After three hand-offs in an hour the watchdogs leave an event as it is.

- Log: `GameServer.stalled_elimination_handoff_budget_exhausted` or `GameServer.stuck_tournament_handoff_budget_exhausted`, once per event. On the serving release this is a log line only (#15388 makes it a critical alert).
- `/metrics`: `poker_tournament_unrecorded_bust_seconds{tournament_id=...}` climbing past 240, `poker_tournament_watchdog_handoffs_total` no longer moving.
- `/health`: `stalledTableCount` above zero for the same tables for more than ten minutes.

This is the budget working, not failing: another restart would not cure it. Do not revert for this. Find why the event cannot record busts or start a dealer (the log lines around the hand-offs name the step), and page the owner with the tournament name. The budget lets one more hand-off through when the oldest is an hour old.

### An Event Is Restarted Again And Again (#15313 Not Holding)

- `/metrics`: `poker_tournament_watchdog_handoffs_10m{tournament_id=...}` at 2 or more, `poker_tournament_restart_loop_tournaments` above 0, alert `TournamentRestartLoop`.
- Log: more than three of `GameServer.stalled_elimination_successor_drain_requested`, `GameServer.stuck_tournament_successor_drain_requested` or `GameServer.successor_drain_held_at_a_park_rebuilt` for one tournament in an hour.

That is the December 30 incident itself. A revert makes it worse. Go to "If It Cannot Wait".

### A Blind Level Does Not Move Or Its Clock Is Wrong (#15313 Level Clock)

- Log: `level_started_at persist failed ... trying again in 15s` repeating for one tournament for minutes, or `Level N is due - publishing` with no `Level N:` line after it.
- Players report the level clock at 0:00.

Revert: #15313.

### Tables Stay Dark After A Cutover Or A Hand-Off (#15349, If Merged)

- Log: `[EventTableOpenBatches] event <id> reopens in batches` with no `reopened N table(s)` line within two and a half minutes.
- `/health`: `dealableTableCount` far below the number of running tournament tables five minutes after `engineStartedAt`.

Revert: #15349. It is independent of everything else.

### Tables Stop Dealing On Roster Reads (#15353)

- Log: `loadSeatedPlayers failed for <table>` many times a minute for tables that then deal nothing.
- A running event that never dealt a hand is not picked up by the never-dealt recovery.

Revert: #15353. It is independent of everything else.

### A Cutover Stop Takes Too Long Or Cuts Hands (#15358)

Seen only at a cutover: the release log shows the shutdown running past 40 seconds, or hands allocated after `Drain window elapsed`. Revert: #15358, independent of everything else. It cannot hurt play between cutovers.

### False Pages (#15303)

The three alerts page for a healthy event. The engine side is metrics only and harms nothing. Fix or silence the rule in `infra/monitoring/tournament-rules.yml`; do not revert engine code for it.

## What To Do, In Order

1. Write down what you see before anything else: the `/health` body with its time, the `/metrics` lines named above, and the log lines for the tournament. A log you did not read is unknown, not healthy.
2. Decide which one change is misbehaving from the section above. If you cannot tell, do not guess a revert; go to step 6.
3. Open a revert pull request for that change from your own worktree (`scripts/agent-workspace.sh`, then `git revert <merge commit>`, then `scripts/agent-push.sh`). Use the table below for the order. The pull request states what was seen, with the numbers from step 1. It merges like any engine change: required checks green, no hand merge.
4. Post the decision on issue #11599 in Chicago time: what is being reverted, why, and which cycle it should ride.
5. Check that it will ride: about ninety minutes before the cycle run `python3 -B scripts/release/three-hourly-readiness.py`. `READY` means a certified build exists that matches main. After the cycle, confirm `releaseSha` on `/health` and the SEALED line on #11599, then read the same metrics again.
6. If you cannot name the change, or the harm is happening now, tell the owner at once with the tournament's name, what players see and what you have ruled out. Then follow "If It Cannot Wait".

## How Long It Takes

Cutovers are at 01:00, 04:00, 07:00, 10:00, 13:00, 16:00, 19:00 and 22:00 (`docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md`). A change rides a cycle when it is merged with green checks before that cycle's preparation opens (thirty minutes before) and the Backup host has certified the resulting commit, which takes about forty-five minutes on the one Backup host. In practice:

- Merged ninety minutes or more before a cycle: it rides that cycle.
- Merged later: it rides the next one, three hours on.
- Writing the revert and getting checks green: twenty to forty minutes.

So a problem seen at 19:30 is reverted on the 22:00 cycle at the earliest, and one seen at 21:00 on the 01:00 cycle. Prime time has two cycles, 19:00 and 22:00. Each cutover is a five minute break for every table.

A merged migration that the applier refused blocks every cycle until it is fixed or reverted. Check #11599 for a refusal before you count on a cycle.

## If It Cannot Wait

There is no sanctioned way for an agent to move the engine sooner.

- An owner window (`scripts/release/book-owner-engine-window.py`, recorded in `server/release/owner-maintenance-windows.json`) exists only when the owner orders it in his own words. It still needs a certified build and still cannot serve an earlier release, only a revert that has merged.
- On December 30 the owner ordered a hard restart of the same sealed release, by hand. It cured that freeze because the freeze lived in the engine's memory (a throttled lane, a restart loop). The same is true of most failures above: a spent budget, a held lane and a flapping heal are all in memory and a restart clears them, for a while. It is recorded in `docs/ENGINE-RELEASE-RUNBOOK.md` as not a precedent, and a hand restart stays forbidden to agents. If you believe it is the only thing that will help players now, say exactly that to the owner and let him order it. If he does, the stop must be given 45 seconds, not 30.
- Do not edit the container, its image tag or its environment, and do not signal the process.

## Which Changes Can Be Reverted Alone

Checked mechanically on main at `7d59091fa71` (December 31): `git revert` of each merge commit alone, and the server typecheck after it.

| PR     | Merge commit   | Alone                                                           | Must be reverted first                 |
| ------ | -------------- | --------------------------------------------------------------- | -------------------------------------- |
| #15353 | `f09a79273db7` | Clean, typecheck passes                                         | Nothing                                |
| #15358 | `770bf8a73880` | Clean                                                           | Nothing                                |
| #15356 | `1a4bc460ae53` | Clean, typecheck passes                                         | Nothing                                |
| #15351 | `694ac26a570a` | Clean, typecheck passes                                         | Nothing                                |
| #15313 | `f670ed737950` | Clean, typecheck passes                                         | #15388, if it has merged               |
| #15303 | `3bcd3d7f512d` | Conflicts (the lane file and the frozen tournament runbook)     | #15351                                 |
| #15302 | `9cfb8363614a` | Conflicts (`client.ts` and its law test)                        | #15351 and #15356                      |
| #15296 | `7b59898e2b79` | Conflicts (`GameServer.ts`, the lane file, the late reply file) | #15302, #15313, #15303, #15351, #15356 |
| #15349 | Not merged     | Independent: one new file and one call site                     | Nothing                                |

The whole set reverts cleanly newest first: #15353, #15351, #15356, #15358, #15303, #15313, #15302, #15296. That is the full rollback, and it returns the engine to the behaviour of `5c6dd7145dce` for these files. Each revert also removes that change's law tests, so say in the pull request which law is being lifted and why.

A clean `git revert` is not proof the engine is right afterwards. Run the server typecheck and the lane and watchdog tests in the revert pull request, the same as for any engine change.

## What Was Healthy On December 31

For comparison, the serving release `8e283ab2228a` one hour after its 01:00 boot, 36 tables dealing:

- Watchdog hand-offs: 0 of every kind. Restart loop tournaments: 0. Oldest unrecorded bust: 5 seconds.
- Lane: 631 calls parked in total, 0 park timeouts, 0 refused, 0 throttled events, 0 starved lanes. Every one of 164 high and 466 normal waits was under one second. Peak in flight 39, transit floor 92 ms.
- One lane was lowered once (01:32:06, bound 16 to 8, nothing parked) and recovered its full bound eight seconds later.
- Four `supabase_timeout` lines, all from the weekly rakeback recompute, none from a table.

Numbers far from these on the same release are your evidence.
