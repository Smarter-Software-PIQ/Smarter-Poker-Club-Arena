# server/src/lightning/aFreeSeatIsNotFoldedEarly.law.test.ts

A Lightning fold asked for before the turn is recorded, and its player released, only when somebody still in the hand has put in more than that seat. Otherwise the controller may never ask the seat, and the recorded fold and the settlement disagree.
