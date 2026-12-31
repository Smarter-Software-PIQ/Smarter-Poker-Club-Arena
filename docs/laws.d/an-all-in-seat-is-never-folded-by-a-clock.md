# server/src/engine/AnAllInSeatIsNeverFoldedByAClock.law.test.ts

A player who is all in has no fold left to make. A Crazy Pineapple discard clock that runs out throws one card for them (the live worker's choice, or the last card after a bounded wait) and leaves the hand live to showdown. No other live door may fold an all-in seat, and `is_folded` is set only in the two places in HandController that refuse one.
