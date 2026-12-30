# server/src/engine/anOmahaFacingBetReadsSharedWidthAndPreservesFullHouseCall.law.test.ts

PLO5 facing-bet EV reads the bettor's shared-memory profile (`decisionOpponentKnowledge`) to scale arriving value width and bluff share smoothly without hand-count cliffs or identity branching, and `omahaTurnRiverRaiseNeedsNutsRule` / `omahaPricedTurnRiverRaiseRule` downgrades stripped non-nut full houses (`price <= 0.40`) or committed value (`cat >= 6` vs verified wide aggressor) to a call rather than folding.
