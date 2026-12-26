---
group: Process Defects Found On The Way
options: []
kind: process
guards: [tests/a-refuted-table-names-every-reader.law.test.ts]
---

### A refuted table had readers its record did not name (pooled39, 2026-12-25)

- Symptom: none in play; both options are off. Found reading the two options whose grades are booked for Dec 28 and 29. `holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls` reads the jam range by role (`HorseHoldemTournamentJamByRole.data.ts`, on record as refuted against people: 37% premium hands stored, 19% in people's re-jams) and the record named one reader, the knockout option. `satelliteShortStackAllInIsPricedOnSeatProbability` reads the re-shove answer cells (`HorseHoldemTournamentShortStackReshoveOverCalls.data.ts`) and that table's record named only the re-shove option.
- Why and how: a table's readers were listed from the modules that import the table file. Both missed readers import a FUNCTION of the module that owns the table (`jamByRoleRead` / `jamByRoleRange` of the exact-head module; `ocFirstFold` / `ocOverCall` of the re-shove module, called inside `HorseLogic.ts` for the satellite price). A search for the table's importers finds neither. The switch tool and law F hold exactly the options a record names, so an option the record forgot could have been switched on over a refuted table with every check green.
- Fix: the two options are named (the jam table's record and refutation; the re-shove table's record and refutation). Each refuted table now carries `readers`: the functions it is read through and every engine module that uses one, with the options each reads it for.
- Guard: `tests/a-refuted-table-names-every-reader.law.test.ts` finds every engine module that uses one of the named functions and fails on one that is not named, on a named module that does not read it, on an option the refutation does not hold and on a held option no module reads it for. It fails on the records as they were.
- Gap (open): the raise-defence priors are read by three modules through many functions and are on a list of one that may only shrink (`READERS_NOT_TRACED`); its eight options are named by hand. The functions a table is read through are themselves named by hand: a new exported function that reads a refuted table and is not added to `symbols` is not seen.
