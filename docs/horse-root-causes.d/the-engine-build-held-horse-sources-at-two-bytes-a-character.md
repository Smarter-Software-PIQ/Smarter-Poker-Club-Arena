---
group: Tooling
options: []
kind: process
guards: [server/src/engine/aRuntimeSourceImportsOnlyEmittedJson.law.test.ts]
---

### The engine build ran out of its heap ceiling because Horse sources were held at two bytes a character (sweepH, 2026-12-25)

- Symptom: `Engine Build Resource Containment` failed on the horse tools bundle (#14475): the engine emit did not finish inside its fixed 1,024 MiB ceiling. Nothing was slow or wrong at run time; the image could not have been checked for release.
- Why: main itself was already at the edge. Measured with Node 22.23.3 on the Mac, the smallest heap the emit finishes in: main d4c3e58428c needs over 1,016 and at most 1,020 MiB, the bundle 1,021 to 1,022. The hosted runner needs a few MiB more.
- How: V8 keeps a source text at one byte a character until the file holds one character outside Latin-1, and then at two for the whole file. 438 of the program's files did, 20.4 of its 34.9 million characters, nearly all of it box-drawing rules and long dashes in comments. `HorseDataLedger.ts` cost a second megabyte for 18 such lines.
- Fix: the comments of `HorseDataLedger.ts`, `HorseMind.ts`, `HorseEval.ts`, `HorsePreflop.ts` and `benchmark/HorseLeague.ts` keep to Latin-1 (one note string lost a curly apostrophe). Six modules that only scripts or tests read left the runtime build (`tsconfig.runtime.json` and `server/.dockerignore`): five replay helpers and `opponentHud/ShownJamBackfill.ts`. The emitted engine is byte for byte the same but for those six files and the apostrophe. The emit now finishes at 1,018 MiB. The ceiling was not raised.
- Guard: `scripts/ci/engine-emit-heap-headroom.mjs` (hosted, on every engine change) is what caught it and stays as it was; `aRuntimeSourceImportsOnlyEmittedJson.law.test.ts` holds what the runtime build may import and that the two exclusion lists agree; `aHashedPolicySourceShipsInTheEngineImage.law.test.ts` refuses to leave out a hashed policy source (it stopped a seventh file here).
- Gap (open): main is still within a few MiB of the ceiling, so the next engine change of this size fails the same way. The largest cuts left are of the same kind: `HorseLogic.ts` (2.7 million characters, 436 comment lines, measured at about 3 MiB; left out here because every lane edits that file), `GameServer.ts`, `ServerTableEngineBase.ts` and `TournamentManagerBase.ts`.
