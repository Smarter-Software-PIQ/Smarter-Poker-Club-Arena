# One refused migration held every later one (December 17 to 24, 2026)

Alert `MergedMigrationNotInstalled`, 45 rows from December 17 to 22 (457920 to
462637), read 2026-12-24 from the applier runs' own logs.

| Batch                    | Rows   | What the runs said                                                                                                                                                 | Held behind it                |
| ------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| Dec 17, 23:14Z           | 25     | "7 older migrations are pending" (run 50179047296): more than the five one run could send. The rest reached the 19:00 cutover hold (runs 50180372401, 50184217766) | no slow file; fixed by #14009 |
| Dec 18, 20:14Z           | 4      | `20261218170931` cancelled at its statement timeout (57014, runs 50368609785 and 50368716420)                                                                      | every newer file              |
| Dec 19, 02:14Z           | 6      | `20261218141053` cancelled at its statement timeout (runs 50423567357, 50424872833)                                                                                | every newer file              |
| Dec 22, 11:24Z to 17:24Z | 10     | `20261222061318` cancelled at its statement timeout (runs 51031794014, 51065985360, 51105845854)                                                                   | every newer file              |
| Dec 24 (463598, 463600)  | 2 open | `20261224043100` cancelled at its statement timeout (runs 51592026300, 51592031691)                                                                                | every newer file              |

Each file passed every check before merge, because the copies those checks use
hold no rows.

## What this change refuses

| File             | Why it was slow                                                                                              | Refused by this change |
| ---------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------- |
| `20261218170931` | called a function on every tournament table (1.15 million); the outer `LIMIT 1` never found a row to stop at | yes                    |
| `20261224043100` | repair loop limited to 4.5 s by a clock read only between passes                                             | yes                    |
| `20261218141053` | read every invoice for a correction ledger row                                                               | **no**                 |
| `20261222061318` | a new report function read the clock inside each row filter                                                  | **no**                 |

The last two have no shape that separates them from good files. A rule for the
December 22 shape was tried and dropped: it matched 53 function definitions in
the December files.

## False positives

| Checked                                                 | Refused                                                                                                      |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 1,508 migrations on main since the check began          | 0 (three installed files with a clock-limited loop, and `20261224043100` itself, are named in a closed list) |
| 85 migration files in the 100 newest open pull requests | 0                                                                                                            |
| The four refused files, checker on main                 | 0 of 4                                                                                                       |
| The four refused files, this change                     | 2 of 4                                                                                                       |

## The queue itself

#14009 (`32cd511202`, December 22, 17:52Z) lets one run install a whole
backlog, so a repaired file no longer leaves the rest waiting.
