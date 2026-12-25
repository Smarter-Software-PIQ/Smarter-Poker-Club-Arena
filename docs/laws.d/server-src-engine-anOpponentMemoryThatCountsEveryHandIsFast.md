# server/src/engine/anOpponentMemoryThatCountsEveryHandIsFast.law.test.ts

A decision with `opponentMemoryCountsEveryHand` on costs at most 1.10 times the same decision off (3 times with telemetry on, where a decision that used such a hand is made again for its receipt). Measured until both sides' fastest rounds have stopped improving (`relativeCost.ts` `settle`); a measurement that has not settled at its cap fails; and the same decisions with a fifth more real work on the option's side must read above 1.10.
