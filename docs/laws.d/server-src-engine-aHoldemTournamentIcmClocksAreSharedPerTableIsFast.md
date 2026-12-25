# server/src/engine/aHoldemTournamentIcmClocksAreSharedPerTableIsFast.law.test.ts

holdemTournamentIcmClocksAreSharedPerTable builds the prize-pressure clocks once per table (not per deciding seat), gives the same answer in any order and cache state, never moves a trial count or the 60-player bluff limit, keeps the grade reference scope out of the engine, and costs at most 0.8 of today.
