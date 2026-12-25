# A dealt opponent who sat out was left out of a decision's opponent count: fixed at the reader, counted from now on (2026-12-25)

PLO lead-26 worker memfix34. No Horse decision changes in this change.

## What was reported

The daily by-game read of a Horse's opponent memory said ACT for PLO5 cash on the boot of Dec 24 10:00:37 PM to Dec 25 4:00:37 AM Central: 14 of 885 decisions stored no opponent count (`or`).

## What was found

All 14 are one Horse in four heads-up hands against a seat that had been blinded off: sat out, still dealt in, checked and folded by the engine. The two readers of the count skipped every seat flagged as sitting out, so heads-up the list was empty and the record stored nothing. At fuller tables the seat was silently missing: 736 of the boot's 137,081 decisions with a platform count, 710 of them in Hold'em tournaments. The defect is as old as the field (60 decisions with no count between Dec 21 and Dec 24, in Hold'em, PLO4 and PLO6).

## What changed

- `server/src/engine/horseDecision/countedOpponentSeats.ts` (new): the one rule for who a decision record counts. A dealt seat that has not folded is counted, whatever its sit-out flag.
- `opponentRecordSizes.ts`, `observerReads.ts` (`heldRecords`): both go through it.
- `opponentMemoryContinuity.ts`, `workerRuntime.ts`: the runtime invariant returns and the worker counts `observer_memory_no_count` (a dealt, unfolded opponent missing from the counts; must stay 0).
- `scripts/ops/horse-opponent-memory-by-game.mjs`: G3 is zero tolerance; new G7 (a live seat with a platform record missing from the count), zero tolerance; both judged in every game, a game under `--min` included.
- Law `aDealtOpponentIsAlwaysCounted` (every game and format on its own, PLO6 included).

Root cause: `docs/horse-root-causes.d/a-dealt-opponent-who-sat-out-was-left-out-of-the-count.md`.
