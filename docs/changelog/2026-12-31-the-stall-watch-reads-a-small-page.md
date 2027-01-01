# The stall watch reads a small page, and the Phase 7 law reads what is in force

December 31, 2026. The Phase 7 leftovers.

## Item 9: the table stall watch took 0.67 s every ten seconds

`fn_ca_table_stall_watch_tick` averaged 670 to 694 ms every day from December 24. The Phase 7 indexes did
not move it because the time was never in the database: each run downloaded the engine's whole `/metrics`,
331 KB, to read eleven families out of it. The download alone took 648 ms. The engine also built that text
on the one thread that deals every hand, six times a minute, on top of the on-box scrape.

- The engine serves `GET /metrics/stall-watch`: those eleven families and nothing else
  (`server/src/observability/stallWatchExposition.ts`). It is written by the same lines as `/metrics`.
  Strangers share one answer a second, as they do for `/metrics`. It says nothing about who is seated.
- Migration `20261231203656` points the tick at it. An engine without the page answers 404 and the same run
  asks for `/metrics`, so the engine release and the migration can land in either order and an engine
  rollback needs nothing. A 502 or a timeout is still a failed reading.

The gain is not measured in production yet. Check
`SELECT mean_exec_time FROM pg_stat_statements WHERE query ILIKE '%fn_ca_table_stall_watch_tick%'` (or the
job's run times in `cron.job_run_details`) after both are live. The request still waits its turn on the
engine's event loop, so it will not reach zero.

## The Phase 7 database law read history

`tests/primetime-phase7-db-indexes-alerts-and-crons.law.test.ts` read the two migrations of December 24.
A later migration could take a rule out and it stayed green, which is how item 1 left on December 27. Its
rules are now looked for in each function as the migrations leave it: the newest definition with every later
edit carried out (`tests/helpers/newestFunctionText.ts`). An edit the helper cannot carry out fails the test.
On December 31 it rebuilt all 12 functions character for character as production holds them. It found one
rule the old text had wrong: outside prime time the hand prune takes 100 hands a run, not 75, since
December 26.

## Read and left as they are

- **Item 12, push_outbox.** 0 of 181,104 updates were HOT and none can be: every delivery changes `status`,
  and `status` decides which partial indexes hold the row. Fill factor cannot change that. A status write
  costs 0.5 ms and there are about 10,000 a day, so moving delivery state to a table of its own would buy
  nothing a player could notice. Two indexes are redundant: `idx_push_outbox_accounting_notif_id_fk` (the
  unique `accounting_push_one_notification_receipt` answers the same lookup) and
  `idx_push_outbox_pending_delivery` (the claim orders by `created_at`, which `push_outbox_pending_idx`
  serves). Both are named by the live proofs of migrations 7 and 10 days old, and the live check looks back
  21 days, so dropping either now turns it red. They can go after January 14, 2027, with the wave 6 law
  edited in the same change.
- **Item 10, the stats roll.** `ca_roll_hand_stats_forward` is called every 15 minutes from the World Hub's
  job, not from this repository or pg_cron. Pull request 15526 holds its fix.
- **Item 4, tournament utility.** Building a clock population takes under 4 ms at the median (20 to 600
  players) and one estimate about 0.02 ms, on the decision workers and not on the dealing thread. The builds
  that remain are repeated per seat, and sharing them changes the numbers, so that is the existing option
  `holdemTournamentIcmClocksAreSharedPerTable`, which its own lane grades.
- **Item 16, alerts still marked firing.** `status` is what the notice said when it arrived;
  `investigation_status` is what became of it. Of 1,694 such rows, 1,388 are `historical` and 270
  `verified_fixed`. 36 are open. The reconciler is right to leave the rest alone.
