# An open game card follows its game

**Seen.** In the lobby a player taps a must-move game, the card opens, and within a second it closes by itself. The game is still running. The live browser check caught it on PLO6 0.10/0.25 (Post-Deploy E2E 51907551533, shard 2).

**Why.** A must-move game has one row, listed under the id of its front table. The page remembered only that table id. When the front table changes (Main 1 closes and another main takes over), or the row came from the saved copy of the lobby and the fresh one names a new front, the id leaves the list. The rule "a selected row that leaves the list closes the card" then closed a card whose game had not gone anywhere.

**Fix.** The card remembers the game as well as the table. When the front table changes, the card, the address and the highlighted row move to the new one together. A game that has really ended still closes its card, and a standalone table or a tournament is only ever itself.

**Stays fixed.** `tests/unit/clubHomeLightningJoinRoute.test.tsx` renders the lobby, changes the front table under an open card, then ends the game. The live check now follows the game too, and fails if the card lands on a different one.
