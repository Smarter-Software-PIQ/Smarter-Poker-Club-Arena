# The Limiter Is Proven On A Real Evening And Pages Early (2026-12-17)

Follow-up to incident "Unintended Delay Between Hands" (`7c5dcaa6-3552-4b46-beec-950db7756e68`) and to #13500 and #13508.

## What Production Showed After The Fix

On build `a8fc6e79` (07:00 Chicago cutover, December 17), the three hours to 09:15 had 18 hands over the delay budget out of 3,140, against 77 of 3,352 in the same hours the day before. Tournament fold and all-in delay p95 was 5 to 11 ms. The event limiter still made 1,189 between-hands calls wait, 186 of them over 250 ms.

## What The Remaining Waits Were

The engine log lines for those waits were read one by one. About five in six were calls really held at the database at the 5-minute blind-level changes (`inFlight` 13 to 23 with `inTransit` 0 to 6, at 14:30, 14:35, 14:40, 14:45, 14:50 UTC and so on): the per-tournament bound of 16 doing its job. The rest were bursts of 30 calls on the wire hitting the per-tournament on-the-wire ceiling that #13508 added so a stuck tournament always leaves another its floor and the calls held stay inside the pool. Both limits protect the pool and cash tables when the database stalls. Neither is a defect, so neither is loosened. The earlier note that the 30-call ceiling caused most of the waits was wrong; the log shows the per-tournament bound at blind changes caused most.

## Background Limiter Time-Outs

Four background calls ran out their deadline while waiting between 07:05 and 07:16 Chicago, right after the 07:00 cutover started every sweep together and while the rakeback recompute held a call for 169 seconds. The background queue was a single FIFO, so one source sending several long calls could hold all four slots, and nothing recorded which source held them.

Fix: while another source is waiting, a source already holding half the slots (2 of 4) is passed over and the other source's oldest waiter goes first. When every waiting source is over its share, the queue is plain FIFO, so nothing starves. A call that runs out its deadline while parked is logged with the sources holding the slots. Law: `server/src/services/supabase/aSlowBackgroundSourceDoesNotTakeEverySlot.law.test.ts`.

## An Alert That Names The Cause

The hand-gap alert grades hands after 15 minutes and names the hands, not the cause. New Prometheus rule `EventDbBetweenHandsCallsWaiting` (warning, `table_liveness`): more than 50 between-hands calls in 5 minutes waited over 250 ms in the limiter, for 5 minutes. On December 16 the limiter parked about 18 such calls a minute; after the fix about 0.4 a minute. It reads `poker_event_db_bulkhead_queue_wait_ms`, which the running engine already produces. The runbook says how to tell a limiter cause from a database cause from `/health`. Proven with promtool (`tests/monitoring/event-db-bulkhead.test.yml`), classified by migration `20261217153140`, routed like the other limiter alerts.

## A Real Evening Replayed Before Every Merge

The earlier law replays a model of traffic. `aRealEveningReplaysThroughTheBulkhead.law.test.ts` replays the engine's real requests from the edge logs of December 16 at 20:44, 20:46 and 20:50 Chicago in 10 ms buckets with their real service times. It holds that no between-hands call waits past the 250 ms budget, and its control shows the old counting parks over a hundred on the same traffic. A limiter change that would have delayed last night's hands now fails before it merges.
