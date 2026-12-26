---
group: Process Defects Found On The Way
options: [holdemRiverFacingBetPriorIsPeopleMeasured]
kind: process
guards: [tests/unit/holdemTournamentPeopleOpenAnswerFit.test.ts]
---

### A seat the clock folded stayed in the hand (pooled42, 2026-12-25)

- Symptom: none in play. In the Hold'em hand parser of the audits and fits (`scripts/ops/horse-hand-audit-holdem-lib.mjs`), a player whose clock ran out was still "in the hand" for everybody who acted after him: a pot that was heads-up read as three-handed, and the stack of a player who was away could set the effective stack.
- Why and how: an action marked `forced` is nobody's decision, so the replay skipped it, as it skips a posted blind. A posted blind changes nothing about who is in; a fold does, and a check changes who is checked to. A third of the preflop folds of people in tournaments are the clock's.
- Fix: the replay still records no decision for it, and now takes the seat out (a fold) or marks it checked (a check).
- Reach: five committed tables are fitted through this parser, and the new one beside them. One is behind an option that is on, the river facing-bet prior measured on people. Read with both parsers on hands from Nov 7 to Dec 24: 570 bets by people where there were 564, 36 of 152 river cells change, the largest by 0.027 in the strong share at 23 bets, under 0.01 in cells of 60 or more. The live table is not touched, and it is still reproduced from the repository to the cell: on its original window its fit is asked for the count it was made with (`--clock-seat-stays`), on any later window it is not. The raise-defence people table is refitted here (no reader): 96 of 121 cells change a count, no cell gains or loses its gate, the largest move is 0.007. The all-in 4-bet table comes out the same to the byte. The Omaha parser takes a folded seat out already.
- Guard: `tests/unit/holdemTournamentPeopleOpenAnswerFit.test.ts` plays the same hand with the player's own fold and with the clock's and wants the same opponents left in; it fails on the parser as it was.
- Gap (open): the live river prior carries the old count until its next refit.
