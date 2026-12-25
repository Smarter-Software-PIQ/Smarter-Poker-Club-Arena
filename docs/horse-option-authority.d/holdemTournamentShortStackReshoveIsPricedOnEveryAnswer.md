# holdemTournamentShortStackReshoveIsPricedOnEveryAnswer: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET**: graded once (2026-12-21 1:44 AM Chicago, window 2026-12-18 00:00 to 2026-12-21 00:00 Chicago, graded tree 08c897e99d1e, the head of #13603; the option's files and its `HorseLogic` wiring are identical in the merged commit `ee81a49abd0`) and it fails three bars. B3, chips from the decision onward: overall +0.070 +/- 0.192 bb (n 493), a person still in +0.078 +/- 0.240 (n 296), without the most frequent person +0.086 +/- 0.208 (n 422), where each needs its mean above 0 by 2 standard errors. B4, the response model on held-out answers: realised fold minus predicted -0.0041 +/- 0.0022 (n 26,018), where the bar allows 1 standard error. B6a, HVH-TRN2 restricted (the repo scorer): 111 changed, 2 fixed, 15 newly wrong, where the bar needs fixed above newly wrong. Every other graded bar passed (B0 replay part; B2 scope; B5 prize zone -0.611 +/- 1.079, n 22; B6b frozen slice +0.464 +/- 0.209, n 437; B7 cost, median 0.70, p99 1.48; B8 determinism). The record stands as NOT MET: bars are not re-read after a grade, and a successor is a new option graded on fresh hands; why it failed is in `docs/horse-root-causes.d/holdem-tournament-short-stack-reshove-kept-a-handed-answer.md`. Its bars were written and hashed before the option code existed and before any hand of its grade window existed (lane record `plo-lead16-01BNteGa/reshove21/BARS.md`, sha256 `ecd7e82209dede4fc9d3680a6d3a99aeef5a3eb194a539a214a952c07ff9c409`, 2026-12-17 Chicago); the grade window is every hand dealt from 2026-12-18 00:00 Chicago, and the one grade ran from `reshove21/job/grade.sh` with the window end 2026-12-21 00:00 Chicago (it refuses below 400 changed node decisions or 150 with a person still in; 500 changed on the node, 301 with a person still in). This file does not switch anything on.

Built 2026-12-17 by PLO lead-21 worker reshove21 (branch `agent/plo-lead21/reshove21`).

## Why

The generic final-step law (`aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts`) hands each final-step option every answer the option-off engine could give at a node. The predecessor `holdemTournamentShortStackReshoveIsPriced` (merged default OFF, its own grade separate) answers some and keeps others on 116 of 116 of its probe nodes: it keeps a handed non-all-in re-raise (`kept_raise`), a handed all in that covers a live player in a bounty event (`kept_bounty`), and a handed answer whose own price is not offered. The option-off answer varies by seed, so the seed passes into the answer: the determinism failure of `holdemTournamentOpenerFacingReraiseIsPriced` (hand `828881f8`).

## What It Does

The same node and the same measured prices as the predecessor (`HorseHoldemTournamentShortStackReshove.ts`, `.data.ts` unchanged; see `holdemTournamentShortStackReshoveIsPriced.md`): a Horse not in a blind and not yet acted, facing one non-all-in first-in raise and only non-all-in callers, 25 big blinds effective or less, Hold'em tournaments (not satellites), preflop, not All-In-Or-Fold; run by `HorseLogic.holdemShortStackReshoveFinal` as the last step of the decision. One change: every priced node is answered with the best of fold, call (where legal) and all in (where offered), ties fold, then call, then all in, WHATEVER the option-off answer was (a non-all-in re-raise, a raise to all in, an all in and an answer whose price is not offered included), in one canonical form (`fold`; `call` for the call amount; `all_in`). A non-all-in raise is never made; a re-shove over a raise, never an open shove (the early-position open-shove cap is not touched); the tiny-all-in ruling is untouched (all-in raises are outside the node). Unpriced nodes pass every handed answer through. It takes precedence over the predecessor where both switches are on. No random draw, no clock, no identity.

