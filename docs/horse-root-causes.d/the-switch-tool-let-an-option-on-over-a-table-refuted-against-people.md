---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    tests/an-option-on-a-table-refuted-against-people-does-not-act.law.test.ts,
    aFittedShadeDeclaresWhatItPools.law.test.ts,
  ]
---

### The switch tool would let an option act on a table refuted against people (pooled39, 2026-12-25)

- Symptom: none in play. Found by reading the tool the day clause F landed (#14410): `horse-option-switch.mjs preflight <option> on` for any of the eight options that read `HorseHoldemTournamentRaiseDefencePriors.data.ts` (people differ from it in 68 of 110 cells) had no check that knew the table is on record as refuted against people.
- Why and how: clause F wrote the refutation into `docs/horse-fitted-shades.json` (`populationPoolings.refuted`) and held the options off in a law test. A law test runs where tests run: in CI after a commit, and in the tool's check 13, which lays out origin/main and runs the snapshot readers. Check 13 is skipped on a rollback, answers `SNAPSHOT_READERS_NOT_RUN` when the checkout is stale, and names a failing test, not the table or what would open it. The tool's own check for a refuted pooling (11e, 2026-12-23) reads `openRefutations` only: the hand-class poolings. The same defect class as Dec 23 (a record the tool does not read) arrived two days later under a second key.
- Fix: check 11f of `evaluatePreflight` with `resolveRefutedPopulations` (`scripts/ops/horse-option-switch.mjs`). An option reads a refuted table when the refutation names it or when a measured-table record (the frozen registry or a declaration) lists it. `on` and `on_shadow` are refused, a rollback included; `shadow` is allowed with a warning that what it counts against people is void; the one option on over a refutation passes by the reason recorded in `acceptedOn` (the list the law keeps from growing), never by a flag; a record that cannot be read refuses an acting state. No switch was changed.
- Guard: `tests/an-option-on-a-table-refuted-against-people-does-not-act.law.test.ts` (fails on the tool as it was: the resolver did not exist and the preflight took no such input).
- First use: `HorseOmahaRiverWhoContinuesByPotTables.json` (merged the same morning, Horse share 0.99) was tested before its option's grade window opened and moved from the untested list to the refuted one: people fold to a Horse's PLO4 river opening bet as Horses do (0.473 +/- 0.030 against 0.466, 283 answers by 50 people), but a Horse's check returns 0.13 of the pot more against a person than the stored cell (459 checks, 51 people, 5.5 standard errors) and people raise the bet three times as often. Its option is off; the tool now holds it at watch-only whatever its grade says, until the refutation closes or its reason is recorded.
- Gap (open): a table on the frozen untested list (26 now) is not held by the tool: nothing is on record against it. The populations tests are what move a table off that list or onto the refuted one.
