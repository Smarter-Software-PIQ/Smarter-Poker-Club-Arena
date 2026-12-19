# The Accepted F06 Finish Rides The Envelope

Date: 2026-12-17 (Chicago). Lane: table-engine, fewer database round trips at the hand boundary.

## What Players Saw

Tournament tables waited longer between hands than the 1.5 second rest Dan set. Live `/health` on 2026-12-17 (release a8fc6e79): tournament `poker_next_hand_gap_ms` p50 1,500 ms but 1,156 of 3,176 gaps (36 percent) landed between 1.5 and 2 seconds, and `await_post_hand_tasks` (the settlement barrier) had a p50 of 983 ms inside the gap.

## What Was Measured

Per-hand stage timings from `/health?liveness_table_ids=...` on four live MTT tables show the barrier as round trips in series: `hand_history` (retain, then commit) 444 to 794 ms, then `post_commit_obligations` 241 to 298 ms. Edge logs from the engine (5.161.252.33, 15:13 to 15:23 UTC) put each of those calls at 105 to 145 ms at the edge for 4 to 19 ms in the database: the cost is transit, not work. `post_commit_obligations` was two calls: `fn_ca_process_hand_post_commit_obligations` (123 ms) and then `fn_f06_finish_hand` (116 ms).

## Why It Broke

`fn_f06_finish_hand(..., 'accepted', hand_id)` was written as the authoritative step that moves a tournament hand's F06 permit to `accepted`. Later the trigger `zzzz_f06_accepted_hand` on `hand_atomic_commits.post_commit_completed_at` began doing that move inside the envelope's own transaction, so by the time the engine sent the finish the permit was already accepted and the call only read it back and re-proved the lease. Nobody counted the barrier's serial round trips, so a call that had become a pure confirmation stayed in series on every tournament hand.

## What Changed

1. New function `fn_ca_process_hand_post_commit_obligations_with_f06_receipt` (migration 20261217154821): calls the envelope unchanged and returns its answer unchanged; only when that answer is ok it reads (no lock, no write) the hand's permit and, when it is `accepted` with this hand as evidence, returns it in exactly the shape `fn_f06_finish_hand` answers, plus whether the writer generation's protocol-2 lease is current (the `f06_authority` test, read without its lock).
2. The settlement barrier asks that door when it holds an attempted permit for the hand. `F06HandPermit.acceptFinishReceipt` checks every field `finish('accepted')` checks, plus the lease; when the receipt proves all of it the permit is released locally with no further call. Anything less sends `fn_f06_finish_hand` exactly as before.
3. An engine running before the migration installs asks the plain envelope (only on PGRST202, where no transaction ran) and remembers it for the process.

Every existing guard stays: the envelope's locks, retries, refusals, receipts and its lock order are untouched (the read takes no lock), the predecessor walk still uses the plain envelope, `fn_f06_finish_hand` remains the door for every outcome other than a fully proved accepted receipt, and `never_started` is unchanged.

## How It Is Held

`server/src/engine/theHandBoundaryCountsItsRoundTrips.law.test.ts` drives the real `postHandTasks` with every database call costing one tick of fake time and pins the barrier's depth: 3 round trips for a tournament hand under F06 custody (was 4), 3 for cash, and 4 when the receipt proves less. A change that adds a serial call to the barrier fails it.

## Not Merged Into One Call, And Why

`fn_ca_retain_hand_submission` then `fn_ca_commit_hand_submission` is also two trips in series, but retention must survive a commit that fails at COMMIT: the ledger invariant (`fn_ca_balance_has_its_ledger_row`) is a deferred constraint trigger, so a single transaction would lose the retained request exactly when the refusal needs it, and forcing the constraints immediate would refuse correct hands mid-statement. Those two stay separate. `fn_f06_begin_hand` and the seq-0 save already ride under the rest (`noUnintendedDelayBetweenHands`), and the tournament `table_unlock` recount already runs after the deal barrier.