Bounty: in a bounty event (PKO, mystery, flat bounty, bounty factor above 0) the node is not priced and every handed answer passes through untouched where the Horse's chips cover any live player (any answer could then win a head this price does not count; a chip-only price would under-price the all in and the call) or where a bounty price option is on (`holdemTournamentAllInPriceCountsTheBounty`, `holdemTournamentBountyHeadIsPricedOnTheCommittedPool`, `holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool`: they own the bounty, so it is never counted twice). Where the Horse covers nobody and no bounty option is on, no answer can win a head, the chip price is exact and the node is priced.

Receipts: `holdem_tournament_reshove_every_priced_seen`, `_every_kept_seen`, `_every_replaced_raise_seen`, `_every_bounty_stand_down_seen`, `_every_unpriced_seen`, `_every_prize_zone_seen`, and the per-hand rule receipts `holdem_tournament_reshove_every_fold` / `_every_call` / `_every_all_in` at the change site.

## Prior anchor

- Baseline: the raiser is the measured population of his seat group and depth cell (each player once; a cell needs 10 players and no player over 30% of its hands, else its parent); the answer is the best priced action against that cell (the predecessor's tables, unchanged).
- Population weight: each cell is shrunk toward its parent with the weight of 20 players.
- Own record: none; the measured cells only.
- No unshown cards: the engine reads only the deciding Horse's own cards and the fitted shares.

## Evidence

One build, one grade (lane `reshove21/job/grade.sh "2026-12-21 00:00"`, launched by the lane lead through the lane's grade guard, finished 2026-12-21 1:44 AM Chicago; guard status CLEAN: job exit 0, no sub-step failed, every expected output has rows; verdict file `reshove21/job/runs/end-2026-12-21_00-00/verdict.txt`, copied whole):

```
[grade] replayed 20162 decisions, errors 0, changed on the node 500, valued 493; valuation sources {'call_real': 266, 'answer_real': 2890, 'answer_model_valued': 104, 'realised': 54, 'not graded: off re-raise not played': 7}
B0 replay part: option false vs option absent differ on 0 decisions: PASS
B2 SCOPE: outside-node / wrong-shape changes {}, errors 0: PASS
  (a) overall: n 493 (min 400), mean +0.070 bb, SE 0.192: fail
  (b) a person still in the hand: n 296 (min 150), mean +0.078 bb, SE 0.240: fail
  (c) without the most frequent person: n 422 (min 300), mean +0.086 bb, SE 0.208: fail
  reported all_in->call: n 7 mean +2.299 SE 4.260
  reported call->all_in: n 5 mean -1.434 SE 5.903
  reported fold->all_in: n 347 mean -0.108 SE 0.201
  reported fold->call: n 120 mean +0.275 SE 0.070
  reported raise->all_in: n 8 mean +0.890 SE 3.466
  reported raise->call: n 5 mean +8.909 SE 5.769
  reported raise->fold: n 1 mean +nan SE nan
  reported depth 0-10: n 184 mean +1.133 SE 0.127
  reported depth 10-15: n 87 mean +0.283 SE 0.329
  reported depth 15-25.01: n 222 mean -0.895 SE 0.367
B3 CHIPS FROM THE DECISION ONWARD: FAIL
B5 PRIZE ZONE: n 22, mean -0.611 SE 1.079: PASS
B7 COST: 300 priced nodes, median on/off 0.70, p99 1.48, on per-decision median 2.0 ms: PASS
B8 DETERMINISM: 0 nodes with one off answer and more than one on answer over seeds; 0 priced nodes with more than one on answer: PASS
  reported raiser: n 7739 realised-minus-predicted -0.0065 SE 0.0047
  reported caller: n 102 realised-minus-predicted +0.0223 SE 0.0448
  reported behind_blind: n 11435 realised-minus-predicted -0.0010 SE 0.0033
  reported behind_other: n 6742 realised-minus-predicted -0.0072 SE 0.0039
B4 RESPONSE MODEL (held out): n 26018 (min 300), realised fold minus predicted -0.0041, SE 0.0022: FAIL
B6a HVH-TRN2 restricted (the repo scorer): changed 111, fixed 2, newly wrong 15: FAIL
[slice] replayed 19682 decisions, errors 0, changed on the node 442, valued 437; valuation sources {'answer_real': 2594, 'not graded: off re-raise not played': 5, 'call_real': 240, 'answer_model_valued': 96, 'realised': 68}
  B6b slice (Nov 22-29 person hands), B3 valuation: n 437 (min 100), mean +0.464 bb, SE 0.209: pass
B6b FROZEN SLICE: PASS

B0 also needs the repo flag-off check (LOG.md, PR) and B1 the law test (PR CI); B7 also the law ratio (law test).
VERDICT: Evidence NOT MET (B3 CHIPS FROM THE DECISION ONWARD; B4 RESPONSE MODEL (held out); B6a HVH-TRN2 restricted (the repo scorer))
```

Graded build and inputs (the run's `tree.txt`): tree `08c897e99d1e8ec18545e5a59c7cf698b61c206d`, the head of #13603; window 2026-12-18 06:00 to 2026-12-21 06:00 UTC (2026-12-18 00:00 to 2026-12-21 00:00 Chicago); bars `ecd7e82209dede4fc9d3680a6d3a99aeef5a3eb194a539a214a952c07ff9c409`; driver `b6eeeb98177e6618d08833402ac3810423f07220a4bddbbbba56e568e795892b`; grader `fafaacc232bcbffaa32cd2b2aaccfa64741693538bce437f1734ad452e2bf3d3`; fit `b8c2438405a27624eb1ca37834f933e6201ffd6de2758cb1c5378e037f87e461`; switch-state file `649930eb9efa8bd3bc2c407a45dff92d05e14b1aad029dec7d1621d20856a581`. Against the merged commit `ee81a49abd0`, the option's three files are identical to the graded tree and its `HorseLogic` wiring has no difference. The verdict covers the graded tree.

What the failures are, read from this grade's own outputs after the grade (a description, not a bar; the full split is in the root-cause record): B3's shortfall sits in the re-shoves of 15 to 25 big blinds (fold->all in at that depth -1.605 +/- 0.371 bb, n 151; at 10 big blinds or less +1.193 +/- 0.135, n 171), and the grader values every changed all in with a call share per answerer read from his hand's strength alone, pooled over every re-shove size: on the window's own 26,018 held-out answers it puts the call against a re-shove adding 15 or more big blinds at 0.307 where the answers called 0.114 (the option's own cells 0.113), and against one adding under 6 at 0.265 where they called 0.667. The B4 miss is the option's response cells folding 0.4 points more than the answers did; moved onto every changed all in it shifts the price by 0.059 bb on average against a mean margin of 0.92 bb, so it does not explain B3. Of B6a's 15 newly wrong, 13 flat-call an open with 11 to 20 big blinds where the audited answer was the re-shove; by the audit's own prices 7 of the 15 are wrong by more than its 0.5 bb tolerance and 8 are inside it.

Before the grade: development replay only (Dec 14-16 hands, already counted by the predecessor's lane; NOT a grade), recorded in the lane log `reshove21/LOG.md` and #13603.

## Replay

- Replay: fixed 24; newlyWrong 22; changed 111; unchanged 5964; unjudged 35; set HVH-TRN2 full; scorer 6f27c1c445e; source placed verdict-only; arm on vs off; replayed 6075 of 7657
- Replay: fixed 2; newlyWrong 15; changed 111; unchanged 5964; unjudged 94; set HVH-TRN2 restricted; scorer 6f27c1c445e; source placed verdict-only; arm on vs off; replayed 6075 of 7657

## Tests

`server/src/engine/aHoldemTournamentShortStackReshoveIsPricedOnEveryAnswer.law.test.ts`: the EVs equal the independent calculation and the class-range equities the independent table; the measured tables equal the predecessor's graded tables; the best-action choice ignores the option-off answer (ties fold, call, all in); registration and receipts; every own probe node handed every answer the engine could give gives one answer while the predecessor mixes; precedence; bounty stand-down (covering, and a bounty option on) and the priced bounty node covering nobody; off is off; a priced node answers only fold, call or all in; a blind facing an open, the opener facing a re-raise, deeper than 25 big blinds and cash untouched; through `HorseLogic.decide` every priced node gives the same action and amount on seeds 1, 7, 42 and with Math.random replaced; cost at most 1.5x. `server/src/engine/aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts`: the generic final-step law covers this option (also at a bounty event).

## Off Status

- Off status: dead. Its one grade (2026-12-21) failed B3, B4 and B6a; superseded by holdemTournamentShortStackReshoveIsPricedWithOverCalls.
