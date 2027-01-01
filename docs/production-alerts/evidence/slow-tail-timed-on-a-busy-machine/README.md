# A timing test turned main red (alert 466661)

`aTurnCallAgainstAnAllInIsFinalHasNoSlowTail` failed twice on December 31, naming a different decision each time:

| run         | what it stopped                               | reading                                 |
| ----------- | --------------------------------------------- | --------------------------------------- |
| 53010695035 | release check of engine `0ed11c361`           | decision 786: 28.36 ms on, 6.90 ms off  |
| 53012296467 | the scheduled full check of main, `7eb0aede8` | decision 1153: 35.52 ms on, 8.23 ms off |

## Cause

1. #15436 (12:12Z) split one cost law in two. The half with the call to the shared timing helper moved to the other file. `timingLaws.ts` recognises a timing test by that call, so this half joined the parallel run and shared its machine with other tests.
2. It took its three readings of a decision back to back on the wall clock, so one stall covered all three. The same pattern was repaired in `theFacingBetTablesPerPlayerAreFast` on December 11.

## Measured here, 16 cores, nothing else running

| version                              | median on/off | p99 on   | p99 off  |
| ------------------------------------ | ------------- | -------- | -------- |
| before                               | 1.02          | 15.37 ms | 12.55 ms |
| shared helper as the sibling uses it | 0.54          | 13.28 ms | 23.33 ms |
| this change                          | 1.02          | 13.64 ms | 12.79 ms |

The middle row was not used. The second decision on a hand reuses work from the first, so always timing "on" second halves its cost and makes the limit easier to pass. This version runs one untimed decision before each pair.

**Not checked:** whether `theFacingBetTablesPerPlayerAreFast` and the other users of `measureTailCost` read low for the same reason.
