# omahaPeoplePriorTurnCallIsPricedOverTwoStreets: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`). **Evidence NOT MET: not graded yet.** Bars written and
hashed before any option code and before any window hand (lane `plo-lead16-01BNteGa/plo28/item3/BARS.md`, sha256
`def49a948cf476f1e4abfd741bef08250d844f1503fcdcf9f7b75844e407785b`). Grade window: hands dealt from 2026-12-25 00:00
Chicago. This file does not switch anything on.

Built 2026-12-24 by the PLO / NLH strategy lane, lead-25 worker plo28, on the owner's orders: 2026-11-17 (verbatim)
"there should not be any blanket rules ... they must all be done by math, gto, players hand or preceived range of hands as
well as the opponents range of hand, equity, EV etc."; 2026-12-22 (verbatim) "HE HAS SAID THAT TO ME AND I'VE TOLD YOU THAT
WAS A LEAK BEFORE" (a leak measured against one kind of play is never parked for size); and the lead's ruling of
2026-12-24: the turn cell of the people-measured share is fixed, not parked, and not by taking the turn away.

- Off status: booked 2027-01-03. plo28/item3/RUN-GRADE.sh (bars plo28/item3/BARS.md, hashed before the code): not graded; its window opens 2026-12-25 00:00 Chicago; 30 removed live calls are needed, else a later day, the last 2027-01-17.

## The Defect It Answers

`omahaFacingBetPriorIsPeopleMeasured` (ON) turns heads-up turn folds into calls on the people-measured share and prices
the call with one flat realization factor. The calls it adds have a river bet to face that the flat factor does not ask
the hand about. Root cause: `docs/horse-root-causes.d/a-turn-call-the-people-share-added-was-priced-on-one-street.md`.

## What It Does

PLO4/PLO5 cash (tables and Lightning), one board, high only; heads-up; the TURN; a call that leaves chips behind (not
final); the parent option on. In `omahaFacingBetEvCount` (HorseLogic), right after the verdict on the people-measured
share:

- It acts only where that verdict is a CALL and the verdict on the reads before the share is a FOLD (the decision the
  parent's note `omaha_people_prior_changed` names).
- The same share is priced once more with the turn call's realization read river by river from the hand's own exact
  counts (`HorseOmahaRunoutRealization.ts`, its constants as they stand on main): on a river where the hand cannot call
  a river bet against his value region, its wins against that region are not realized, and its wins against his other
  holdings only at the check-down share.
- Still a call: the call stands (`omaha_people_prior_turn_call_two_street_kept`). Not a call: the fold of the reads
  before the share stands (`omaha_people_prior_turn_call_two_street_refused`, the per-hand receipt).

Call to fold only. Untouched: the river, a final call, a call the earlier reads already make, raises, a pot with a
caller, an all-in player or a player still to act, the line-split turn cell, PLO6, hold'em, tournaments. No card of
another seat, no person/Horse input, no account, no name, no random draw, no new constant.

## Prior anchor

- Baseline: the verdict on the reads before the people-measured share (the engine's own answer with the parent off).
  A refused call returns exactly to it.
- Population weight: none of its own. It reads the parent's share as the parent computed it.
- Own record: none of its own; the parent's read of the bettor's shown bets is inside the share it prices.
- No unshown cards: the deciding Horse's own cards, the board and the public state only.

## Evidence

Development data only (in sample, not the grade). Live record of the parent, hands with a person, Dec 14-24 2026:

- The parent's 34 added turn calls realised -37.2 +/- 10.2 bb each from the call on; with all-in luck removed -29.5 +/-
  10.6 (halves -15.9 +/- 11.3 and -43.1 +/- 17.8; bettor a person -34.7 +/- 17.5, n 14; a Horse -25.8 +/- 13.6, n 20). On
  the 26 with every card known the call itself is +4.2 +/- 8.9 at plain equity (equity .342, price .303). 14 of the 34
  folded the river. Its 43 added river calls realised +41.2 +/- 25.2. River-card luck is NOT removed from these figures.
- This option on real turn decisions through the engine's own decide (memory off, hands to Dec 22, 115 decisions): the
  share adds 61 calls; the two-street price refuses 23 and keeps 38. Refused, on known cards (n 20): equity .235 against
  a price of .294, -7.8 +/- 5.9 bb at plain equity and -12.6 +/- 5.3 at a realised share of 0.8. Kept (n 29 known):
  equity .327 against .317, +4.5 +/- 6.0 and -1.8 +/- 4.3.
- It does NOT explain the whole realised loss: the kept calls realised -27.8 +/- 13.5 (n 38) and the refused -28.0 +/-
  27.1 (n 23) in these hands, and calls the earlier reads make alone realised -16.5 +/- 26.9 (n 38) at equity .473. The
  realised figures of this sample do not separate the classes; the known-card price does.
- Not passive: the window in which the parent was off (Dec 8 7:34 PM to Dec 10 5:33 PM Chicago), 213 turn bets of the
  most frequent PLO5 bettor faced heads-up, replayed with memory off: parent off folds 69% (66% really folded), parent
  on 54%, parent on with this option 57%; his break-even is about 45%. Against Horse bettors 42% / 36% / 37%.

## Replay

- Replay: NOT RUN (not graded: the grade window opens 2026-12-25 00:00 Chicago; the lane's plo28/item3 job reads it once)

## Tests

`server/src/engine/aTurnCallThePeopleShareAddsIsPricedOverTwoStreets.law.test.ts`,
`server/src/engine/aPeoplePriorTurnCallTwoStreetPriceIsFast.law.test.ts`.

## Watch And Rollback

- Any receipt of the option outside a PLO4/PLO5 cash heads-up turn decision, any fold-to-call change, any change with the
  parent off, or the Horses' fold rate to people's heads-up turn bets rising more than 5 points: roll back.
- `node scripts/ops/horse-option-switch.mjs set omahaPeoplePriorTurnCallIsPricedOverTwoStreets off --rollback --reason <text> --authority <ref> --changed-by <actor>`. Off is the parent's own price.
