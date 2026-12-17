# The Certification Cleanup Stops Reading Hand History (2026-12-17)

## What Dan Saw

09:54 Chicago: "Unintended Delay Between Hands", tournament all-in showdown hands delayed for 15 minutes, p95 +1,464 ms over the 250 ms budget, 21 hands over budget (52% after a bust, 43% after a seat move). Cash tables breached their 2 second start in the same hour with slow seat writes (`horse_top_ups` 10,588 ms, `deal_manifest` 5,117 ms, `leave_pending` 3,257 ms).

## Why It Broke

On 2026-12-13 the database moved from 4XL to 2XL: 64 GB to 32 GB of memory, and the disk to 4,000 IOPS and 150 MiB/s. Work that used to be answered from page cache now comes off the disk, and one long scan fills it.

The largest reader of the disk since that move is the certification cleanup, `fn_ca_retire_welcome_certification_club`, which the production e2e and UI proofs run about three times an hour:

| Measured (pg_stat_statements, 4.2 days since the move) | Value                          |
| ------------------------------------------------------ | ------------------------------ |
| Calls                                                  | 306                            |
| Data read from disk                                    | 1,515 GB (about 5 GB per call) |
| Duration per call (Postgres log)                       | 105 to 119 s                   |

Sampled live at 16:15 UTC, the cleanup sat in `DataFileRead` while `fn_register_horse_for_tournament_to_target` took 3 to 11 s, and `pg_stat_user_tables` counted five full scans of `hand_history` (16.9 GB heap) in four minutes.

The cause is one SQL shape:

```sql
EXISTS(SELECT 1 FROM public.hand_history h
       WHERE h.tournament_id = ANY(v_tournaments) OR h.table_id = ANY(v_tables))
```

Both columns have indexes, but PostgreSQL plans an `EXISTS` that ORs two different keys as a sequential scan that hopes to find a match early. A certification fixture never dealt a hand, so there is no match and the scan reads the whole table. `tournaments` had the same shape (`club_id OR schedule_id`, 1.6 GB per call). On 4XL the same scans were cheaper because more of the table was cached and the disk was twice as fast, which is why it never showed before December 13.

## The Fix

`20261217161515_hot_path_scans_fit_the_2xl_disk.sql` splits each of the six probes into two `EXISTS`, one per key, in five functions (the four certification preparation functions and `fn_complete_first_archived_spin`). `A OR B` over one table is `EXISTS(A) OR EXISTS(B)`, so every answer is unchanged. Every other byte is the production definition. `EXPLAIN (GENERIC_PLAN)` of every probe in the certification path now uses an index.

## Hardening

`tests/an-exists-probe-on-a-large-table-never-ors-two-keys.law.test.ts` reads the newest definition of every function in the migrations and refuses an `EXISTS` probe on any large table whose `WHERE` is an OR of two different columns with no key ANDed beside it. On main before this change it names exactly the six probes fixed here.
