# The All-Events Wire Ceiling Is The Measured Peak, Not The Pool (2026-12-17)

## What Was Left Open

#13500 stopped counting a database call that is still in transit against a pool fraction, and put a hard
ceiling of three times each bound behind that rule. #13508 then capped one event's ceiling on the wire at 30.
The ceiling for every event together stayed at 72 against a PostgREST pool of 40. So if the whole database
stalls at once, more tournament calls can be on their way to it than it has connections, and cash calls queue
behind them. Nobody had measured whether that ceiling could come down to the pool.

## What Was Measured

Supabase edge logs for the engine's address, 02:24 to 02:52 UTC on 2026-12-17 (20:24 to 20:52 Chicago on
December 16, the busy night #13500 was written from), about 139 requests a second, database healthy. Each range is across the four-minute (wire) or eight-minute (held) windows of that half hour:

| What                                      | Median   | 99th percentile | 99.9th   | Peak     |
| ----------------------------------------- | -------- | --------------- | -------- | -------- |
| Engine requests on the wire               | 23 to 28 | 38 to 42        | 42 to 48 | 47 to 54 |
| PostgREST connections those requests held | 4 to 6   | 16 to 22        | 26 to 29 | 37 to 44 |

The wire figure is each request's origin time at the edge plus 25 ms for the leg between the engine and the
edge, so it is an estimate, and a low one. It counts every engine request, not only tournament calls. Nearly
all of them are tournament calls: at 06:05 UTC the same count read a mean of 5.3 while the bulkhead's own
`poker_event_db_bulkhead_in_flight` read about 6 across 40 samples.

The serving engine at 06:05 UTC measured its own transit floor at 95 to 103 ms (`poker_event_db_bulkhead_transit_floor_ms`).

## The Decision

The ceiling stays at 72. It cannot be the pool, for two reasons that are both in the table.

1. A ceiling of 40 is passed by about one request in a hundred on a healthy night. Each of those would be
   parked in front of a pool that is four fifths idle, which is the incident #13500 fixed ("Unintended Delay
   Between Hands", 81,456 between-hands calls parked in four hours).
2. A call that has been sent cannot be called back. Whatever was sent inside one transit time lands on a
   stalled database before the engine can know it stalled: 13 calls on average at 140 requests a second and
   95 ms, and the whole peak when hands end together. Keeping the calls a stall can hold under the pool means
   keeping the wire under the pool, and the healthy wire is over it every busy minute. No admission rule in
   the engine gets both.

What the stall costs at 72 is small and bounded. When the whole database stalls the pool is full at any
ceiling, cash calls included. The calls past the pool, 32 at most, wait in PostgREST's queue and are served in
the first service time after the database recovers. The pool-fraction bounds still close on the calls held (24,
then 36 for an event that is not being held) within one transit time, so nothing is added once the stall is
seen. 72 is four thirds of the measured peak of 54, and with the background sweep ceiling of 12 it leaves the
engine's HTTP pool (128) 44 connections for cash and service work.

What would actually bring a stall under the pool is outside the bulkhead: a shorter round trip (the engine and
its database in one region) or a larger pool. Neither is changed here.

## What Changed

- `server/src/services/supabase/eventDatabaseBulkhead.ts`: the ceiling has a name,
  `ALL_EVENTS_DB_MAX_ON_THE_WIRE`, and the reasoning above in the file header. No admission rule changed.
- `/metrics` now carries `poker_event_db_bulkhead_in_flight_peak` (the most event calls on the wire at one
  moment since the process started) and `poker_event_db_bulkhead_on_the_wire_ceiling`. The decision above had to
  be read from edge logs with an assumed 25 ms leg and an inferred tournament share. The next reading comes
  from the engine itself.
- The background sweep bulkhead has the same shape (4 slots, 12 on the wire). It is left as it is and held in
  the new law's connection arithmetic.

## Why It Was Left Open, And How It Is Pinned

#13500 chose three as "the measured ratio with margin" from mean figures (14.5 to 22.4 requests at the edge
for 3.1 to 8.5 connections held) and never compared the result with the pool. #13508 found the gap for one
event, fixed that, and named the all-events ceiling as the part it had not measured.

`server/src/services/supabase/theAllEventsWireCeilingIsTheMeasuredPeakNotThePool.law.test.ts` now holds:

- the ceiling is 72, above the pool on purpose, and four thirds of the measured peak;
- 54 calls sent in one instant across six events are admitted whole, the 73rd call is refused the wire;
- the same 54 calls under a ceiling of 40 park 14 (the control);
- when nothing answers, one transit floor later every event is refused, including one that holds nothing;
- 128 HTTP connections minus both ceilings leave at least a database pool's worth;
- both new gauges are on `/metrics`, and the two admission paths still stop at the one ceiling.

`aCallInTransitHoldsNoPoolConnection.law.test.ts` is unchanged and still passes: the busy night parks nothing
and twice that night parks no between-hands call.

## Not Verified Yet

The two gauges reach production with the next certified cutover. Until then the peak is the edge estimate
above. After a busy evening on the new build, `poker_event_db_bulkhead_in_flight_peak` should read between 45
and 65; a reading near 72 means the ceiling is binding on healthy traffic and must be re-measured upward, and
a reading under 36 would mean the tournament share was overestimated and the ceiling can come down.
