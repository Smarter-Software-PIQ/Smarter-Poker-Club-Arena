# holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by `supabase/migrations/20261221182600_horse_option_register_short_stack_open_jam_priced_on_prize_a.sql` (2026-12-21; no new migration: the rebuild keeps the name and the switch). Never on, never in shadow, not graded. One build, one grade, on hands dealt from 2026-12-24 00:00 Chicago with an END no earlier than 2026-12-31 00:00 Chicago (lane `shortfix24/job/grade.sh`, run by the lane lead through the lane's grade guard; it refuses below 150 valued changed decisions, 50 within 10% of the money or on the bubble, or 100 outside 2% / the bubble). Bars: lane record `plo-lead16-01BNteGa/shortfix24/BARS-ORIG.md` (sha256 `ca3ddd05ddd08f2e59634aaab21e85ec9580c44aa590f7c75f075cb89f57f9a4`, before the first build) as amended by `BARS-AMEND-1.md` (sha256 `5500c21e44ce8abb4d5b06d158a908bba44cc685f5ac8e2b1e59f6eced10a83c`), both written before the code they grade and before any hand of the grade window existed. No live shadow sample is evidence for it (lane rule). This file does not switch anything on and claims no evidence: Evidence NOT MET until the grade says otherwise.

Built 2026-12-21 by PLO lead-24 worker shortstack24 (#13914) and rebuilt the same day by worker shortfix24 (branch `agent/plo-lead24/shortfix24`) after an independent check (lane `shortverify24/REPORT.md`) confirmed the leak and found the defects of the first build. Owner order of 2026-12-21 11:38 AM Chicago: the shorter Horse stacks must understand the value and position they are in, how important it is to finish in the money, and protect their stack. Standing rulings it keeps: no blanket rule (the price decides at every stage), not passive (it never adds a fold facing a raise, never touches a call, a re-shove or a blind defence, and keeps 94% of the shoves), no open shove of 20-35 bb from early position, a 20+ bb stack facing an all in of under 3 bb calls as before, identity never selects a strategy.

## Why

- A short Horse's first-in shove (folded to it) wins chips at every stage but loses prize value near the money: within 2% of the field of the money -4.35 +/- 1.00 hundredths of a percent of the prizes per shove (n 1,011 / 612 Horses), on the bubble -33.8 +/- 10.6 (n 372 / 272): independent recomputation, hands dealt 2026-12-04 to 2026-12-21, own code. At 15-20 bb near the money: -19 +/- 6 (n 349).
- What waiting really costs, measured on 99,973 real first-in folds of short Horses (prize value lost over the next orbit, as a share of one orbit of forced bets charged at once): 45% far from the money, 33% within 10%, 27% within 5%, 23% within 2%, 1% on the bubble, 27-35% in the money; 48% at 5-8 bb, 26% at 15-20 bb; more for the seat that posts the next big blind.
- Cause in source: the shove comes from the chip push/fold table, which has no prize input. Root causes: `docs/horse-root-causes.d/short-stack-open-jam-read-no-prize-input.md` and, for the first build of this option, `docs/horse-root-causes.d/the-short-stack-price-charged-the-wrong-seat-and-drew-its-own-dice.md`.

## What It Does

It reads the LAST preflop answer of the decision (`HorseLogic.shortOpenJamPricedOnPrize`, one site, after every owner rule and the tournament shove cap). Where that answer is an all in, the Horse was folded to (no raise, limper, caller or all in ahead; at most one big blind to call) and holds at most 20 bb, in a no-limit hold'em tournament with an ante, not a satellite, not All-In-Or-Fold, more than two left, late registration, re-entry and rebuy closed, with a trusted context carrying the field's stacks, the ladder and every live seat's slot, the shove is compared with folding in prize value (`server/src/engine/HorseHoldemTournamentShortStackOpenJamPrize.ts`):

- prize value = exact Malmuth-Harville over the whole field (shorter stacks at other tables included) by quadrature on the finishing clock: no random draw and no dependence on the order of the field;
- the shove = uncalled, or called by each player behind with the solved push/fold table's range for the seat he really holds (`gs.blindSeats`, so a dead small blind is right), the exact equity of the Horse's cards against it; a second caller calls with that table's range against a nine-behind shove at bubble factor 2;
- the fold = the stack behind less 0.60 / 0.45 / 0.25 of the value of one orbit of forced bets (under 8 / 8-15 / from 15 bb) and 0.20 of the value of its next hand's forced bets: the highest realised shares of any stage in that depth band, so it folds only where folding wins even when waiting is charged at its dearest. The next hand's bets come from the engine's own blind rule (`deadButton.ts`, `headsUpButton.ts`), at the next level where that is due within half a minute;
- bounty events: the prize value weighted by the share paid by place, the rest linear in chips; a shove a bounty-head option made for a covered head stands;
- the shove becomes a fold (a check where free) only where the fold wins by more than a millionth of the prizes. Nothing is added, nothing is drawn.

Order with other options: it is last, so its answer stands with `horsePreflopIsPricedNeverRolled` on (the first build's answer was ignored there). `docs/horse-option-preemption.json` regenerated: no option hides it and it hides none.

Constants (all in `docs/horse-prize-pressure-thresholds.json`): `SHORT_OPEN_JAM_MAX_BB` 20, `SHORT_OPEN_JAM_ORBIT_SHARE_UNDER_8BB` 0.6, `SHORT_OPEN_JAM_ORBIT_SHARE_8_TO_15BB` 0.45, `SHORT_OPEN_JAM_ORBIT_SHARE_FROM_15BB` 0.25, `SHORT_OPEN_JAM_NEXT_HAND_SHARE` 0.2, `SHORT_OPEN_JAM_OVERCALL_BUBBLE` 2, `SHORT_OPEN_JAM_NEXT_LEVEL_MINUTES` 0.5, `SHORT_OPEN_JAM_MIN_EDGE` 1e-6, `SHORT_OPEN_JAM_CLOCK_STEP` 0.2. No stage gate, no fitted table file, no identity.

Receipts: `holdem_tournament_short_open_jam_prize_priced_seen`, `_chip_seen`, `_unpriced_seen`, and the per-hand rule receipt `holdem_tournament_short_open_jam_prize_fold` on exactly the changed decisions.

## Prior anchor

- Baseline: the solved chip push/fold table (unchanged); prize value from public stacks and the payout ladder only.
- Population weight: the four waiting shares are measured on Horses' own folds (their stack after an orbit), not on any player's answers; the calling ranges are the solved table's.
- Own record: none.
- No unshown cards: the engine reads only the deciding Horse's own cards.

## Evidence

Not graded. Seen data only (25,457 real first-in shoves at 20 bb or less that it prices, hands dealt 2026-12-04 to 2026-12-21 11:40 AM Chicago; bounty events at their usual half weight by place): the predicted shove value matches the realised one within 1.6 SE at every stage; 1,457 shoves (5.7%) become folds, +21.4 +/- 2.9 hundredths of a percent of the prizes each against realised folds; within 2% of the money and on the bubble +36.1 +/- 6.4 (448 of 1,288), everywhere else +14.8 +/- 3.1 (1,009 of 24,169); at 15-20 bb +19.4 +/- 4.3 (592 of 2,113). The shoves it keeps are right to keep (+13.0 +/- 0.5 over folding). Simulated to the finish without any prize model, 400 times each way: +30.7 +/- 1.3, and before the money 75.9% cash folding against 57.0% shoving. The bars amendment quotes the same table with bounty events at full weight (2,287 folds, +19.7 +/- 2.4). None of it is a grade.

## Replay

- Replay: NOT RUN (the one grade replays the window's open-jam nodes, arms off / on / offf, seeds 1, 7, 42)

## Tests

`server/src/engine/aHoldemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost.law.test.ts`: the prize value equals an exact recursion written in the law (ten players or fewer) and a brute integration (300 players); the next hand's forced bets equal what `HandController` posts for every seat of tables of two to nine, dead small blinds, each ante kind and a new level, and hand e3c3a73e; off is off; on, only all in -> fold or check, every change with the per-hand receipt; facing a raise or an all in and at a cash table nothing changes; the two rulings; a capped shove is never folded; the pair with `horsePreflopIsPricedNeverRolled`; the same answer on a seed twice, with Math.random replaced and in any order of the field; no clock population, bounded work on four real big fields, cost at most 1.5x. HARDENING: its second describe fails if the price stops reading any input.

## Off Status

- Off status: booked 2026-12-31. shortfix24/RUN-GRADE.sh; needs 150 valued changes, 50 near the money.
