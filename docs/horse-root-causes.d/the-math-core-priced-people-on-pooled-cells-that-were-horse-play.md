---
group: Process Defects Found On The Way
options:
  [
    omahaMathCore,
    omahaMathCorePreflop,
    omahaMathCorePlo4Flop,
    omahaMathCorePlo4Turn,
    omahaMathCorePlo4River,
    omahaMathCorePlo5Flop,
    omahaMathCorePlo5Turn,
    omahaMathCorePlo5River,
  ]
kind: process
guards:
  [
    server/src/engine/omahaMathCore/aMathCorePricesOpponentsOnPeopleCells.law.test.ts,
    aFittedShadeDeclaresWhatItPools.law.test.ts,
    OmahaMathCoreIdentityFree.law.test.ts,
  ]
---

### The Omaha math core priced every opponent on pooled cells that were Horse play (sweepH, 2026-12-25)

- Symptom: the default-off Omaha math core (`omahaMathCore` and its street flags, PLO4 / PLO5 cash) read three tables that held every player in one cell: `publicTables.v4-pooled.json` (answers to wagers, wager frequencies, shown non-value shares, preflop frequencies), `preflopTables.v2-pooled.json` (preflop nodes and answers to a raise) and `playbookTexture.v2-pooled.json` (fold by board texture). Its grade of 2026-11-26 stopped on that: about 83% of the rows in those cells were Horses, so the response and range model was anchored on the Horse field.
- Measured, in the tables' own keys, people and Horses apart (PLO4 / PLO5 cash hands with a person seated, 2026-11-01 to 12-11: 9,408 PLO4 and 20,831 PLO5 hands, 57 people, 629 Horses; definitions written and hashed before any number, lane record sweep41/H/DEFS-POP.md 275cdac2; each person one unit of the error; Horses weighted to the people's mix of cells). PLO4: fold to a postflop wager 0.412 +/- 0.018 (n 5,534, 47 people) v 0.532 +/- 0.007, 6.1 standard errors, both halves of the window; a pot-size bet heads-up is folded to 0.44 / 0.49 / 0.66 of the time on the flop / turn / river by people and 0.70 / 0.74 / 0.82 by Horses, while small bets are answered alike. Wagering with no wager yet: heads-up stab 0.31 v 0.57 on the flop and 0.40 v 0.65 on the turn, probe 0.32 v 0.70, donk 0.14 v 0.005. Preflop fold 0.288 +/- 0.041 (n 10,555, 50 people) v 0.671, 9.4 standard errors; fold to a preflop raise 0.300 +/- 0.044 v 0.661. Preflop raise share (0.171 v 0.149) and re-raise share (0.090 v 0.058) are alike within error. Shown non-value share 0.265 +/- 0.038 v 0.212: too few shown hands to say. PLO5: every section differs overall (fold to a wager 0.415 v 0.541, preflop fold 0.140 v 0.513), but one person gave 77% to 85% of the people's rows, so PLO5 has two measured cells only (answers to a heads-up flop stab, which that person rarely faces).
- Why and how: lane CORE-POOLED (2026-11-20) answered the owner's order "the same math against every player" by pooling every player's rows into each cell. Identity-free reading is right (the engine must not know who is a person); pooling the FIT is what was wrong, because a fit over a field that is four parts in five Horses returns the Horses' own play, and a table read against people must be measured on people. The prior-anchor build of 2026-11-26 moved the postflop fold to the indifference point but left the range construction (wager frequency, shown non-value share, preflop bands), the preflop answers and the texture ratio on the pooled cells.
- Fix (root, in the fit and in what the core loads): `server/scripts/omaha-math-core-people-fit.ts` counts a decision into a cell only when the acting seat is a person and writes `omahaMathCore/peopleTables.v1.json`: the core's own keys, PLO4 and PLO5 apart, a cell only when it is measured (40 or more opportunities, 8 or more people, nobody over a third): 183 cells, all but two PLO4. The Horses' decisions at the same keys go to `docs/horse-measured-table-records/omaha-math-core-horses.v1.json`, which no engine module loads. `OmahaMathCoreTables.ts`, `OmahaMathCorePreflop.ts` and `OmahaMathCorePlaybookTexture.ts` read the people cells for every opponent with no label; `OmahaMathCoreWire.ts` and `OmahaMathCore.ts` take the people cell as each responder's fold prior, shrunk n / (n + 20) toward his own lifetime folds as before. The hero's blockers are exact card removal and still move the fold, the people cell's or the reference's. Where no people cell is measured the core prices on the equilibrium reference already in `HorseEquilibriumAnchor.ts` (indifference fold, break-even non-value share, reference frequencies). The three pooled files are loaded by no module (they stay on disk with records that name no reader: the table registry of 2026-12-20 is sealed by path). Every option of the package is off, so no live decision changes.
- Guard: `aMathCorePricesOpponentsOnPeopleCells.law.test.ts`: no core source loads a pooled opponent table; every cell of the people table is a measured people cell of one game; the fit never lets a Horse's decision move a people cell (600 Horse folds beside 60 answers by people leave the cell at the people's 0.25); a measured cell is the prior and without one the prior is the indifference point; a cell under the floor is never read. Four of its five tests fail on the old code (run 2026-12-25; the third is of the new fit alone). The fit is registered (`omaha-math-core-people`, reproduced 329 of 329 cells) and the table is declared `whose: people`.
- Gap (open): `preflopRealization.v2-pooled.json` (a Horse's own realized share against every opponent, read with `omahaMathCorePreflop`) is not tested against people: it needs the Horse's exact flop equity, and stays on the untested list. Two fits inside source files pool every player too and are in no table registry: the check-raise cell (`OmahaMathCoreCheckRaise.ts`) and the trap rates (`OmahaMathCoreTrapRate.ts`), both read by the range tracker; the pinned flop realization factors are measured on the Horses' own hands against every opponent. Each needs the same test in its own keys.
- Gap (open): the opponent's own record takes over the people prior only for folds to a first wager and continuation-bet raises. His own wager frequency and preflop frequencies are in the lifetime profile and are not yet read by the core's range construction.
- Gap (open): PLO5 has two measured people cells. A fit that counts each person once (the mean of per-person shares) would not be owned by one account; it needs its own definitions before any number.
