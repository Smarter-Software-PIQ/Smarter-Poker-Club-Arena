# server/src/engine/aTurnCallAgainstAnAllInIsFinalIsFast.law.test.ts

On real PLO4/PLO5 nodes and the same turn nodes with the bettor all in, `HorseLogic.decide` with `omahaTurnCallAgainstAnAllInIsFinal` on costs less than 3 times off in total (telemetry off and on, `src/testing/relativeCost.ts`). The worst case and the slow tail on the same nodes are `aTurnCallAgainstAnAllInIsFinalHasNoSlowTail`.
