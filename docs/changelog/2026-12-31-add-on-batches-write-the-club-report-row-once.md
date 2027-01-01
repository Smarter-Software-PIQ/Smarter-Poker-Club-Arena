# Add-on batches write the club report row once

**Seen.** At 02:53Z on January 1, in the 60-second add-on break of the Nightly 35K, the database counted about 30 deadlocks in ten minutes (alert 466877). The break was nearly too short (alert 466870): the last of 346 add-ons sold 0.9 seconds before it ended.

**Why.** Since #15532, two batches of Horse add-ons sell at once. Each adds up what it owes the rows the whole event shares and writes them once, at its end. One shared row was missed: `ca_club_data_game_ct`, one row per club and event. Two batches with players from the same clubs each held one club's row and wanted the other's. Each deadlock costs a second. Even with one club, the second batch could only wait.

**Why the tests missed it.** Neither test database had the Club Data rows.

**Money.** Nothing was lost. The three clubs' event rows equal the sum of their players' rows.

**Fix.** Migration `20270101030616`: inside a batch, that row is added up with the others and written once, in club order, at the end. Every other writer is unchanged.

**Stays fixed.** `scripts/ci/test-an-events-add-on-batches-sell-side-by-side-postgres.py` now has the Club Data rows and two clubs met in opposite order. It fails on the old functions.
