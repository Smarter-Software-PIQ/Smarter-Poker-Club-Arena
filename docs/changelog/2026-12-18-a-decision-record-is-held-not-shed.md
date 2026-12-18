# A Decision Record Is Held, Not Shed (2026-12-18)

Lane PLO lead-23, worker writer23. Follows `2026-12-17-decision-records-are-kept-at-the-evening-peak.md` and
`2026-12-17-the-record-writer-sheds-are-an-alarm.md`. Record only: no Horse decision, action, chip or hand timing
changes.

## What Went Wrong

Engine `4c50e537` (December 17, 4 PM to December 18, 4 AM): 351 of 38,809 hands with a Horse decision have no row in
`ca_horse_decision_records` (347 shed while the writer rested, 4 failed writes), in two episodes: 7:45:07 to 7:49:13
PM (222 hands) and 8:22:05 to 8:23:12 PM (129). No hand with a person was among them, by timing only: the writer
never looked at who was seated.

## Why The Writes Timed Out

The writer inserts through PostgREST. In both episodes PostgREST's connections were held by a storm of
`fn_messenger_private_accounting_threads` calls (the World Hub inbox poll), each running 5 to 8 seconds:

| Chicago time    | Calls of that function | Statement timeouts | Median of every REST call         | Record insert                            |
| --------------- | ---------------------- | ------------------ | --------------------------------- | ---------------------------------------- |
| 7:42 to 7:46 PM | 331                    | 49                 | 85 ms -> 357 to 948 ms            | 105 ms -> 460 to 1,000 ms, then past 5 s |
| 8:19 to 8:22 PM | 319                    | 81                 | 110 ms -> 134 ms (p95 1.2 s, 5xx) | 105 ms -> 2.0 to 2.5 s, then past 5 s    |

In the same minutes cron `club-tournament-leaderboard-fold` ran into its 120 s statement timeout (7:42:00 to 7:44:00
PM), `ca-conservation-sweep-hourly` took 82 s (8:19 PM, its slowest of the day) and `sp_prune_hand_history_10m` ran
to 30 s (8:20 and 8:21 PM). Neither episode is a tournament add-on break (those were at 7:11, 8:10, 8:47 and 8:54 PM).
The storm is the one another lane measured at 5:42 and 5:53 PM and fixed in #13631 (migration `20261218001243`,
installed that night); it also ran at 8:35, 8:42, 9:18 and 9:37 PM without a record lost, so a storm is necessary
here and not sufficient. Source: the Supabase edge, PostgREST and Postgres logs and `cron.job_run_details`.

The last insert the edge saw before each gap landed at 7:45:05 to 7:45:10 PM and 8:22:10 PM; the next at 7:49:10 PM
and 8:23:10 PM: exactly the rests below.

## Why A Slow Minute Became A Four-Minute Hole

The writer was built on December 13 as best effort: it never queued, and after any failed write it rested (60 s,
doubling to 600 s) so that a missing table or a struggling database was not asked again for every hand, and it
dropped every hand that ended during the rest. Two defects followed from that:

1. Writes already open when the database stalled each doubled the rest when they failed too. Three timeouts at 7:45
   PM made the rest 60, 120, then 240 seconds: one slow moment, four minutes of records. At 8:22 PM one timeout made
   60 seconds.
2. A rest, a per-minute ceiling and an open-write ceiling all threw the hand's record away, although the row was
   already built and the database was back within seconds.

## What Changed

`server/src/services/HorseDecisionRecords.ts`, `server/src/services/HorseDecisionRecordsSpill.ts`:

- **One stall, one rest step.** A failure steps the rest only when its write was sent after the last step. After a
  rest one write goes out alone; the next goes when that one succeeded.
- **Held in order.** A row that cannot be sent now waits, oldest first: 2,048 rows in memory, then 32,768 rows (64 MB)
  on local disk in 128-row segments, then up to 2,048 more in memory: 36,864 hands, more than two hours of the
  busiest measured minute (219 hands, 8:30 PM December 17). The December 17 stalls peak at 876 held hands and never
  reach the disk. With no usable disk the hold is 4,096 rows (18.7 minutes of that minute).
- **Written late with its own time.** A held row is the row built when the hand ended: `played_at` is the hand's
  time; `recorded_at` is when it landed.
- **The same database budget.** At most 32 writes open and 300 rows a minute, live and late together; a backlog
  drains with at most 4 writes open.
- **Dropped only when both are full, by age.** Past the hold the arriving hand is the one not held (`overflow`),
  whoever sat in it. Two other losses exist: `write_failed` (the database answered and refused that row: a data
  error, or three refusals) and `spill_failed` (a paged-out segment could not be read back).
- **Disk rules.** Asynchronous file calls only (the engine rule in `horseDecisionJournal/store.ts`: synchronous I/O
  belongs in a dedicated worker). The spill directory is `HORSE_DECISION_RECORDS_SPILL_DIR` when set, else a private
  directory under the container's temporary directory: it survives a crash restart of the same container, where the
  restarted process adopts and replays it, and it does not survive a release cutover (a new container). Rows held in
  memory do not survive the process.

## Reading It

`/health.horseDecisionRecords`: `held`, `heldInMemory`, `heldOnDisk`, `oldestHeldPlayedAt`, `resting`, `heldPeak`,
`handsWrittenLate`, `restSteps`, `heldResting`, `heldPerMinute`, `heldInFlight`, `heldBehind`, `lostOverflow`,
`lostRefused`, `lostSpill`, `spillError`, `lastError`. `shedPerMinute`, `shedInFlight` and `shedResting` stay in the
payload and are always 0.

**Counting coverage.** Join `hand_history` to `ca_horse_decision_records` on `hand_id` and window on the hand's own
time (`played_at`), as before; a late row falls in its hand's window. A hand without a row is LOST only when the
engine that played it reports `held` 0, or the hand is older than `oldestHeldPlayedAt`; otherwise it is waiting.
`recorded_at - played_at` shows how late a row landed.

## Alarms

`poker_horse_decision_records_lost_total{cause}` now carries `write_failed`, `overflow` and `spill_failed` (published
at 0 from the first scrape). `HorseBrainDecisionRecordsLost` is unchanged (10 lost in 15 minutes, any cause).
`HorseBrainDecisionRecordsDropped` is new: any `overflow` or `spill_failed` in 15 minutes.

## Tests

- `server/src/services/HorseDecisionRecords.hold.test.ts`: three writes that time out together are one 60 s rest; a
  four-minute stall at 219 hands a minute loses none of 3,285 hands, inside the 300-a-minute and 4-open ceilings;
  held rows are replayed oldest first and equal the rows a healthy writer sends; the disk spill pages out and back in
  order; a restarted process adopts its predecessor's segments; overflow drops the arriving hand only, counted.
- `server/src/services/aHeldDecisionRecordCostsTheHandSaveNothingMore.law.test.ts`: the hand save's cost against the
  December 17 writer (sent 1.45 to 1.52 times, bar 2.5; held 0.82 to 0.88, bar 1.25), no synchronous file call, no
  importer on the decision path.
- `tests/monitoring/horse-decision-records-lost.test.yml`: both alerts.

## Not Covered

Rows held in memory when the engine process stops are lost with it, and the default spill directory does not outlive
a release cutover; a spill that must outlive one needs the release lane to mount a durable host directory and set
`HORSE_DECISION_RECORDS_SPILL_DIR`.
