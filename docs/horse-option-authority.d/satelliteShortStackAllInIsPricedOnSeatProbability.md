# satelliteShortStackAllInIsPricedOnSeatProbability: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Closed before grading by lead-27 on 2026-12-26: its fitted table is on the refuted list (`docs/horse-fitted-shades.json`) and switch check 11f refuses `on` and `on_shadow`, so a MET verdict could not go live; the grade window from 2026-12-25 00:00 Chicago was kept unread for a people-fitted successor. Its bars were hashed before this code entered the repository and before any hand of its window existed (`plo-lead16-01BNteGa/satshort24/BARS.md`, sha256 `c4a110789332949271a899ac077f1e622879a016da6de3865210650b643709e9`, 2026-12-21 Chicago; amended 2026-12-22 by `BARS-AMEND-1.md`, both in `BARS.sha256`, no threshold loosened); they disclose that the option was developed on seen hands (Dec 4-21) first. No live shadow sample is evidence for it. This file does not switch anything on and claims no evidence: Evidence NOT MET.

Built 2026-12-21 by PLO lead-24 worker satshort24 (branch `agent/plo-lead24/satellite-short-stack-seat-price`) on the owner's order of 2026-12-21 11:38 AM Chicago: the shorter Horse stacks must understand the value and position they are in, how important it is to finish in the money, and protect their stack. Standing rulings it keeps: no blanket rule (every fold is a price), not passive (all-ins that win seats are kept), a stack of 20 big blinds or more calls an all-in under 3, no open shove is ever added, identity never selects a strategy.

## Why

Measured on the 264 completed No Limit Hold'em satellites of 2026-12-04 to 2026-12-21 (17,769 hands after entry closed; lane `satshort24/STEP1.md`), in seats, with a forward simulator whose predicted seat rates matched the real ones within 0.021 in every tenth on 86,491 player-snapshots. "Seat by folding": the stack would get a seat if every stack only posted its blinds.

- With six busts or fewer to go, a stack that has a seat by folding loses 0.087 +/- 0.006 of a seat per open shove at 15 bb or less (n 1,166), 0.072 +/- 0.015 per re-shove (n 176) and 0.060 +/- 0.005 per call of an all-in (n 1,159); a call for over 60% of the stack costs 0.166 +/- 0.010 (n 407).
- A stack that has none loses 0.039 +/- 0.005 per open shove (n 1,664) and 0.049 +/- 0.010 per call (n 533) there; its re-shoves are right (+0.024 +/- 0.020 at 15 bb or less, +0.029 +/- 0.018 at 15 to 25).
- The opposite error is not there: folds of a lone all-in are right by 0.145 +/- 0.002 seats (n 6,350), and of 14,655 dealt first-in folds the price would jam one. So the option only stops all-ins.
- Cause in source: the open jam and the call of a lone jam answer from chip push/fold tables; every prize option stands aside in a satellite, and the older satellite options are off. Root cause: `docs/horse-root-causes.d/satellites-had-no-owner-for-short-stack-all-ins.md`.

## What It Does

Preflop, No Limit Hold'em, a satellite with two seats or more, trusted context, entry, re-entry and rebuy closed, more players left than seats. In the outermost frame of `HorseLogic.decide` (`satelliteSeatPriceDecide`):

- **The chance of a seat** (`server/src/engine/HorseSatelliteSeatPrice.ts`): a closed form on every stack still in, the seats, the busts to go, the time to each seat's next big blind at this table, the level in force when it comes, and the left-over place. No draw, no field cap, the same number in any order of the field. Its four numbers are fitted on real seat results. Not the Malmuth-Harville order of the other prize options: on the same 9,502 real results that reads log loss 0.4741 against 0.4699 here (it gives the short stacks more seats than they won, e.g. 0.161 predicted against 0.124 real) and it cannot see whose big blind comes next. Whose turn it is comes from the seats that posted the blinds, through the same `nextHandForcedBets` as `holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost`.
- **A call of an all-in** (or a call that puts the Horse all in): the engine's own ranges and overcaller, each outcome valued in seats, decided before any other path runs. Against one all-in player the equity is exact; an equity that has to be sampled must give the same answer three standard errors either way.
- **A first-in jam**: against the measured answers to a jam in a satellite, first or behind a caller, by blind and depth (15,416 answers, every player counted once). **A re-shove or an all-in 3-bet over one raise**: against the measured answers and ranges of `HorseHoldemTournamentShortStackReshoveOverCalls`.
- An all-in that gives fewer seats than the fold by more than `SATELLITE_SEAT_PRICE_CLOSE` (0.005) is folded, or checked where free. Anything else keeps the answer the decision had.

