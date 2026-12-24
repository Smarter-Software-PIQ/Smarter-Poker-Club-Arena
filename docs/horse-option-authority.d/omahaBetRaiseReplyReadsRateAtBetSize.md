# omahaBetRaiseReplyReadsRateAtBetSize: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`). **Evidence NOT MET: not graded yet.** Bars written and
hashed before any option code (lane `plo-lead16-01BNteGa/smallbet27/BARS.md`, with four amendments hashed before the grade window opened; sha256 of BARS.md
`bead5c56c7c3626b0640dec2423315e46fd23a59993549f29d409a4a3d9bd194`). Grade window: hands dealt from the first 00:00 Chicago
after the pin (lane `smallbet27/job/WINDOW`). This file does not switch anything on.

Built 2026-12-23 by the PLO / NLH strategy lane, lead-25 worker smallbet27, on the owner's orders: 2026-11-17 (verbatim)
"there should not be any blanket rules ... they must all be done by math, gto, players hand or preceived range of hands as
well as the opponents range of hand, equity, EV etc."; 2026-12-23 (verbatim) "new players on plo are winning too often and
too fast... chrismorgan21. you need to fix this and not allow this to happen". It is the successor of
`omahaSmallBetRaiseReplyReadsRaiseRate` (OFF, never graded; no hand of its window was read) and takes its place when on.

## The Defect It Answers

The first option read the raiser's rate behind a step at 40% of the pot (hand 102e3069 was a bet of exactly 40%) and weighed
the population rate as 254 to 400 faced bets, a weight fitted on Horses. Root cause:
`docs/horse-root-causes.d/a-raise-rate-was-read-behind-a-size-step-and-a-heavy-weight.md`.

## What It Does

PLO4/PLO5 cash (tables and Lightning), one board, high only, no bomb pot, pot limit; heads-up; the FLOP only; the
Horse made the street's first wager under 75% of the pot; the other player raised once; the call does not commit the whole
stack; every rule's answer is a fold. `HorseOmahaBetRaiseReplyAtSize.ts`, `HorseOmahaSmallBetRaiseReply.ts`:

- rate(x) = (1 - w) x small-cell rate + w x middle-cell rate (decision HUD `f.rBet.s`, `f.rBet.m`); w goes in a straight
  line from 0 at the small cell's mean bet to 1 at the middle cell's (.285 / .503).
- Each cell is shrunk to its population rate with weight 30. The population rate is blended with the
  same w. The errors add in squares and the rate is read one standard error low.
- Stand down: no packet, no row, no faced bet in the cells the size reads, or a rate not above the population's.
- Otherwise the first option's own formula and price: q = 1 - (1 - q_base) x population / narrow, the street's exact
  facing-bet verdict, out of position below in position.
- What the record adds carries the call: the price at his rate, less what the same price finds at the population rate, must
  beat the margin. Fold to call only.

Untouched: the TURN (it stands down there and returns the decision given; a law holds that), the river, first wagers of 75% of the pot or more (no evidence there), multiway pots, PLO6, hold'em, tournaments,
bomb pots, and every raiser whose record is not above the population rate. No person/Horse input, no account, no name.

## Prior anchor

- Baseline: the population rate of each cell (`opponent_hud_profiles` row `*`, by stake band) and the street verdict's own
  non-value share for a raise. At the population rate the price is the price the rules already used.
- Population weight: k / (n + k) with k 30. Beta-binomial fit on people, small cell, records of
  Dec 23 2026: 30 (95% 16-70, 114 people, 4,622 faced bets; halves 26 / 45). Middle cell, same fit: 35 (18-80).
- Own record: the raiser's blended lifetime and recent counts of the two cells, read one standard error low.
- No unshown cards: the option reads the public state, the decision HUD packet and the deciding Horse's own cards.

## Evidence

Development data only (in sample, not the grade): PLO4/PLO5 cash, heads-up, flop first wagers under 75% of the pot. Real calls
of such raises realise less than their equity in the pot (0.098 of the final pot, n 570); every figure in bb below has that
taken off. A person's shown hand is moved to another board by its strength, never by its cards.

- Folds to raisers whose cards are known: 4 of 806 change (0.5%).
- A raiser at exactly the population rate, his record dealt by luck over 20, 80 and 300 faced bets: 0.03%, 0.15% and 0.15% of
  folds change (n 849).
- The benefit rests on ONE player: +15.4 +/- 4.1 bb a changed fold for bets under 40% (n 30, 51 shown hands), +19.5 +/- 11.0 for
  40-46% (n 8). By the lane's fourth bars amendment (hashed 2026-12-23, before the window opened) the grade asks two
  things of that: without the largest contributor the changed decisions must not lose (not below 0 by more than one
  standard error; under 10 such changes it is reported, not judged), and his own changed folds must be positive in
  both halves of the window by time. The grade is ready at 30 changed decisions against people.
- The turn was built, measured and taken out before any grade: -8.2 +/- 2.7 bb a changed fold (n 44).
- Faced bets of each size before 10% / 25% / 50% of the folds a raiser can ever change have changed, first option then this one:
  raises 30% of every size 35 / 45 / 300 then 15 / 25 / 40; 17% of every size 105 / 105 / 140 then 50 / 75 / 165; 17% of small bets and 10.7% of
  middle ones (the one frequent raiser) 105 / 105 / 140 then 105 / 155 / 300. A raiser only a few points above the population, on small bets
  alone, is not read sooner than before: this option also asks that the record, not the price alone, carries the call.

## Replay

- Replay: NOT RUN (not graded: the grade window opens at the first 00:00 Chicago after the pin; the lane's smallbet27/RUN-GRADE.sh runs it once)

## Tests

`server/src/engine/aRaisedBetFoldReadsTheRateAtTheBetsOwnSize.law.test.ts`,
`server/src/engine/aBetRaiseReplyAtSizeIsFast.law.test.ts`.

## Watch And Rollback

- Any receipt of the option outside PLO4/PLO5 cash heads-up flop (a turn receipt included), any raise, whole-stack call or call to fold change,
  any change against a raiser whose record is not above the population rate: roll back.
- `node scripts/ops/horse-option-switch.mjs set omahaBetRaiseReplyReadsRateAtBetSize off --rollback --reason <text> --authority <ref> --changed-by <actor>`. Off is the base brain.

## Off Status

- Off status: booked 2027-01-07. The first count of its window (smallbet27/RUN-GRADE.sh, hands dealt from 2026-12-24): the one grade runs when the window holds the 30 changed decisions its amended bars ask for, and not before.
