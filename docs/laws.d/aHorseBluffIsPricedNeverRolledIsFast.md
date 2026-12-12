# server/src/engine/aHorseBluffIsPricedNeverRolledIsFast.law.test.ts

`horseBluffIsPricedNeverRolled` (with the three determinism options it implies) keeps the paired relative decision cost on NLH and PLO4 checked-to postflop decisions within `ratio <= 4` (telemetry off and on) via `src/testing/relativeCost.ts`.
