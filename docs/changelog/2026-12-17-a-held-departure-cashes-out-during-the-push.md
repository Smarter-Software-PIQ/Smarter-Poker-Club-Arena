# The First Hands After A Restart Are Not Slow

## What Was Reported

The hand gap watch (ca_hand_gap_watch_history) showed over-budget cash hands bunched right after the 06:00 reopening and the three-hourly cutovers on December 17, 2026 (06:20 cash all_in_showdown p95 +8,402 ms, 07:00 cash fold +2,347 ms, 07:10 cash_bust +2,860 ms). The suspicion was a cold engine after each restart.

## What Was Measured

Seven days of graded cash windows: the first ten minutes of a cutover hour ran 4.34 percent of hands over budget against 1.74 percent for the rest of those hours. The excess sits in the windows that open when the five minute maintenance break ends (6.6 to 6.8 percent at minutes 5 to 15, then back to about 1.5 percent).

It is not the restart. The engine restarts only when a release is staged, so 31 cutover hours had a restart and 31 did not. Per hour, minutes 5 to 10 carried 1.23 breaches with a restart and 1.19 without one. Prometheus phase means agree: after the break the extra time is in load_next_hand_inputs (342 ms against 238 ms), while the database round trip times per group did not move. Nothing cold (keep-alive pool, bulkhead estimator, caches, equity workers, JIT) showed up as a cost, so no warm-up was added.

The breach lines name the stage. 311 cash breaches in seven days had a leave_pending sweep over 1.5 s, and 305 of them followed a "leaving while the hand they played is still being presented" departure on that table. seat_cashout_receipts shows why they bunch: horse cash-outs run about 0.5 a minute through an hour, but 265 left in minutes 5 to 7 after the 56 breaks (the horses' hourly shift change, held through the break), and in other hours the same wave lands in minutes 0 to 4.

## Why It Broke

A departure that arrives while the hand is being presented is held so the chair stays until the pot has been pushed (the 2026-11-15 rule). The hold also held the money: the cash-out started only when the hold ended, inside the two second next-hand budget, and fn_cashout_seat_occupancy averages 1.7 s (pg_stat_statements, max 29.8 s). Every held departure therefore cost its table a slow next hand, and the shift change put dozens of them on the first hands after every break and cutover.

## The Fix

ServerTableEngineSeating.startHeldDepartureCashout starts the cash-out as soon as the departure is durable and the hand's settlement has landed (the same postHandTasksPromise barrier the between-hands leave already waits on), while the pot is still being pushed. Both doors that hold a departure call it: the presentation branch of leaveTable and settlement's holdSeat callback. Only the money moves early. The chair, seat_left and the teardown still wait for the hold; when it ends, confirmedKnownLeavingSeats hands the sweep the early result and processLeavePending reports a committed cash-out with no second round trip. A stay-clock refusal, a failure, a Lightning deferral or a thrown error resolves to "not settled", and the sweep takes the seat through its ordinary door, so an early attempt can never hold a deal back. Tournament tables and Lightning cluster tables keep their own doors.

## Hardening

AHeldDepartureCashesOutDuringThePush.law.test.ts pins the barrier, the single round trip, the fallback for every failure shape, the refusal for seats no longer held, the tournament and Lightning exclusions, both call sites, and that the early door never touches the chair. The law is registered in docs/laws.d/a-held-departure-cashes-out-during-the-push.md.
