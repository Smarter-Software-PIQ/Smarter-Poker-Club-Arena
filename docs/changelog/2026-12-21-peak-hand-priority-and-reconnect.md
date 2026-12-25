# Peak hand admission and reconnect evidence

## Two ways a hand lost priority

The event queue applied its priority override while constructing a query. A lazy PostgREST builder starts fetching when consumed. Time bank preferences, hand recovery, committed seat reads and treasury reads could therefore inherit the surrounding sweep priority. The shared helper now consumes the query inside its scope and returns one promise. The real client test fills all normal slots, observes admission and checks both a repeated await and restoration of the parent scope.

Seat moves and eliminations share a serialized queue with purchases. The fleet scheduler ranked that queue as background work even when its next eligible request was high priority. In a saturated two-event reproduction a move was still waiting after 60 releases in three seconds. It now wins the first release at 50 ms. Ranking reads the same queue head the scheduler will take. Earlier normal reads and purchases cannot borrow the priority. Capacity, purchase serialization and per-event burst limits stay in force.

## Timing evidence

A 272 ms excess after a normal fold can cross the 250 ms budget while the wait after completion is below two seconds. The old log had no stages for this case. Eligible deals now carry the original rest and display overshoot into the monotonic span. A separate bounded cadence record covers the gap between those limits. The two-second metric, its own log budgets, legitimate pauses and database alert thresholds are unchanged. Queuing defects reproduced in isolation do not identify an individual historical hand.

A live satellite moved a seat after the engine had logged preparation of a nine-player hand. An eight-player replacement actually started. The original timing span had already closed before either retention write and before the last pause check. Both clocks now stop at the fresh controller's dispatched hand start. A cancelled preparation cannot claim a start. A regression follows the same span through cancellation, a balance pause and a delayed replacement write.

## Regression coverage

- The evening replay used matching six-step event and priority cycles, stopped before late replies and reported slow calls as fast. It now drains every request, exercises mixed priorities per event and feeds slow responses into the real scheduler.
- Sequential dealers reused one table identity. Two simultaneous 59-table runs now share admission across ten tournaments with simulated round trips of 150 ms and one rotating 360 ms stage in the second run. Every start must be unique, after the rest and within budget.
- A synthetic start let card privacy pass with empty hands. The reconnect test deals real cards, drops and reconnects 60 local sockets across six tables and checks every public and private response. The heads-up Sit & Go changes actor during the outage and advances to the flop after resync. Persistence and identity services are isolated.
- A tournament that ended before navigation could be reported as stalled. Only a proven end followed by empty rediscovery at the progress deadline can request independent absence checks. A missing board cannot certify a reconnect. Errors, paused boards and live stalls remain failures.
