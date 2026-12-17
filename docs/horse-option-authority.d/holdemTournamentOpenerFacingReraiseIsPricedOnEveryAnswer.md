# holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET** (not graded yet; graded later, once). Its bars were written and hashed before the option code existed and before any hand of its grade window was read (lane record `plo-lead16-01BNteGa/reraise21/BARS.md`, sha256 `d10a5b62b664cc2e12dde98d9d3a989042b4cf9d035cf152e26e4c1b0a16c4de`, 2026-12-17 Chicago); the grade window is every hand dealt from 2026-12-17 00:00 Chicago, and the one grade runs from `reraise21/job/grade.sh` with an end no earlier than 2026-12-18 00:00 Chicago (it refuses below 300 changed decisions). This file does not switch anything on.

Built 2026-12-17 by PLO lead-21 worker reraise21 (branch `agent/plo-lead21/reraise21`).

## Why

The predecessor `holdemTournamentOpenerFacingReraiseIsPriced` was graded once (Dec 14 hands) and passed every bar but determinism: chips from the decision onward +0.987 +/- 0.222 big blinds per changed decision (n 2,280), realisation, prize zone, cost, HVH-TRN2 44 fixed / 39 newly wrong. B8 failed at one node (hand `828881f8`, seat 6): the option-off answer there is a non-all-in 4-bet on two seeds and an all in on the third, and the predecessor keeps a non-all-in 4-bet it is handed, so its answer was the 4-bet, the 4-bet and a call. The seed entered through the kept 4-bet (and could enter the same way through the kept all in deeper than 40 big blinds).

## What It Does

The same node and the same measured prices as the predecessor (`HorseHoldemTournamentOpenerReraise.ts`, `.data.ts`; see `holdemTournamentOpenerFacingReraiseIsPriced.md`), run by `HorseLogic.holdemOpenerReraiseFinal` as the last step of the decision. One change: every priced node is answered with the best of fold, call (where legal) and all in (40 big blinds effective or less, never where the call ends the betting), ties fold, then call, then all in, WHATEVER the option-off answer was, a non-all-in 4-bet and a deep all in included, and the answer is written in one canonical form (`fold`; `call` for the call; `all_in` for the all in). So the answer is one function of the cards, the stacks and the measured tables on every seed. A non-all-in raise is never made. Where the node cannot be priced (no measured range or equity) the option-off answer passes through untouched, the same for every answer it is handed. It takes precedence over the predecessor where both switches are on. No random draw, no clock, no identity.

Why the 4-bet is not priced as a fourth candidate: (1) the re-raiser's response to a non-all-in 4-bet is measured on Horses only (fit export Nov 23 - Dec 13: 4,471 answered 4-bets from 986 re-raisers, 3 events with a person re-raising), so the fitted response would be the Horses' own policy; (2) it needs two more measured layers (the realisation of a called 4-bet pot and the answer to a 5-bet: 176 5-bets in three weeks); (3) the engine's own 4-bet size is drawn inside the decision and does not exist on a seed whose option-off answer is a call or an all in.

Receipts: `holdem_tournament_opener_reraise_every_priced_seen`, `_every_kept_seen`, `_every_replaced_raise_seen`, `_every_unpriced_seen`, `_every_prize_zone_seen`, and the per-hand rule receipts `holdem_tournament_opener_reraise_every_fold` / `_every_call` / `_every_all_in` at the change site.

## Prior anchor

- Baseline: with no record the re-raiser is the measured population of his cell (each player once); the answer is the best priced action against that cell (the predecessor's tables, unchanged).
- Population weight: the cell's own measurement is pulled toward its parent with the weight of 20 players; a refused cell is its parent.
- Own record: his re-raise share over the population's stretches his range only past two standard errors at 10 or more opportunities, bounded 0.5-3 (`rejamOwnScale`).
- No unshown cards: the engine reads only the deciding Horse's own cards and the fitted shares; the fit read the re-raiser's class only where he put chips in.

## Evidence

NOT RUN. Development replay only (Dec 14 hands, every one already seen by the predecessor's grade; NOT a grade): recorded in the lane log `reraise21/LOG.md` and the pull request.

## Replay

- Replay: NOT RUN (graded later; B6 HVH-TRN2 restricted runs inside `reraise21/job/grade.sh`)

## Tests

`server/src/engine/aHoldemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer.law.test.ts`: the best-action choice ignores the option-off answer (ties fold, call, all in) and an independent spot's EVs; registration and receipts; the 828881f8 node gives one answer for every answer it can be handed (fold, call, three 4-bet sizes, all in) while the predecessor mixes; the same node through `HorseLogic.decide` gives one answer on 12 seeds and with Math.random replaced; off is off; a priced node answers only fold, call or all in; with both switches on the successor answers; a blind facing an open and cash untouched; every grid node (changed or not) gives one answer on seeds 1, 7, 42; cost at most 1.5x. `server/src/engine/aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts`: the generic final-step law (below).
