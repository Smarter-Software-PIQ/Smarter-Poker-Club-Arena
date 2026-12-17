# A Request In Transit Is Not A Backend (2026-12-17)

## What Dan Saw

Two owner pages on the evening of 2026-12-16 (Chicago):

1. "Unintended Delay Between Hands": tournament all-in showdown hands delayed for 15 minutes, p95 +932 ms over
   the 250 ms budget, 83 hands over budget, 55% after a bust, 30% after a seat move, latest 5 minutes +647 ms
   after neither.
2. "Unintended Delay Between Hands": cash fold hands, p95 +1,864 ms, 3 hands, none after a bust or a seat move.

They have different causes. Both started with the 2026-12-13 04:00 database move from 4XL to 2XL.

## Tournament Hands: What Happened, Read From Production

- The page covers 20:40-20:55 Chicago (02:40-02:55 UTC), the rebuy hour of the Prime Time Free Buy with five
  other events running. Fold hands slowed in the same minutes (p95 +887 ms), also on hands after neither a bust
  nor a seat move, so the wait was not in the bust or seat-move path.
- The engine logged 3,300 `[EventDbBulkhead] ... is parking calls` lines between 02:24 and 02:55 UTC, with
  `allEvents=24/24` in 85% of them. The small events parked with `inFlight=0`. Since the 19:00 cutover the
  engine had parked 81,456 between-hands (`high`) calls for 7,849 s in total: 96 ms each, on every one of the
  eight or so calls a hand makes between HAND_COMPLETE and HAND_START. Mid-hand calls waited 186 ms each.
- The database was not slow. Edge origin time per call in 02:40-02:50 was what it was at 02:10-02:20
  (`fn_f06_retain_hand_continuation` 133 ms against 128 ms; `fn_f06_begin_hand` 109 against 103). Postgres
  itself ran those calls in 2 to 15 ms (`pg_stat_statements`). The engine's 24 open tournament requests held
  about 5 of the pool's 40 backends. The rest of each request's life is the Ashburn to Oregon round trip.

## Why It Broke

The event bulkhead's limits are fractions of the PostgREST pool, and they were compared with the engine's count
of open requests. An open request is not a backend: about nine tenths of its life is on the wire.

From 2026-11-18 to 2026-12-12 the limits were 24 an event and 60 for all events (sized for `db_pool = 100`), far
above healthy demand, so the wrong unit never showed. On 2026-12-13 the pool went back to 40 and the limits were
re-derived as 16 and 24 (`docs/changelog/2026-12-13-one-event-never-fills-the-pool.md`). That stopped one
event's queued rebuys from filling the pool, which was the defect of that evening, but healthy Prime Time
traffic alone is about 125 requests a second at about 0.12 s, which is 15 open on average and more than 24 in
every burst. The queue left PostgREST's pool and formed in the engine, in front of a pool that was four fifths
idle. Tournament hands over budget: about 300 a day before 12-13, then 676, 4,079, 1,611 and 1,083.

## The Fix At The Root

`server/src/services/supabase/eventDatabaseBulkhead.ts`:

- A request counts against a pool fraction once it has been open longer than the fastest answer the engine has
  measured over the last five one-minute windows (the transit floor, about 100 ms today), capped at 250 ms.
  Until then it is on the wire. A request the database is slow to answer counts for as long as it stays open,
  at once, without waiting for its answer, so 16 held requests still close an event and 24 close all events.
- Open requests are bounded whatever the credit: 1.5 times an event's bound (24 for a healthy event, the number
  production ran for the month before 12-13) and 36 for all events, nine tenths of the pool.
- With no measured answer, or a fastest answer under 20 ms (a database next door), the credit is zero and every
  request counts from the moment it opens: the previous behaviour exactly.
- When held requests reach the all-events fraction, an event holding fewer than six of them still opens
  requests under the open ceiling. One event's blocked lane does not close the others.
