# server/src/engine/aHorseBluffIsPricedNeverRolled.law.test.ts

`horseBluffIsPricedNeverRolled` prices the rolled bluff sites instead of drawing them: the bet is made exactly when F P + (1 - F)(eqCalled (P + 2s) - s) beats eq P (a tie checks, F the product of each opponent's measured fold); with the option on a priced node gives one action on every seed of the strategy stream, and off the option never fires.
