# Event Database Bulkhead

Use this runbook for `EventDbBulkheadSaturated` (warning), `EventDbBetweenHandsCallsWaiting` (warning) and
`EventDbBulkheadOpen` (warning) in the `postgres-health` group of
`infra/monitoring/alert-rules.yml`. Both observe; neither retries, repairs or
restarts anything.

## What fired

`EventDatabaseBulkhead` (`server/src/services/supabase/eventDatabaseBulkhead.ts`)
bounds concurrent database calls per tournament event and across all events so
one congested tournament cannot starve PostgREST or other tables.

- **`EventDbBulkheadSaturated`**: fires when
  `poker_event_db_bulkhead_park_timeouts_total` or
  `poker_event_db_bulkhead_refused_full_total` increases over 5 minutes for 1
  minute. That means callers waited until their deadline expired in the
  bulkhead queue or hit the per-event parked-waiter cap.
- **`EventDbBetweenHandsCallsWaiting`** (added 2026-12-17): fires when more
  than 50 high-priority (between-hands) calls in 5 minutes waited over 250 ms
  for a bulkhead slot, for 5 minutes. Hands are about to start late, and the
  cause is in the engine's bulkhead, not the database. On 2026-12-16 the
  bulkhead parked about 18 such calls a minute with a healthy database because
  it counted calls still in transit against pool-sized bounds (fixed by
  #13500). First read `/health eventDbBulkhead`: `transitFloorMs` null for
  long means the floor is not being measured and every call counts;
  `inFlight` at the bound with `inTransit` near 0 means calls are really held
  at the database (look at the database next); `inFlight` at the bound with
  `inTransit` high means bursts on the wire are hitting the on-the-wire
  ceiling. The `[EventDbBulkhead] ... is parking calls` log lines carry the
  same fields.
- **`EventDbBulkheadOpen`**: fires when `poker_event_db_bulkhead_open == 1`
  persists for 5 minutes. `openForShutdown()` should only be open during a
  brief engine shutdown; a running engine with `open == 1` has no bulkhead
  protection.

## What to look at

1. Inspect Prometheus gauges:
   - `poker_event_db_bulkhead_in_flight`
   - `poker_event_db_bulkhead_in_flight_peak` against
     `poker_event_db_bulkhead_on_the_wire_ceiling` (72): the most calls on the
     wire at one moment since the process started. The ceiling is set from this
     peak, not from the pool; see
     `docs/changelog/2026-12-17-the-all-events-wire-ceiling-is-the-measured-peak.md`
     before moving it.
   - `poker_event_db_bulkhead_parked_current`
   - `poker_event_db_bulkhead_cooling_current`
   - `poker_event_db_bulkhead_throttled_events`
2. Inspect `/health` (`eventDbBulkhead.events`) on `ca-engine` to see which
   specific tournament key(s) have reduced `limit`, elevated `cooling`, or
   `parked > 0`.
3. Inspect engine logs (read-only):
   `docker logs --since 15m club-arena-engine 2>&1 | grep "EventDbBulkhead"`.
4. Correlate with `DatabaseRepliesLost`, `DatabaseDeadlocksElevated`, and
   `SettlementLaneConvoy` to distinguish database-side lock contention from a
   single runaway tournament loop.