- `/health.eventDbBulkhead` adds `countedInFlight`, `transitCreditMs` and `maxAllEventsOpen`; `/metrics` adds
  `poker_event_db_bulkhead_counted_in_flight` and `poker_event_db_bulkhead_transit_credit_ms`; the parking log
  line adds `counted=` and `transitMs=`.

Not changed: the pool size, the per-event and all-events fractions, the rebuy lane's three in flight, priorities
and their anti-starvation turns, backoff on congested answers, and the halving of a troubled event's bound.

## Hardening

- `server/src/services/supabase/aRequestInTransitIsNotABackend.law.test.ts` (`docs/laws.d/
a-request-in-transit-is-not-a-backend.md`): a 30-request healthy burst across six events is admitted with no
  parking for 25 waves; an unmeasured process and a next-door database get no credit; an event closes at its
  fraction the moment the database holds that many of its requests and stays closed; no credit opens more than
  the open ceilings (24 an event, 36 in all, never above nine tenths of the pool); a fully blocked event does
  not close a healthy one; a slow database earns no more than the capped credit.
- The existing bulkhead, storm-soak and pool laws pass unchanged (1,000 tests in `server/src/services/supabase`,
  `MultiTournamentStormSoak` and `TournamentAllInGapHardening`).

## Cash Hands: What Happened, Read From Production

- Every slow cash gap that evening has one slow step: the pre-deal `leave_pending` sweep (2 to 10 s; 35 of 57
  breaches between 19:00 and 23:55), which is `fn_cashout_seat_occupancy` for a seat that asked to leave during
  the rest. The deal waits for it by design, and the cash-out holds the table's row, so a sit-out for the same
  table waits behind it (`fn_cash_seat_sitout` 7,412 ms and `fn_cashout_seat_occupancy` 7,423 ms started 1 ms
  apart at 05:54:03 UTC; the Postgres log names the cash-out as the holder).
- The cash-out is not waiting for a lock. Sampled live, every slow seat write (`fn_cashout_seat_occupancy`,
  `atomic_table_buyin`, `fn_seat_horse_in_seat_first_game`) sits in `IO: DataFileRead` for its whole run. A
  seat write touches some 370 relations through its triggers and inserts into the large ledgers, which is on the
  order of a hundred cold index pages, each read queued behind whatever scan has the disk.
- `fn_cashout_seat_occupancy` by day: 2026-12-11 mean 313 ms, p90 553 ms, 8 of 574 over 2 s; 2026-12-13 mean
  1,350 ms, p90 3,917 ms; 2026-12-16 mean 2,007 ms, p90 5,911 ms, 106 of 327 over 2 s and 16 cancelled at the
  10 s statement timeout.
- `smarter_private.infra_metric_days`: at the 12-13 cutover memory went 64 -> 32 GB, provisioned disk IOPS
  6,000 -> 4,000 and disk throughput 300 -> 150 MiB/s. Read IOPS peak has sat at the provisioned 4,000 every day
  since (4,080; 4,082), and average CPU iowait went 3.6% -> 9.6% -> 13.9% -> 18.6%. In one 90-second sample a
  single scan read 15 GB of `hand_history` (166 MiB/s, the whole throughput allowance).

## Why The Cash Path Broke

The 2XL gate (`scripts/ops/db-2xl-headroom-delta.mjs`) passed on `read_iops_peak <= 4800`, and the disk was then
provisioned at 4,000 IOPS, below the gate's own threshold and below the peaks measured the week before (3,584 to
6,253), with half the throughput and half the page cache. Long scans (statistics roll-forward, the reconciliation
and watch crons, ad hoc analysis queries) now saturate the disk, and the seat money functions, which need cold
pages, wait behind them while holding the table row the next deal needs.

The engine change above does not touch this. Restoring the disk to 6,000 IOPS and 300 MiB/s is a provisioning
change on the same 2XL compute (no restart) and is the owner's call because it changes the monthly bill.
