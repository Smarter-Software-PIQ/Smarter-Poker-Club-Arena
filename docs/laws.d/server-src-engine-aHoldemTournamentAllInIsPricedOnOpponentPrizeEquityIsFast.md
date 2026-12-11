# server/src/engine/aHoldemTournamentAllInIsPricedOnOpponentPrizeEquityIsFast.law.test.ts

The opponent prize-equity price (holdemTournamentAllInIsPricedOnOpponentPrizeEquity) computes one pairwise Malmuth-Harville factor per reader at a pay jump, memoised for the decision, in place of the field-wide factor icmRisk already computed. On pay-jump all-in decisions of a 14-left and a 214-left field, the engine's own decide with the option on costs less than 1.5 times the decide with it off, measured with src/testing/relativeCost.ts (paired rounds, never a raw wall-clock bound).
