# holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on. Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/nlh32/BARS.md`, sha256 `2d0b73e0119a70be...`, 2026-12-25 about 3:10 AM Chicago; `BARS-NAME.md`, the option's name only, hashed before the first commit; `BARS-AMEND-1.md`, stricter only), on hands dealt from 2026-12-26 00:00 Chicago; one grade runs once from `nlh32/job/grade.sh` through the lane's grade guard (`nlh32/RUN-GRADE.sh`).

Built 2026-12-25 by PLO/NLH lane worker nlh32 (branch `agent/plo-lead26/nlh32-threebettor-facing-fourbet`) on the owner's order of 2026-12-25 that every open row is fixed at the root, after lane worker nlh31 found the row (`nlh31/REPORT-1.md`, row A) and the measurement of `nlh32/DEFS-A.md` (definitions hashed before any 4-bettor's card or any price was read).

## Why

A Horse 3-bets in a hold'em tournament, the opponent moves all in, the Horse folds. NLH tournament hands of Nov 7 - Dec 24 2026 (people's cards only where shown and not mucked): Horse 3-bettors answered a person's 4-bet at 25 big blinds or more 65 times and folded 38; where the 4-bet was all in, 30 of 51, with JJ twice, 99, 88, AQo three times, AJo four times and 77 among the folds, needing 32% equity on average. The fold is the preflop reference's exit `p.reraised_fold` (fixed strength bars: no range, no pot, no price); the all-in call price that is on stops at 25 big blinds. Root cause: `docs/horse-root-causes.d/a-three-bettor-facing-an-all-in-four-bet-had-no-price-above-25-bb.md`.

What an all-in 4-bet holds was measured on the hands that are shown whatever they are (the money went in preflop and somebody called): at 25 to 40 big blinds people showed **SHOWN** such hands (**PEOPLE** people, nobody above a third): **CLASSES**.

Valued on the SAME decisions, the call against the fold, in chips, before the money, heads-up, 25 to 40 big blinds, hand classes QQ-77, AK-AJ, KQs, ATs: +12.62 +/- 2.53 big blinds a decision against that range (n 10, 5 of them folds; halves cross-priced +11.15 / +14.17; equity 53.0% against 32.8% needed; error by bootstrap over people and hands). Known-card control, the same folds against the real cards of HORSE 4-bettors: +5.48 +/- 0.37 (n 1,142; halves +5.81 / +5.14); JJ-TT +11.17 +/- 0.93 (n 253), 99-88-AQ +4.29 +/- 0.53 (n 502), AJ-KQs-ATs-77 +2.78 +/- 0.55 (n 341). The control is a number about Horse opponents; it does not price a person.

Not shown, and not in the option: above 40 big blinds (people's shown range is 6 hands, and against Horse 4-bettors the fold is right there: -7.55 +/- 1.29, n 138), a 4-bet that is not all in (4 shown hands in 48 days), every other hand class (+3.50 +/- 1.84 on people's range, n 12; -1.33 +/- 0.17 against Horse 4-bettors).

## What It Does

After the all-in call price has answered (`HorseLogic` step `holdem_tournament_three_bettor_all_in_four_bet`, `holdemThreeBettorAllInFourBetReference`), where the standing answer is a fold and:

- two-card no-limit hold'em, a tournament, not an All-In-Or-Fold table, not a satellite, preflop;
- the Horse made the second raise and is not committed (half of its starting chips in: that stack is the all-in call price's own);
- exactly one opponent is left in the hand, all in with the third raise; nobody else is live or to act;
- the effective depth is above 25 and at most 40 big blinds;
- the Horse holds QQ, AKs, AKo, JJ, TT, 99, 88, AQs, AQo, AJs, AJo, KQs, ATs or 77;

the Horse's exact preflop equity against the measured range (`HorseHoldemTournamentAllInFourBetRange.json`, each shown class spread over its combos, card removal against the Horse's two cards) is priced by the engine's own all-in call price (`priceAllInCall`: equity x W - BF x (1 - equity) x C, BF the Horse's bubble factor where a pay jump is live). Where the equity clears the equity the price needs by the lock margin (`HOLDEM_TOURNAMENT_ALL_IN_LOCK_MARGIN`, 5 points) the fold becomes the call.

