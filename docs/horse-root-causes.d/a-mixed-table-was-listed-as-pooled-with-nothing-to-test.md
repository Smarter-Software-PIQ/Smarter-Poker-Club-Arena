---
group: Process Defects Found On The Way
options: []
kind: process
guards: [aFittedShadeDeclaresWhatItPools.law.test.ts]
---

### Four tables sat on the "never tested" list with nothing in them to test (pooled39, 2026-12-25)

- Symptom: none in play. Clause F of `aFittedShadeDeclaresWhatItPools` listed 27 tables as fitted on Horses and people together and never tested for it. Four of them, read by five ON options (`HorseOmahaDefendPrior`, `HorseOmahaShownDefence`, `HorseOmahaOpeningBluffRangeTables`, `HorseOmahaRiverOpeningRangeTables`), hold no cell with both: the opponent's cells are people's shown hands and actions only, and a second family holds the deciding Horse's own range.
- Why and how: the table registry has five values for whose play a table counts, and `mixed` means "people's and Horses' play in separate parts of one file" (`scripts/ops/horse-measured-tables-lib.mjs`). Clause F read `mixed` as `pooled`. A list that says "untested" about a table with nothing to test cannot shrink by testing, and it hides the mixed tables that do pool (their Horse share is recorded at 0.96 to 0.999).
- Fix: a `mixed` table declares its `parts`, each `people`, `people-answering`, `horses` or `pooled`. Only a table with a pooled part pools two populations. A table with no pooled part names the line of its fit that keeps the two apart (`keptApartBy`), and the law reads that line in the fit. A mixed table that declares nothing is counted as pooled, as before. The four Omaha tables declare their parts and leave the list; the list still only shrinks.
- Guard: law F, test "a mixed table declares its parts, and only a pooled part needs the test": with the parts taken away each of the four is a pooled table with no test again; a pooled part binds it again; a fit line that is not there, or a fit that is gone, fails. With the old rule in the law two of its tests fail.
- The same day, tested in their own keys and recorded refuted against people before their options' grades are read: the re-shove answers (`HorseHoldemTournamentShortStackReshoveOverCalls.data.ts`: a person who opened folds to a re-shove 0.254 +/- 0.043 against the Horses' 0.455, 130 answers by 36 people) and the first answers to an all in (`HorseHoldemTournamentAllInAnswers.data.ts`: under 3 big blinds to add people continue 0.464 +/- 0.070 against 0.905, 112 answers by 38 people). 20 tables remain untested.
