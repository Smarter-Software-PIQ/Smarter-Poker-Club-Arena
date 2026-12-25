# One Event's Held Calls Do Not Close The Others (2026-12-17)

## What Dan Saw

Two owner pages on the evening of 2026-12-16 (Chicago), both "Unintended Delay Between Hands":

1. Tournament all-in showdown hands, 15 minutes, p95 +932 ms over the 250 ms budget, 83 hands over budget.
2. Cash fold hands, p95 +1,864 ms, 3 hands, none after a bust or a seat move.

They have different causes. Both began with the 2026-12-13 04:00 database move from 4XL to 2XL.

## Tournament Hands

The cause and its fix are #13500 (`docs/laws.d/server-src-services-supabase-aCallInTransitHoldsNoPoolConnection.md`):
the event bulkhead compared pool fractions with calls in flight, and a call is on the wire for nine tenths of
its life, so the engine parked healthy calls (81,456 between-hands calls for 96 ms each in five hours on
d2f09a6f) in front of a pool that was four fifths idle. A second chat reached the same cause from the same page
and closed its own change (#13507) in favour of #13500.

This change is what #13500 left open, found by replaying a blocked lane against it:

- A blocked event's calls already on the wire arrive at the database after its bound has closed behind them.
  With a 90 ms floor, a lane that blocks at once ends with 48 calls held (the pool has 40), and at Prime Time's
  rate with about 24.
- Either way the calls held reach the all-events bound of 24, and every other tournament was then refused
  every call, between hands and mid-hand, for as long as the lane stayed blocked. On 2026-12-13 that lane (the
  rebuy lane of the Prime Time Free Buy) stayed blocked 6 to 15 s at a time.
- Before the transit rule the blocked event stopped at 16 and the others kept 8. The transit rule traded that
  away without saying so.

`server/src/services/supabase/eventDatabaseBulkhead.ts` now admits an event that holds fewer than six calls
itself after the calls held have reached the all-events bound, until every event's calls together reach 36
(nine tenths of the pool). One event's ceiling on the wire is 30, a floor below that, so the worst a blocked
event can hold still leaves another event its floor. The same rule holds inside the non-high share. With no
measured transit floor nothing is admitted past the plain bounds. Healthy traffic is untouched: #13500's
replay of the busy night, and of twice that night, still parks nothing.

Hardening: `server/src/services/supabase/oneEventsHeldCallsDoNotCloseTheOthers.law.test.ts` (a lane that blocks
at once, a lane that blocks at Prime Time's rate with a healthy event dealing 50 hands beside it, several
blocked events staying inside the pool, and no measurement).

## Cash Hands: What Happened, Read From Production

- Every slow cash gap that evening has one slow step, the pre-deal `leave_pending` sweep (2 to 10 s; 35 of the
  57 cash breaches between 19:00 and 23:55). That sweep is `fn_cashout_seat_occupancy` for a seat that asked
  to leave during the rest. The deal waits for it by design, and the cash-out holds the table's row, so a
  sit-out for the same table waits behind it (`fn_cash_seat_sitout` 7,412 ms and `fn_cashout_seat_occupancy`
  7,423 ms, started 1 ms apart at 05:54:03 UTC; the Postgres log names the cash-out as the holder).
- The cash-out is not waiting for a lock. Sampled live, every slow seat write (`fn_cashout_seat_occupancy`,
  `atomic_table_buyin`, `fn_seat_horse_in_seat_first_game`) sat in `IO: DataFileRead` for its whole run. A
  seat write holds locks on about 370 relations through its triggers and inserts into the large ledgers, on
  the order of a hundred cold index pages, each read queued behind whatever scan has the disk.
- `fn_cashout_seat_occupancy` by day: 2026-12-11 mean 313 ms, p90 553 ms, 8 of 574 over 2 s; 2026-12-13 mean
  1,350 ms, p90 3,917 ms; 2026-12-16 mean 2,007 ms, p90 5,911 ms, 106 of 327 over 2 s and 16 cancelled at the
  10 s statement timeout.
- `smarter_private.infra_metric_days`: at the 12-13 cutover memory went 64 -> 32 GB, provisioned disk IOPS
  6,000 -> 4,000 and disk throughput 300 -> 150 MiB/s. Average CPU iowait went 3.6% -> 9.6% -> 13.9% -> 18.6%.
  `infra_metric_samples`, 2026-12-16: five-minute read throughput peaked between 143 and 157 MiB/s in 13 of
  the 24 hours, which is the 150 MiB/s allowance, and iowait was 25.7% and 27.5% in the two hours around the
  cash page. One 90-second sample caught a single scan reading 15 GB of `hand_history`.

## Why The Cash Path Broke

`docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md` keeps the disk at 6,000 IOPS and 300 MB/s through the compute
change (Stage 1) and lowers it (Stage 2) "only after Stage 1 proves post-2XL `rw_iops_peak` and
`read_iops_peak` remain comfortably below 3,000". The disk was at 4,000 IOPS and 150 MiB/s on the day of the
compute change, with a read peak of 4,433 that day and 4,080 since. The live gate in
`scripts/ops/db-2xl-headroom-delta.mjs` (`read_iops_peak <= 0.8 x iops_provisioned`, 3,200) has been failing
since. With half the page cache and half the throughput, any long scan (the statistics roll-forward, the
reconciliation and watch crons, ad hoc analysis queries) takes the whole disk, and the seat money functions
wait for cold pages while holding the table row the next deal needs.

Nothing in this change touches that. Putting the disk back to 6,000 IOPS and 300 MiB/s on the same 2XL compute
is a provisioning change with no restart; it is the owner's call because it changes the monthly bill (the
runbook prices the two reductions at $88.63 a month for the full step down to 3,000 and 125).
