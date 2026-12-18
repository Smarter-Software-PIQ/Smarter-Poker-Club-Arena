# holdemTournamentShortStackReshoveIsPricedOnEveryAnswer: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET** (not graded yet; graded later, once). Its bars were written and hashed before the option code existed and before any hand of its grade window existed (lane record `plo-lead16-01BNteGa/reshove21/BARS.md`, sha256 `ecd7e82209dede4fc9d3680a6d3a99aeef5a3eb194a539a214a952c07ff9c409`, 2026-12-17 Chicago); the grade window is every hand dealt from 2026-12-18 00:00 Chicago, and the one grade runs from `reshove21/job/grade.sh` with an end no earlier than 2026-12-21 00:00 Chicago (it refuses below 400 changed node decisions or 150 with a person still in). This file does not switch anything on.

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

NOT RUN. Development replay only (Dec 14-16 hands, already counted by the predecessor's lane; NOT a grade): recorded in the lane log `reshove21/LOG.md` and the pull request.

## Replay

- Replay: NOT RUN (graded later; B6 HVH-TRN2 restricted runs inside `reshove21/job/grade.sh`)

## Tests

`server/src/engine/aHoldemTournamentShortStackReshoveIsPricedOnEveryAnswer.law.test.ts`: the EVs equal the independent calculation and the class-range equities the independent table; the measured tables equal the predecessor's graded tables; the best-action choice ignores the option-off answer (ties fold, call, all in); registration and receipts; every own probe node handed every answer the engine could give gives one answer while the predecessor mixes; precedence; bounty stand-down (covering, and a bounty option on) and the priced bounty node covering nobody; off is off; a priced node answers only fold, call or all in; a blind facing an open, the opener facing a re-raise, deeper than 25 big blinds and cash untouched; through `HorseLogic.decide` every priced node gives the same action and amount on seeds 1, 7, 42 and with Math.random replaced; cost at most 1.5x. `server/src/engine/aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts`: the generic final-step law covers this option (also at a bounty event).
