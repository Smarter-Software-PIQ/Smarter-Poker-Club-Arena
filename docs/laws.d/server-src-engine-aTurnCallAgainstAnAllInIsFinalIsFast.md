# server/src/engine/aTurnCallAgainstAnAllInIsFinalIsFast.law.test.ts

On real PLO4/PLO5 nodes and the same turn nodes with the bettor all in, `HorseLogic.decide` with `omahaTurnCallAgainstAnAllInIsFinal` on costs less than 3 times off in total (telemetry off and on, `src/testing/relativeCost.ts`), no decision costs more than 3 times off plus 5 ms (best of 3), and the p99 of the on times is at most 3 times the p99 of the off times.
