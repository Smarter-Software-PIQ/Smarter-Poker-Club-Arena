# holdemFlopTurnClosingRaiseCallIsPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`). **Evidence NOT MET: not graded yet.** Bars written and
hashed before any option code (lane `plo-lead16-01BNteGa/raisefold24/BARS.md`, sha256
`68ac86ed333d020b6b6bfa9dff0526ca067248b450bb6b8b42d5232bdc489784`). Grade window: hands dealt from 2026-12-23 00:00 Chicago.
This file does not switch anything on.

Built 2026-12-22 by the PLO / NLH strategy lane, lead-24 worker raisefold24, on the owner's orders: 2026-11-17 (verbatim)
"a blanket rule shouldn't be allowed to effect a decision, they must all be done by math, gto, players hand or preceived
range of hands as well as the opponents range of hand, equity, EV etc."; 2026-12-22, to find every mistake Horses made
against people and correct it.

## Off Status

- Off status: booked 2026-12-27. raisefold24/RUN-GRADE.sh (bars raisefold24/BARS.md, hashed before the code): not graded; its window opened 2026-12-23 00:00 Chicago and it needs 30 folds turned into calls, so an earlier run only counts; the last read day is 2027-01-22.

## What It Does

NLH cash (table and Lightning), one board, flop or turn. The Horse made the street's first wager, the only live opponent
raised it once, a call closes the betting, the hand beats 85% of holdings or more, and the decision so far is a fold or a
call. `HorseHoldemClosingRaisePrice.ts`: win share x (pot + call - rake) - call, against zero for a fold. The range is
`HorseHoldemClosingRaiseRange.json`. A decision changes only when the value clears one standard error. It never raises,
applies no equity floor, draws nothing at random and reads nothing about who the raiser is.

Untouched: first bets (`holdemFlopTurnCallReadsTheBettorChangeAware`), a third or later wager of the street, chips behind
after the call, multiway pots, hands below the 85th percentile, the river, tournaments, every other game.

## Prior anchor

- Baseline: people's shown first raises that closed the betting, NLH cash flop and turn, Nov 1 to Dec 22 2026: 58 raises, 30
  players, each player counted once, the largest 12% of the raises. A mucked hand is never used.
- No unshown cards: only hands people showed are used. Check of what that misses, on Horse raisers with every card known: actual minus shown-range win share +0.002 +/- 0.023 (n 238).
  Applied, and its error is part of the margin.
- Pooling tests: hand classes 85th to 100th percentile p 0.37, flop and turn p 0.51 (pooled); below the 85th percentile,
  a third wager and chips behind each p < 0.001 (kept out of scope).
- Population weight: all of it; the range is not moved by anything about the raiser.
- Own record: none is read; every raiser is priced on the same range.

## Evidence

Development data only (in sample, not the grade): 40 Horse folds in the spot, every card known, +107 +/- 21 bb each. 267
calls really made: realised minus priced +0.1 +/- 6.1 bb. Against Horse raisers people's range is on average 0.11 too
generous in win share; the changed folds are still right because break-even is about 0.28.

## Replay

- Replay: NOT RUN (not graded: the grade window opens 2026-12-23 00:00 Chicago; the lane's raisefold24/RUN-GRADE.sh runs it once)

## Tests

`server/src/engine/aHoldemClosingRaiseCallIsPriced.law.test.ts`, `server/src/engine/aFittedShadeDeclaresWhatItPools.law.test.ts`.
Fit: `server/scripts/holdem-closing-raise-fit/` (pull.sql, fit.py).

## Rollback

`node scripts/ops/horse-option-switch.mjs set holdemFlopTurnClosingRaiseCallIsPriced off --rollback --reason <text> --authority <ref> --changed-by <actor>`. Off is the base brain.
