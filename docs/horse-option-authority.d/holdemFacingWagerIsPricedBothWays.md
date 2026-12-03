# holdemFacingWagerIsPricedBothWays: Authority For The Live Switch

**Evidence NOT MET for NLH (2026-12-03, build v1): GRADE PENDING.** The grade against the bars written before the build ($S7/l14-nlh2side/BARS.md, sha256 009e0448...) has not been read yet. Even if every graded bar passes, the status stays NOT MET until the watch-only people bars below pass, because no NLH audited decision set exists. Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`. Built 2026-12-03 by PLO-OWNER lead-14 lane NLH2SIDE (session 013U37bY) from the NLH-CASH audit (item 1 + 2 + 3) on the owner's order of 2026-12-03 2:01 PM Chicago ("find any and all areas of improvement (especially for beating players like Burls: tight aggressive ... who hardly bluff)").

**State: OFF** (release default: no switch row; never switched).

Owner orders it rests on: no blanket rules, every decision from math, ranges, equity, EV and the opponent's own measured record with its uncertainty; the bet's size alone never decides; "the stats need to be used against human players, not horses" (opponent's own record -> people-only population -> equilibrium); zero unshown hole cards.

## The Defect It Answers

Every people-record reader built before it could only turn a FOLD into a call. holdemRiverFacingBetPriorIsPeopleMeasured returns early unless the decision is a fold, and so does holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced. Calls came from the V38 river verdict and the V61/V65 one-pair shades, which never read what this bettor's bets were shown to be. NLH cash, measured by the NLH-CASH audit of 2026-12-03:

- against a value-honest bettor (3,115 hands; shown river bets 95% value, every shown turn/river raise two pair or better), Horses paid off. River calls -7.44 +/- 2.87 bb (n 31), turn calls -9.32 +/- 4.65 (n 55), calls of his raises -81 +/- 33 (n 6). Replayed on today's code they still make 33 of 44 river calls and 40 of 55 turn calls;
- against loose people, Horses over-fold. In a heads-up single-raised pot, on the turn after a checked flop, facing a bet of 0.7-1.1 pot, Horses fold 77% against a 45% break-even (z 4.1, proven after Holm); three more cells are suggestive (z 2.2 to 3.1).

## What It Does

Scope: no-limit hold'em cash, table and Lightning. Never tournaments, Short Deck, fixed limit, bomb pots, all-in-or-fold tables or two boards. Heads-up at the time of the wager (nobody folded on the street), the TURN or the RIVER. The Horse faces either (F) the street's first bet, with nothing of its own in on the street, or (R) a raise of its own first wager of the street. The decision so far, after every live option, is a fold or a call (`HorseLogic.holdemFacingWagerTwoSided`, called after `holdemRiverFacingBetOnPeople`).

The price (`HorseHoldemFacingWagerTwoSided.ts`, `HorseHoldemFacingBetPeoplePrior.holdemFacingBetPrice`; nothing draws from `fastRandom`):

- His holdings are every two-card hand left to him, in six regions by their standing on the current board. The Horse's wins against each region are the exact showdown share on the river and the exact equity over every river card on the turn. No later betting is counted on the turn; the river is re-priced when he bets again.
- His shares come from his own record, then people's measured cell, then equilibrium:
  - River first bet: his shown river first bets of this line and size, against K 9.5 pseudo-bets of people's river cell.
  - Turn first bet: his first turn bets on this flop line and size, with hidden bets counted (a showdown muck is spread over the holdings that lose to the shown winner; a give-up counts as bottom). A checked flop uses the stab record. After a flop wager a new record is used (`holdemBetReadTurnLineOf`). These are weighed against K 26.8 pseudo-bets of people's turn cell for that flop line.
  - Raise: his raises of a heads-up turn/river first bet (`holdemBetReadRaiseOf`), against K 4.8 pseudo-raises of people's raises (`HorseHoldemFacingRaisePeoplePriorTables.json`). That table is people only: 58 shown or mucked raises by 23 people, Oct 20 to Nov 19, `scripts/ops/holdem-people-facing-raise-prior-fit.mjs`.
  - Each people cell is shrunk by 20 pseudo-bets per level down to the anchor. A wager laying `toCall` to win `winnable` bluffs toCall / (winnable + toCall).
- His record is read WITH the long layer (`HorseOwnRecordLongWindow`, 30 days, half-life 30 days) when the worker has loaded one. The long layer exists only when the setting `horse.opponentRecordWindowDays` is above 3, so an ON needs that setting.
- The call's value is equity x (winnable + call) x (1 - rake) - call. Its error is the existing standard error of the not-top share about THIS bettor (his wagers in the cell plus K discounted by people's cell sample).
- CALL when value - error > 0, FOLD when value + error < 0, otherwise the decision stands. It turns calls into folds and folds into calls and never returns a raise or a bet. A multiway pot is not priced: people's NLH facing-bet cells are heads-up, and a multiway call must price the field jointly.

The turn equity uses `holdemTurnFacingWagerRegionEquities`, which is bit-identical to `holdemTurnFacingBetRegionEquities` (the law compares 400 turns). It scores each class of holdings once per river card (ranks, and which card is of the one suit that can make a flush).

Receipts: `holdem_facing_wager_two_sided_call`, `holdem_facing_wager_two_sided_fold` (per hand), `holdem_facing_wager_two_sided_stands`, `holdem_facing_wager_two_sided_own_record_read`, `holdem_facing_wager_two_sided_unpriced`.

Off (absent, false or a truthy non-boolean): nothing here is read; byte-identical.

## Evidence

Grade pending (bars $S7/l14-nlh2side/BARS.md, written before the build).

## What On Needs (watch-only people bars; no NLH audited set exists)

(w1) at least 30 changed decisions against people in shadow; (w2) shadow call -> fold where the live call was played: realised mean below 0 and newly wrong <= fixed on shown cards; (w3) shadow fold -> call where the bettor was later shown: hindsight right >= wrong; (w4) after ON, no CLOSED NLH cell opens and no cell crosses into over-calling on the receipts board.

## Replay

- Replay: NOT RUN (no NLH audited decision set exists; the lane's memory-ON real-node replays of the audited player's and of people's recorded nodes are recorded under Evidence)

## Rollback

`node scripts/ops/horse-option-switch.mjs set holdemFacingWagerIsPricedBothWays off --rollback`.
