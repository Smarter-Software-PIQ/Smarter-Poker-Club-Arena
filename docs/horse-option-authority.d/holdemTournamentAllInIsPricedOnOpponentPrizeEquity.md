# holdemTournamentAllInIsPricedOnOpponentPrizeEquity: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; off-only under the owner preflop range hold, no lift). Registered by migration `20261210083739_horse_option_register_holdem_tournament_all_in_priced_on_opp`. **Evidence NOT MET**: its one pre-registered grade (2026-12-10, commit `b99fd8cdbdc`) passed flag-off, speed, chip-stage, short-stack and covering-stack bars, and failed the prize-equity bars: only 1 graded change in a regular event (bar n >= 20), and 1 fixed against 3 newly wrong over all 4 graded changes. This file does not authorize switching the option on.

Built 2026-12-10 by PLO lead-17 worker nlh-icm (branch `agent/plo-lead17/nlh-icm`) on the owner's orders of 2026-12-09 11:12 PM Chicago ("make sure you also do a full audit on the no limit tournaments") and 2026-12-10 1:28 AM ("fully build, fix and enhance all of these").

## The Defect It Answers

AUDIT2 (lane worker nlh-phase2, Horse-only tables Dec 1 to 9): at pay-jump stages Horses call jams at about the chip frequency. Last 15% before the money, big blind against a jam, 30.6% called against a Malmuth-Harville reference of 18.1% (n 134); 15 to 40% before the money, opener against a re-jam, 60.9% against 24.7% (n 64); covered big blind on the bubble 26.8% against 8.1% (n 41, factor 1.85); under 10bb a covered big blind 43.6% against 25.2% (n 156). Causes: `icmRisk` measures the risk against the largest stack in the field and adds at most about 2 points; the call against a lone jam and the open jam read chip Nash tables unless `nashPushFoldIcm` (off-only) is on; `payJumpBubbleFactor` is live only within 1.15 times the paid places and returns null in PKO and mystery bounty events.

## What It Does

At a pay jump (in the money, final table, hand for hand, the near-bubble flag, or within 1.4 times the paid places; never a satellite) `opponentPayJumpFactor` (HorseLogic.ts) returns the Malmuth-Harville bubble factor between the Horse and the opponent in the hand (`IcmModel.pairwiseBubbleFactor` on the context's stacks and payouts, both players placed by identity, each at the chips held now), moved toward 1 by the prize share of a bounty event (`payoutWeightOfPools`), memoised for the decision. Readers: the Nash call against a lone jam (against the jammer; a covered bounty hands the call to the all-in call price), the priced all-in call before and after the flop (against the deepest player in the pot, with the covered bounty's chip value in the price), the ante-aware open jam (against the deepest stack behind, the fold valued after one orbit of forced bets: `pairwiseBubbleFactor` `foldCostChips`, default 0), and `icmRisk` (against the deepest player in the hand instead of the field's largest stack). Under 1.05 every reader keeps the price it had.

Receipts: `holdem_tournament_opponent_prize_equity_call_seen`, `holdem_tournament_opponent_prize_equity_jam_seen` (no per-hand rule receipt: an off-only option may not name one, aLaneOptionNamesItsChangesPerHand.law).

## Evidence (one grade, bars written and hashed before the replay)

Lane record `plo-lead16-01BNteGa/nlh-icm/`: `BARS.md` (sha256 `f0dc38d52c15e44cd62de0cc2d988f0f90dc89e28baec9a5ed06e79ab960a0f1`), `job/runs/grade-b99fd8cdbdc/`. Slice later than the one AUDIT2 used: NLH tournament hands from 2026-12-10 05:35Z (AUDIT2's sample ends 05:33Z) to 07:48Z (11:35 PM to 1:48 AM Chicago), 631 hands in 5 tournaments; 1,864 Horse decisions with known cards at pay-jump stages and 1,142 chip-stage control decisions. The context the recorded node lacks (stack vector, stack by player, payout ladder) rebuilt per hand; production switch rows of 2026-12-10 05:18Z; seeds 1, 7, 42.

| bar                                      | result                                                                                                                                                       |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| B1 flag-off                              | repo check (full) EXIT 0, 0 differences of 34,254; build without the option against main on every job node, arms off, nash, ss, bd: 0 of 12,024. PASS        |
| B2 speed                                 | 1,855 nodes that read the factor, median of 6 timings: ON p50 0.50, p95 2.13, max 3.56 ms; added p50 -0.01, p95 0.24, max 1.68 ms; cost law ratio 0.98. PASS |
| B3 prize equity (regular events, graded) | n 1: -0.12% of the pool. All events n 4: -0.21 +/- 0.14%, chips -1.92 +/- 1.17 bb. FAIL (n < 20, mean < 0)                                                   |
| B4 fixed / newly wrong                   | 1 / 3. FAIL                                                                                                                                                  |
| B5 splits                                | every split under n 10: reported, not judged                                                                                                                 |
| B6 direction                             | covered, factor >= 1.3 (n 6): 16.7% -> 16.7% called; covering (n 64): 37.5% -> 40.6%. PASS                                                                   |
| B7 chip stages                           | 0 of 1,142 control decisions changed; 1 change where the factor is under 1.05. PASS                                                                          |
| B8 short first-in under 12bb             | 1 of 41 jams became a fold. PASS                                                                                                                             |
| B9 covering first-in                     | 0 of 81 raises or jams became folds. PASS                                                                                                                    |
| B10 people                               | no graded change with a person: NOT GRADED                                                                                                                   |
| B11 bounty events                        | NOT GRADED (the bounty-replay fix was not in use; 3 of the 4 graded changes are bounty events, replayed with the tournaments-row approximation)              |
| B12 fidelity                             | off reproduces 88.0% of recorded zone decisions. PASS                                                                                                        |

It changed 29 of 1,864 pay-jump decisions: preflop fold to call 7, call to fold 5, fold to raise 4, call to raise 2, raise to fold 1, jam to fold 1, call to jam 1, and 8 postflop checks to bets (the `icmRisk` opponent read). Three of the four graded changes were covering stacks in bounty events that now call because the covered bounty is in the price; the grader's prize value does not count the bounty.

Limits: the slice is two hours at night, 5 events, only 67 Horse decisions facing one all-in opponent with both players' cards known, 3 of them covered; non-blind first-in folds carry no cards and cannot be replayed; the rebuilt context puts players at other tables at their last stack seen in the slice; Horse-vs-Horse only. The evidence does not reach the defect's main cells (covered stacks on the bubble).

## Prior anchor

- Baseline: Malmuth-Harville prize equity on the context's stacks and the event's payouts; a factor of 1 is the chip price of the tables the readers already use.
- Population weight: none fitted.
- Own record: not read by this price.
- No unshown cards: none read; the grade used only cards recorded for the players who put chips in.

## Replay

- Replay: NOT RUN (no audited decision set holds pay-jump tournament all-ins; the lane replay above is 3,006 recorded tournament nodes, option on against off)

## Tests

`server/src/engine/aHoldemTournamentAllInIsPricedOnOpponentPrizeEquity.law.test.ts` (removing the factor from the Nash call fails it: proven), `server/src/engine/aHoldemTournamentAllInIsPricedOnOpponentPrizeEquityIsFast.law.test.ts`.
