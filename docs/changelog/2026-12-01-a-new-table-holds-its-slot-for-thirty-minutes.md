# A new table holds its slot for thirty minutes (2026-12-01)

Dan, 2026-12-01 09:19 Chicago: build the churn fixes (an extra Classic table that vanishes minutes after it opens; an unpopular Lightning game that fills, switches on and is drained minutes later).

## What was measured (production, 24 hours to 2026-12-01 15:00 UTC)

- 129 hourly-cap closures; 30 closed a table under 15 minutes old and 40 under 30 minutes.
- 28 of the 30 were a popular game's new feeder (PLO6 0.10/0.25, PLO4 0.25/0.50, PLO5 1/2 Madness, NLH 0.05/0.10 and others), closed 4 to 8 minutes after opening, with the hour's cap unchanged. None had a person waiting and none was sat at by a person.
- 25 of the 30 had another table open during their short life. At 18:07:02 Chicago PLO6 0.10/0.25 (15 tables played by people in 7 days) and NLH 0.05/0.10 (22) each opened a feeder. Both seated, the floor went one over, and PLO6's 5-minute-old feeder ranked worst and was closed at 18:12:27.
- NLH 0.50/1.00 Lightning filled to five, switched to Lightning at 19:20 and its only table was drained at 19:22.

## Cause

20261129225316 lets an arriving table take the slot of the worst ranked Horse-only table, and drains the worst ranked table whatever its age. On a full floor every arrival that outranks the bottom displaces it, and the bottom was often a table that had itself arrived minutes earlier.

## Change (20261201152918)

- `fn_cash_hourly_table_settle()` is 30 minutes, the one place the number lives. A table that has run that long is settled.
- `fn_cash_hourly_slot_plan` gains `settled` and `drains`. An empty table yields only over a worse settled table. The tables that drain are the worst ranked settled tables first; an unsettled table drains only when every settled table already drains, so the cap stays hard.
- `fn_cash_hourly_table_excess` and `fn_cash_hourly_table_drain_candidate` read `drains` (settled first). `fn_cash_hourly_feeder_admissible`'s ranked branch compares against settled tables only.
- The rank itself (most played games first) is unchanged. A person is never gated.

## Not changed, and why

The Lightning matcher's `CASH_HOURLY_CAP_DRAIN` holds only the pool players anchored to the single table about to close (`fn_cash_hourly_table_drain_candidate`), so the pool finishes its hand and the table closes; on 2026-11-30 that took 17 seconds. That is the intended close, not a stall.

## Why it broke, and the hardening

The ranking decided who deserves a slot but not how long a slot is held, so it re-decided every few minutes. `scripts/ci/test-a-new-table-holds-its-slot-for-thirty-minutes-postgres.py` (46 checks, rebuilt on production's installed chain from the popular-games proof's own setup, chained into `test-hourly-cash-caps-postgres.py`) proves red before, green after, the hard cap, the feeder opener, drift and replay. `tests/a-new-table-holds-its-slot-for-thirty-minutes.law.test.ts` fails the build if any of it is removed.
