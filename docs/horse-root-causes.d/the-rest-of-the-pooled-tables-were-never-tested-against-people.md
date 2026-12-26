---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    server/src/engine/aFittedShadeDeclaresWhatItPools.law.test.ts,
    tests/a-refuted-table-names-every-reader.law.test.ts,
  ]
---

### The rest of the pooled tables were never tested against people (pooled42, 2026-12-25)

- Symptom: none in play; every option on the tables refuted here is off. Eighteen measured tables that hold people and Horses in the same cells had no test that the two play alike, only a line saying so.
- Why and how: each fit counted every player once, which makes a table of about 1,000 Horses and 30 to 80 people a table of Horses. Several fits printed the split in the table's own header (the re-jam range: mean strength place 0.185 for people, 0.055 for Horses) as "reported, not read by the engine", and nothing read the header.
- Measured, definitions written and hashed first: 12 are refuted, 6 cannot be told (each with its reason in `readAndNotSettled`), none is shown alike. Against people, an opener folds to a blind's all in 0.24 of the time where the table's Horses fold 0.56; people's all-in re-raises hold the strongest 7% of hands 0.32 of the time against 0.72; people fold less to raises in every Hold'em family; in PLO4 they fold to an open 0.28 against 0.71 and to a turn bet 0.42 against 0.62.
- Found on the way: a third of the preflop folds recorded for people in tournaments (11,228 of 35,505) are `forced`: the clock ran out or the seat is away. No Horse action is. Most fits count them as decisions. Every test was therefore read twice, with and without them, and a table is refuted only if both readings refute it. The call behind a called all in is the one table the two readings disagree on. The All-In-Or-Fold fit errs the other way: it leaves out the folds a person made in advance, 1,459 of his 2,575 own folds.
- Fix: the 12 are on record as refuted with every option that reads them, so the switch tool holds those options at watch-only (check 11f).
- Guard: the untested list falls from 20 to 6, and each table left says why it cannot be told. `tests/a-refuted-table-names-every-reader.law.test.ts` walks every folder of the engine and counts identifiers, not sentences. It found four readers no record named: the prize price of all ins (reads the opener's measured fold), the all-in 4-bet price and the by-hand-class price (read the size-keyed re-raise table), and the shown-jam record one folder down (writes a record, decides nothing).
- Gap (open): the fits still count forced folds. A fit that is run again should leave them out, or price an away player apart: his seat is public.
