# A Call In Transit Holds No Pool Connection (2026-12-16)

Incident: "Unintended Delay Between Hands", tournament `all_in_showdown`, reliability incident `7c5dcaa6-3552-4b46-beec-950db7756e68` (33 occurrences, 10 recurrences by 20:56 Chicago on December 16).

## What Players Saw

Tournament hands after an all-in started late. 13:20 to 13:35 Chicago: p95 +966 to +5,409 ms over the 250 ms budget, 97 hands over budget. 20:40 to 20:55 Chicago: p95 +493 to +932 ms, 102 hands over budget, about 70% of them on the hand after a bust. Hands after a tournament seat move ran p95 +1,000 to +2,500 ms in almost every busy five-minute window of the day.

## Two Causes, Not One

**13:20 Chicago: a real database slowdown.** `20261216163000` (Wave 7C) built two indexes `CONCURRENTLY` in the middle of the day: `idx_hand_history_horse_only_created_id` (347 s) and then `idx_cash_cluster_events_feeder_abandoned` on the 42 GB `cash_cluster_events`, which ran the full 600 s statement budget and failed. 52 database jobs timed out in that ten minutes and every engine call slowed. That migration was corrected in place by #13485, the pre-merge table-size guard of #13490 refuses the same statement, and the invalid index it left is removed by `20261216194158` in the 04:00 window.

**20:40 Chicago: no database trouble at all.** No cron job timed out, the edge returned 0 to 11 errors per two minutes, and PostgREST answered the engine in a median of 8 to 17 ms. The delay was made inside the engine, by the event database bulkhead.

## Why It Broke

`eventDatabaseBulkhead.ts` bounds how many requests tournaments may have open: 16 for one event and 24 for all events, written as 40% and 60% of the PostgREST pool (`db_pool = 40`). Those fractions are about pool connections. The code compared them with the engine's own in-flight count, and a request is in flight from the engine for its whole round trip from Ashburn to the database's region.

Measured on serving `d2f09a6f` between 20:20 and 20:56 Chicago:

| What                                              | Value                |
| ------------------------------------------------- | -------------------- |
| Engine attempts answered in under 50 ms           | 0% of 1,036,000      |
| Engine attempts answered in under 100 ms          | about 6%             |
| Mean engine-side attempt                          | 150 to 210 ms        |
| PostgREST service time for the same requests, p50 | 8 to 17 ms           |
| Engine requests a second                          | about 140 (peak 193) |
| Engine requests open at the edge                  | 14.5 to 22.4         |
| Pool connections those requests held              | 3.1 to 8.5 of 40     |

140 requests a second at 150 ms each is 21 requests in flight by arithmetic alone, against a bound of 24. So on any busy evening the bulkhead read a pool that was 80% idle as full and parked calls behind it. In the four hours after the 19:00 cutover it parked 146,841 calls. 81,456 of them were `high` between-hands calls (begin hand, load seats, hand commit, seat move): 4,451 waited over 250 ms, 2,585 over 500 ms, 1,373 over a second and 129 over five seconds. Every one of those waits is a late hand.

## How It Got Here

- 2026-11-18: the bulkhead was introduced with absolute numbers (24 per event, 60 for all events) against `db_pool = 100`. The miscount existed from that day, but 60 engine-side slots were more than the traffic ever needed, so it never bound.
- 2026-12-13: the database moved from 4XL to 2XL and the pool went back to 40. That evening one event filled the pool; #13378 rightly re-derived every limit as a fraction of the pool (16 and 24). The fractions were correct. What they were compared with was not, and 24 engine-side slots is less than a busy night needs.
- 2026-12-14 to 2026-12-16: #13406, #13409, #13417, #13445, #13455 and #13466 each reordered who waits (priority tiers, reserved `high` slots, a rebuy sub-lane). They moved the wait between callers. None removed it, because the total was still measured against the wrong quantity.

## The Fix

A call still inside the transit floor is not counted against any pool fraction, because it cannot be holding a connection yet. The transit floor is the round trip when the database does no work, measured by the bulkhead from its own answered calls: the fastest decile of the last 256 answers, never more than 1.5 times the fastest answer of the last five to ten minutes, less 10%, and never above 250 ms. Once a call has been out longer than the floor it counts exactly as before. The number of calls past the floor has the same expectation as the connections actually held, so the 40% and 60% now bound what they were written to bound.

It fails toward the old numbers:

- No fresh measurement (boot, a quiet engine, fewer than 50 answers): every call counts from admission, exactly the old behaviour.
- A database that slows: every call passes the floor and is counted, so the bound closes within one transit time of the first stalled answer. Per-event halving on slow answers is unchanged.
- A hard ceiling stands behind each bound whatever was measured: three times the bound on the wire (48 for one event, 72 for all events), which also fits the engine's 128-connection keep-alive pool.
- An engine moved next to its database measures a floor of a few milliseconds and gets the plain in-flight bounds back. No constant has to be remembered and changed, which is how December 13 happened.

