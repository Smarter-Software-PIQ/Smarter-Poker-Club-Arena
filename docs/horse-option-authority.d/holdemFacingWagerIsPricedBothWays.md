# holdemFacingWagerIsPricedBothWays: Authority For The Live Switch

**Evidence NOT MET for NLH (2026-12-03, build v1, graded once against bars written before the build; failed bars: fold band B4a, audited player B6c, harness B5a/B5b, held-out B8b; B6a not evaluable; no NLH audited set).** The option is two-sided and, where it acts, acts the right way: on 472 replayed people nodes it changed 19 (11 fold to call, 8 call to fold), none into a raise. The calls it removed had lost -6.77 +/- 7.96 bb (n 6), and on shown cards it fixed 4 and made 0 newly wrong. But with the per-bettor error as its band it acts on about 4% of nodes. The four OPEN over-fold cells stay OPEN; against the audited value-honest player it adds turn calls (41 to 46); and on the 3-seat harness a river value-only bettor and a river value-plus-air bettor gain against it (Horses -8.97 +/- 5.40 and -10.32 +/- 5.05 bb/100, call share up). Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`; ships dark, not to be switched on. Built 2026-12-03 by PLO-OWNER lead-14 lane NLH2SIDE (session 013U37bY) from the NLH-CASH audit (items 1 + 2 + 3) on the owner's order of 2026-12-03 2:01 PM Chicago ("find any and all areas of improvement (especially for beating players like Burls: tight aggressive ... who hardly bluff)").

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

## Prior anchor

- Baseline: the break-even bluff share of the wager faced, toCall / (winnable + toCall); every people cell is shrunk to it by 20 pseudo-bets per level, so with no record and no people sample the bettor bluffs exactly at break-even and the call is worth nothing.
- Population weight: people only, never the Horse field: people's river cell weighs K 9.5 pseudo-bets, the turn cell for the flop line K 26.8, people's raises K 4.8 (58 shown or mucked raises by 23 people), each already shrunk to the baseline. The weight is fixed by those K values; it is not reduced further when people sit on the exploitable side of the baseline (that is the read the option exists to price), and the call or fold acts only outside the bettor's own standard error.
- Own record: the bettor's own first bets (or raises) of this line and size are added to the K pseudo-bets, weight n / (n + K), and dominate once n passes K; the 30-day long layer is read when loaded.
- No unshown cards: only shown and showdown-mucked hands are read (a muck is spread over the holdings that lose to the shown winner, a give-up counts as bottom); the only hole cards read are the deciding Horse's own.

## Evidence (every bar, as measured, build v1, graded once)

Bars: lane record `plo-lead7-01TLQer8/l14-nlh2side/BARS.md` (sha256 e18d5176..., B2 addendum 009e0448...), written before the build. Arms: LIVE = live switch rows; ON = LIVE + this option with the bettor's record read 72 h + long layer 30 d (production age weight). Memory-ON replay, the deciding Horse's own cards only, seeds 1/7/42.

| bar                                                                   | result                                                                                                                                                                                                                                   | verdict                |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| B1 flag-off                                                           | see below                                                                                                                                                                                                                                | see below              |
| B2a cost (limit 3, 15 paired rounds)                                  | 2.18 (0.39 ms on / 0.18 ms off per decision)                                                                                                                                                                                             | PASS                   |
| B3 both directions, no raise                                          | people 19 changed (fold to call 11, call to fold 8), audited player 9 (5 / 4); 0 into a raise; receipts on every changed seed                                                                                                            | PASS                   |
| B4a the four OPEN cells close                                         | turn x-prev SR 0.4-0.7 fold .632 to .605, +3.29 +/- 1.24; turn x-prev SR 0.7-1.1 .778 to .778, +6.18 +/- 1.42; river b-prev SR 0.7-1.1 .652 to .652, +18.2 +/- 9.0; river x-prev SR 0.7-1.1 .750 to .750, +7.75 +/- 2.71: all still OPEN | FAIL                   |
| B4b no overshoot / B4c no new OPEN cell / B4d no over-calling created | none                                                                                                                                                                                                                                     | PASS                   |
| B5a value-only bettor (3 and 6 seats, 411+412)                        | river 3 seats: Horses -8.97 +/- 5.40 bb/100 (-1.66 SE), call share .393 to .486; river 6-max -3.73 +/- 4.30, call share .364 to .442; turn 3 seats +3.50 +/- 3.86, turn 6-max +5.58 +/- 3.63 (call share down)                           | FAIL                   |
| B5b pure-bluff-heavy bettor                                           | river value+air 3 seats: bot +0.106 +/- 0.052 bb per deal (Horses -10.32 +/- 5.05); 6-max +0.042 +/- 0.032; turn/river barrel bot 3 seats -0.034 +/- 0.054, 6-max -0.021 +/- 0.056; fold share down in all four                          | FAIL (river value+air) |
| B5c mirrors                                                           | HU +3.88 +/- 2.91; 6-max +2.79 +/- 1.77                                                                                                                                                                                                  | PASS                   |
| B6a audited player, removed calls                                     | n 4 with a recorded call, -5.72 +/- 10.77                                                                                                                                                                                                | NOT EVALUABLE (n < 10) |
| B6b audited player, added calls                                       | n 3 with a recorded call, +9.58 +/- 17.22                                                                                                                                                                                                | reported               |
| B6c fewer calls of his river and turn bets                            | river 24 to 23; turn 41 to 46                                                                                                                                                                                                            | FAIL                   |
| B7 people replay                                                      | removed calls -6.77 +/- 7.96 (n 6) <= 0; added n 1 (-25.5); hindsight fixed 4, newly wrong 0 (15 unjudged)                                                                                                                               | PASS                   |
| B8 held-out (the two most frequent people out)                        | removed calls -3.65 +/- 11.85 (n 4) <= 0 PASS; fold share down in 1 of 4 OPEN cells                                                                                                                                                      | FAIL                   |
| B9 receipts                                                           | per-hand receipt on every changed seed; laws pass                                                                                                                                                                                        | PASS                   |
| B10 guard law                                                         | `aPeopleRecordReaderFacingAWagerIsTwoSided.law.test.ts`, mutation-checked (3 mutations, 1 to 11 tests fail each)                                                                                                                         | PASS                   |
| B11                                                                   | no NLH audited set: NOT MET on that leg                                                                                                                                                                                                  | not evaluable          |

Why it does not close the over-fold cells: against a bettor with no record in the cell the band is the full between-bettor spread of people's cell, so the decision stands; most people's bets in the OPEN cells come from bettors with few shown wagers of that line and size. Why the river value-only card fails: before the bettor's record of value fills, people's river cell (about 40% not top fifth) prices middle hands as calls.

Not graded on real people with the option ON (no watch-only read yet).

## What On Needs (watch-only people bars; no NLH audited set exists)

(w1) at least 30 changed decisions against people in shadow; (w2) shadow call -> fold where the live call was played: realised mean below 0 and newly wrong <= fixed on shown cards; (w3) shadow fold -> call where the bettor was later shown: hindsight right >= wrong; (w4) after ON, no CLOSED NLH cell opens and no cell crosses into over-calling on the receipts board.

## Replay

- Replay: NOT RUN (no NLH audited decision set exists; the lane's memory-ON real-node replays of the audited player's and of people's recorded nodes are recorded under Evidence)

## Rollback

`node scripts/ops/horse-option-switch.mjs set holdemFacingWagerIsPricedBothWays off --rollback`.