The table keeps the two roles of a 4-bettor apart (`classesByRole`), because the fit's pooling test refutes one range: the opener's shown all-in 4-bets are stronger than a cold 4-bettor's (share of aces to sevens, AK-AJ, KQs, ATs, each person one number: 0.861 +/- 0.111 on 12 hands from 9 people against 0.357 +/- 0.180 on 10 hands from 7; p 0.017). The equity priced is the LOWER of the equity against every shown hand and the equity against the opener's hands alone, for every 4-bettor (no input says which role he is; lane record `nlh32/BARS-AMEND-1.md`, stricter only, hashed before this code). The opener's range is read with 10 shown hands from 5 people, nobody above a third; without it nothing is priced. By role on the seen hands (class above, call against fold): opener +10.28 +/- 3.22 bb facing a person on the opener's range (n 6), +5.13 +/- 0.43 against Horse openers' real cards (n 832); cold +16.10 +/- 3.75 (n 4), +6.63 +/- 0.74 (n 299).

Near the money it stands aside (2026-12-27, `threeBettorStandsAsideNearTheMoney`): paid already, players left at or under 1.5 times the places paid (at least one more than paid), near-bubble, hand for hand, a final table, or a public stage that cannot be read. Its range and its evidence are chips, and what a chip is worth beside a pay jump has another owner. An event that pays one place has no pay jump and is priced. This only takes calls away from the option as it was first built.

It only adds calls. It never raises, never folds, never changes a call. The table is read only as a population estimate (20 shown hands from 8 people, nobody above a third). No bounty value is added. Cash games, Omaha, All-In-Or-Fold tables and satellites are untouched.

Receipts: `holdem_tournament_three_bettor_all_in_four_bet_seen` (occurrence counter), `holdem_tournament_three_bettor_all_in_four_bet_call` (per hand, fold to call).

## Prior anchor

- Baseline: the reference's own answer, kept wherever the node, the depth or the hand class is not the measured one or the price does not clear its margin.
- Population weight: the shown hand classes of people's all-in 4-bets at the depth. Measured on people, applied to every 4-bettor alike.
- Own record: none read.
- No unshown cards: the fit reads a person's cards only from a showdown entry with mucked = false, in hands where the money went in preflop; a Horse's all-in 4-bet is counted and never read.

## Evidence

Not graded. Development numbers on seen hands are in "Why". Known limits: against people the node gives about one changed decision in five days, so the grade reads the people's range out of sample (20 new shown hands) and the Horse-only control, and reports the decisions facing a person; a Horse 4-bettor is given the people's range (measured: Horses' all-in 4-bets at this depth are wide too, and the control is positive).

## Replay

- Replay: NOT RUN (the grade tests the stored folds of its window on the pinned tree; 82 recorded node decisions replayed at build time with the production switch states: 37 turn from a fold to the call, 45 keep their answer, and 283 decisions outside the node are unchanged)

## Tests

`server/src/engine/aThreeBettorCallsAllInFourBetOnItsMeasuredRange.law.test.ts` (the table as a population estimate, the price against an independent calculation, fold to call at 32 big blinds with its RED arm, every other node untouched, off equal to absent and to a truthy non-boolean, only ever a fold into a call over all 169 classes, no identity, the 20 bb+ call of an all-in under 3 bb, prize pressure, receipts) and `aThreeBettorCallsAllInFourBetOnItsMeasuredRangeIsFast.law.test.ts` (cost).

## Off Status

- Off status: booked 2027-03-06. nlh32/RUN-GRADE.sh: one build, one grade, on its hashed bars (Chicago days 2026-12-26 to 2027-03-05); the lane lead runs it.