Not priced: one-seat satellites, a jam over limpers or over a re-raise (no measured answers), raises that are not all in (no leak proven), postflop (608 heads-up stack-offs, no general leak proven).

Constants (`docs/horse-prize-pressure-thresholds.json`): `SATELLITE_SEAT_PRICE_CLOSE` 0.005, `SATELLITE_SEAT_PRICE_HAND_SECONDS` 43, `LEAST_STACK_SHARE` 0.002.

Order: where it is on, `satelliteSeatEquityDecidesBeforeChips`, `...Once`, `...Exactly` and `satelliteSeatEquityReachesEveryStack` stand aside (`olderSatelliteSeatFrameActs`; declared in `docs/horse-option-preemption.json`): one price for a satellite all-in, never two. `holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost` and the re-shove options stand aside in satellites, so they never meet it.

Receipts: `satellite_seat_price_priced_seen`, `_close_seen`, `_declined_seen`; per hand `satellite_seat_price_fold`.

## Prior anchor

- Baseline: the chance of a seat fitted on real results of all players, and the engine's own ranges; public facts only.
- Population weight: the answers to a jam are the players' own measured shares, each player counted once (9 people among 10,580 entries). When this option is on, Horses will call less, so the table goes stale by its own effect: refit it (`satellite-seat-price`) within a month of a switch.
- Own record: none.
- No unshown cards: the price reads only the deciding Horse's own cards; the two fitted tables are built from actions, stacks and seats, with no card of anyone.

## Evidence

Not graded. Seen-data development only (Dec 4-21, not a grade), 50,219 decisions replayed with each Horse's own opponent memory: 6,294 changed all-ins valued +0.071 +/- 0.002 seats each (first-in +0.068 +/- 0.004, n 3,199; calls +0.073 +/- 0.004, n 2,694; re-shoves +0.080 +/- 0.011, n 401), positive at every distance to the seats, every depth, and with (+0.084 +/- 0.003) and without (+0.054 +/- 0.004) a seat by folding; the all-ins it kept are worth +0.025 +/- 0.003 (first-in), +0.041 +/- 0.005 (re-shoves), +0.002 +/- 0.003 (calls). All-ins that risk over 35% of a stack that has a seat by folding, six busts or fewer to go, fall by 82%; of the shoves a stack without one should make (worth +0.02 seats or more) 96% stay. In 261 pairs of simulated fields from the real entry-close states (every player a Horse on every street, option on for a random half, halves swapped) the seat rate was 17.7 +/- 0.7 points higher with it on: 21.4 +/- 0.9 for starters with a seat by folding, 12.5 +/- 1.3 for starters without, 19.2 +/- 1.3 at 15 bb or less. That is against opponents who still over-shove: with every Horse on it the advantage between them is zero by construction, and fields last longer (about 70% more hands in an all-on run of the first draft).

## Replay

- Replay: NOT RUN (the one grade replays the window's satellite decisions, arms off / offf / on, seeds 1, 7, 42, memory arm per-horse)

## Tests

`server/src/engine/aSatelliteShortStackAllInIsPricedOnSeatProbability.law.test.ts` (the price against an independent solution and against the real results, every input it must read, a dead small blind, a flat caller ahead of the raiser, both directions, a call that cannot cost a seat, scope, the under-3-bb ruling, one answer on every seed, cost at most 1.5x) and `server/src/engine/everyTournamentFormatHasAShortStackPricer.law.test.ts` (every format names its pricer).

## Off Status

- Off status: dead. Closed by lead-27 on 2026-12-26 before grading (satshort24): its fitted table is on the refuted list (docs/horse-fitted-shades.json) and switch check 11f refuses on and on_shadow; window kept unread for a people-fitted successor.