The rebuy sub-lane (3 per event, 9 for all events) is unchanged: those calls serialize inside Postgres and their time is database time.

`/health.eventDbBulkhead` now reports `transitFloorMs`, `inTransit` and `maxAllEventsOnTheWire`; `/metrics` adds `poker_event_db_bulkhead_transit_floor_ms` and `poker_event_db_bulkhead_in_transit`.

## The Same Miscount In The Background Sweep Bulkhead

`backgroundDatabaseBulkhead.ts` (Wave 5B, live since the 19:00 cutover on December 16) bounds non-tournament background sweeps to four requests, described as four of the sixteen pool connections outside tournament reach, and compared that with the in-flight count too. Four requests on the wire hold well under one connection. In its first four hours it parked 13,065 of 82,413 sweep calls, and 88 ran out their deadline while parked: cluster controller passes failed, horse table buy-ins were refused and the tournament brain context could not refresh, all with the pool nearly idle. It now follows the same rule, fed by its own answered calls: a call inside the transit floor is not counted against the four, no measurement means every call counts, and the wire never carries more than twelve. `/health.backgroundDbBulkhead` adds `transitFloorMs`, `inTransit` and `maxOnTheWire`.

## A Third, Smaller Cause: The Mystery Bounty Hold Was Graded As A Delay

At 22:10 Chicago tournament `9a651506` (a mystery bounty) burst its money bubble. A mystery bounty parks every table before its next deal until the chest inventory is sealed, and that hold needs every table between hands. One table was in a 61 second hand, so seven tables waited 11 to 45 seconds until MYSTERY BOUNTY OPEN. That wait is a rule of the format, like hand-for-hand, but the engine closed its recorded owed interval at the bubble burst (22:10:02), so the watch graded the seven hands as unintended delay (after a seat move, p95 +35,983 ms in the 22:15 window).

The recorded interval (`ca_tournament_hand_for_hand`, which the grader already leaves out) is now every tournament-wide owed hold: it stays open while the bubble barrier or the mystery activation hold owns the tables and closes when neither does. The start and end writes now leave one after another, so an end can never land before its start, and a stopped manager always closes its interval. No database change.

## The Engine Image Compile Had No Room Left

This fix could not merge at first: the engine image compile check failed. The compile is held to a fixed heap ceiling (924 MiB, 100 MiB under the 1024 MiB heap the image build grants). Measured on main `33e864526fe`, the compile finishes at 924 MiB and aborts at 922, so every engine pull request of the day had passed with under 2 MiB to spare and the next one of any size would fail. Nothing was left to cut: of the program's 1,336 files only 57 (1.2% of the source) are not reachable from the engine's entry point, and most of those are review tools that operations run from the image. The image build heap is now 1152 MiB and the ceiling 1024 MiB, inside the 2048 MiB bounded builder, with the measurement recorded in `server/Dockerfile` and `scripts/ci/engine-emit-heap-headroom.mjs`. This branch compiles at a peak of about 950 MiB.

## Hardening

`server/src/services/supabase/aCallInTransitHoldsNoPoolConnection.law.test.ts` replays the measured night millisecond by millisecond against the real bulkhead and holds:

1. Six events at 140 requests a second in bursts with a 130 ms round trip park nothing, and the connections truly held stay inside 60% of the pool.
2. Twice that load still parks no between-hands call and the wire stays under the hard ceiling.
3. The control: the same night under the plain in-flight count parks thousands. If that ever stops being true the replay is no longer the incident.
4. A database that stops answering closes the bounds, and the wire never passes the hard ceiling.
5. No measurement means the plain numbers (the 17th call of one event and the 25th of all events park).
6. An engine next to its database gets the plain numbers back by measurement alone.
7. Slow answers cannot raise the floor past 1.5 times the fastest recent answer.
8. No admission in the source compares a raw in-flight count with a pool fraction.
9. The background sweep bulkhead holds the same four things: overlapping sweeps are not parked and never hold more than four connections, the plain count parks them (the control), a stalled database closes the four with at most twelve on the wire, and with no measurement the fifth call parks.

`server/src/tournament/aMysteryPhaseOpensAtAHeldBoundary.test.ts` runs the production recorder: the interval the bubble opened stays open through the mystery hold and closes at its release, a mystery hold alone opens and closes its own, an end is never sent while its start is on the wire, a stopped manager closes, and a failed write never reaches the hold.

## Live Verification

After the engine release that carries this is serving:

- `/health.eventDbBulkhead.transitFloorMs` is a number near the round trip (not `null`) while tournaments run.
- `poker_event_db_bulkhead_queue_wait_ms_count{priority="high"}` stops climbing during busy tournament hours while `park_timeouts_total` and `refused_full_total` stay 0.
- `/health.backgroundDbBulkhead.parkTimeoutsTotal` stays 0.
- `ca_hand_gap_watch_history` for `tournament` / `all_in_showdown` shows `unintended_p95_ms` under 250 through the 19:00 to 22:00 Chicago tournament hours.
