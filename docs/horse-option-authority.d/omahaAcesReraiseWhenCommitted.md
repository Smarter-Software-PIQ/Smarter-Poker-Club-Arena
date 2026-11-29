# omahaAcesReraiseWhenCommitted: authority for the live switch

Built 2026-11-29 by PLO-OWNER lead-11 lane ACES on the owner's order of 2026-11-28 6:50 PM Chicago. **Evidence NOT MET** until the grades below are read by the lead (GRADES section). Default off (read `=== true`), switchable live, PLO4/PLO5 cash only (table and Lightning), preflop only. This file does not authorize switching it on: switches are made only by the lead through the delivery path.

**State: OFF** (release default: no switch row; never switched).

## The owner's order it follows

- 2026-11-28 6:50 PM Chicago: "if horses can get there entire stack in pre flop with aces they should be, I've seen them just calling 3 bets (even in position) instead of getting it all in pre." In and out of position; PLO4, PLO5 and No Limit Hold'em cash.
- No blanket rules: the change is priced on this hand's pot, stacks and the raise the engine offers (the commit price below), not on a size or a class bar.
- No rule keyed on person-versus-Horse identity or a named player; no unshown card.

## What was measured (public data only)

A Horse's hole cards were read only where it showed them at showdown (hand_history.showdown, mucked = false). Cash, 14 days, 2026-11-15 19:30Z to 2026-11-29 19:30Z, PLO4 / PLO5 (two or more aces) and NLH (exactly AA), every such Horse decision facing a 3-bet or more with a raise legal and somebody live with chips behind (2,490 decisions). Zones by the pot-size re-raise: JAM = it puts the effective stack all in; COMMIT = the chips left after it is called are at most the pot then; DEEP = neither.

| Game | Zone   | n   | Called        | Re-raised |
| ---- | ------ | --- | ------------- | --------- |
| PLO4 | JAM    | 251 | 67.3% +/- 3.0 | 82        |
| PLO4 | COMMIT | 321 | 22.7% +/- 2.3 | 248       |
| PLO4 | DEEP   | 397 | 40.6% +/- 2.5 | 236       |
| PLO5 | JAM    | 259 | 61.0% +/- 3.0 | 101       |
| PLO5 | COMMIT | 417 | 24.0% +/- 2.1 | 317       |
| PLO5 | DEEP   | 490 | 34.7% +/- 2.2 | 320       |
| NLH  | all    | 355 | 0 calls       | 355       |

Facing a 4-bet or more in the JAM zone: PLO4 75.7% +/- 4.0 in position (n 115), 75.6% +/- 4.6 out of position (n 86); PLO5 71.8% +/- 4.0 (n 124) and 58.4% +/- 4.6 (n 113). Shown hands only: a call that folded later and a re-raise that won preflop are both missing, so the direction of that bias is unknown. Lane folder: /Volumes/SmarterWork/agent-work/shared-capacity/plo-lead7-01TLQer8/l11-aces (BUILD.md, m/agg.txt).

Where the call comes from: the V38 preflop all-in price (receipt `v38_preflop_allin_price`) jams only to isolate another live player (`canIsoJam38`), so heads-up it calls however few chips stay behind. `omahaAcesReraiseIsMeasured` (OFF) covers only a 3-bet at 250 bb or less, never a 4-bet or more.

NLH: no Horse call with AA facing a 3-bet or more was found, so no NLH option is built.

## What it does

`server/src/engine/HorseOmahaAcesCommittedReraise.ts`, at the wager_rules node right after `omahaAcesReraiseMeasuredRule`. The node's final answer is a CALL of a pair of aces facing two or more raises, a raise is legal and somebody live has chips behind. R = the pot-size re-raise = max(minimum raise, min(the engine's maximum raise, the pot raise, the effective stack)). P2 = the pot after R is called; B = the effective chips left behind then. Where B <= P2 the call becomes the raise to R (the all-in when R is the Horse's whole stack). Otherwise the call stands. Only a call is changed. A decision `omahaPreflopJamFacingReraiseIsPriced` priced stands (one owner per cell).

Receipt: `omaha_aces_committed_reraise` (noteFire and the decision rule receipt, before call, after raise).

## Prior anchor

None is needed: the rule reads no opponent statistic. The threshold is the price of the shove that would follow: B / (P2 + 2B) <= 1/3 exactly when B <= P2. The aces' equity against the hands people show after re-raising preflop (OMAHA_RAISE_RANGE_COMPOSITION, people-only shown 3-bet / 4-bet / 5-bet ranges) was measured on every shown Horse aces hand of the JAM and COMMIT nodes: minimum 0.470, 5th percentile 0.536, none below 1/3 (lane BUILD.md, B5). So after such a re-raise the aces never fold to the shove: the re-raise commits the stack.

## Grades

GRADES-PLACEHOLDER

## Tests

`server/src/engine/anOmahaAcesReraiseWhenCommitted.law.test.ts`: the commit price, the cells (cold 3-bet at 100 bb and 200 bb, the opener in and out of position, a 4-bet whole-stack all-in, a deep Horse against a 400-chip opponent), only a call of aces with a legal raise and someone to answer, the three-way-priced call kept, PLO6 / PLO8 / hold'em / tournaments untouched, a seeded census through HorseLogic.decide (changed decisions pass the response validator; every other decision byte-identical with the same random draws), and the relative-cost law.

## Evidence rows

- Mechanism, scope, receipts, tests: MET (law test).
- Option unset or false byte-identical: see the flag-off row in Grades.
- Value: see Grades. Live reach: NOT MET (never switched).

## Rollback

`fn_ca_horse_option_switch_set('omahaAcesReraiseWhenCommitted', 'off', ...)` through the delivery path: the call stands again.

## Replay

- Replay: NOT RUN (the audited-decision scorer's sets hold no judged decision of a call of aces facing a 3-bet or more in the commit zone; the option was graded on a memory-on real-node replay of the 2,488 measured public decisions and on the lane harness, see Grades)
