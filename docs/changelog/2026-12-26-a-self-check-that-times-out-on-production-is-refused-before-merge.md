# A migration self-check that would time out on production is refused before it merges

December 26, 2026. Lane: release custody. Law: `tests/a-self-check-is-measured-on-production-volume.law.test.ts`.

## What kept happening

A migration's own self-check runs inside its install, under the applier's 8 second statement limit. The self-check is usually a `DO $probe$` block that samples production and compares a new function body with the old one. Four times in nine days a self-check was instant in every check before merge and was refused on production:

| file                      | what the self-check did                                                                                       | on production                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `20261218170931` (#13684) | EXISTS over every tournament table, one function call each; none answered true, so `LIMIT 1` never stopped it | 1,125,958 tables; refused twice (runs 50368504814, 50368609785); fixed in #13697 |
| `20261218141053` (#13668) | every settlement invoice joined to `chip_ledger`                                                              | 200k buffers, 10.7 s; refused (run 50423467069); fixed in #13714                 |
| `20261218212220` (#13704) | the whole-floor read once per open table                                                                      | about 5 s of the 8; caught by hand (#13715)                                      |
| `20261226012415` (#14474) | a deposit question asked of every promo ever sent                                                             | 57014 at 9,969 ms and 10,272 ms (runs 51933429774, 51933857503); fixed in #14567 |

The drain installs merged migrations in version order and stops at a refusal. Every later migration waited, engine certification stalled with it, and on December 26 the 07:00 Chicago cycle released nothing.

## Why it broke

Each check that could have seen it answered when it could not tell:

1. **The pre-merge rehearsal has no rows.** `Ordinary migrations apply, probe and prove on production's schema` installs into a schema-only copy. A self-check there reads nothing. Measured locally on PostgreSQL 16: the window rehearsal seeds production's `reltuples` and `relpages` into `pg_class`, but the planner multiplies them by the file's real size, which is zero, so a seeded 1,000,000-row table still plans as `rows=1, cost=0.00`. Those statistics change nothing on an empty table.
2. **The full-ledger copy (#14599, merged earlier on December 26) left 74 large tables empty.** Their CHECK rules refused the invented rows, and `settlement_invoices` and `ca_hand_transfers` (87 million rows in production) were among them. A read of an empty table costs nothing, so that copy read `20261218141053`'s refused probe as 0 pages. #14599 itself says `20261226012415` was not caught.
3. **The copy's rows did not have production's shape.** Every nullable column was NULL and every state was its first allowed value. In the copy every collusion row was `open`, against 8.8 percent in production, and no invented table belonged to a tournament, against 98 percent.
4. **A read on the copy was judged as if the copy were production.** One full read of the copy's 6,041 tables stands for a full read of 1,153,476 tables. The copy's own install limit (50,000 pages) does not depend on production's sizes at all.

## What changed

- `scripts/ci/full-ledger/fill.sql`: a table whose CHECK rules refuse invented rows has them dropped for the fill and added back `NOT VALID` under the same names, so later rows are still checked and a migration that names a rule still finds it. On the schema captured at 02:38 UTC on December 27, 339 large tables are filled and 1 is not. Before, 266 were filled and 74 were not.
- `scripts/ci/sql/column-shape.sql`, read by the trusted capture job: for each column of production's large tables, the planner's share of NULLs, and the share of each common value only for a boolean, an enum, or a text value spelled in one of the table's CHECK rules. That is 1,347 columns and 187 KB. It copies no other value. `fill.sql` uses it to invent rows in production's shape.
- `scripts/ci/full-ledger/production_volume.py`: charges each install what it would read on production's rows. A scan that read at least half of a large table on the copy reads all of it on production. Everything done once per row of that read is done once per production row: the inner side of a nested loop, a correlated subplan, every function the statement calls, and the body of a PL/pgSQL `FOR` loop over it. Index pages count three times sequential pages, as measured on production (19k random buffers per second against about 58k pages per second in order). A table that is large in production but holds fewer than 1,000 rows on the copy cannot be scaled, so that install is COULD NOT TELL.
- `scripts/ci/full-ledger/measure.py`: an install over `PRODUCTION_INSTALL` (300,000) is SLOWER. The required check refuses it and names the function to bound. A file whose production reads are the point can say why with `-- @install-volume-ok: <why>`; the copy's own limit still applies to that file.
- The applier's timeouts are unchanged. Nothing new runs on production except the read-only capture of the column shape. The branch's SQL still reaches only throwaway copies.

## Measured

These are replays on the captured production schema with the filled, shaped copy, cut down to each file's self-check:

| self-check                         | on the copy  | on production's rows (model) |
| ---------------------------------- | ------------ | ---------------------------- |
| `20261218170931` as refused        | 93,328 pages | 14.0 million: SLOWER         |
| `20261218170931` as fixed (#13697) | 4,558        | 11,776: fine                 |
| `20261218141053` as refused        | 2,051,434    | 3.0 million: SLOWER          |
| `20261218141053` as fixed (#13714) | 4,802        | 14,418: fine                 |

The limit is set by the drain of December 26 at 13:12 UTC (run 51952513389). `20261226024124` models at 233,242 and took 7.4 s, where the files around it took 2.5 to 3.5 s, so it used about 4 s of the 8. The fixed `20261226012415` models at 40,761 and took 4.7 s. Of the 149 self-checks in the last 250 migrations, replayed the same way, the only ones over the limit are the two refused files above and two that the copy's own 50,000-page limit (#14599) already refuses: `20261222195000` and `20261224112851`. This change refuses nothing new among them.

## Not covered

- `20261218212220` and `20261226012415` cannot be replayed against today's schema. Later files replaced the functions they guard, so their own preimage guards refuse. Neither is pinned by a replay.
- The model over-charges a read whose filter keeps a larger share of the copy than of production, and an EXISTS that would find a row early on production. It never charges less than its own counting for the shapes above.
- The shape exists only once this merges: main's capture job writes `column-shape.json` from then on. Until then, and whenever the read fails, the copy keeps the old shape and the load says so.
- The window rehearsal's hot-table plan guard (`rehearse-window-queue.sh` `check-plans`, after `seed-stats`) still plans against empty tables, so the seeded statistics do nothing there (point 1 above). This change does not touch that guard, and it remains an open finding for its owner.
