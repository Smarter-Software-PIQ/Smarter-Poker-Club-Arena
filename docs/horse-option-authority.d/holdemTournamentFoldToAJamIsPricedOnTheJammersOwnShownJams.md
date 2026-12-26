# holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on. Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/rejam38/BARS-OPTION.md`, sha256 `3c0f097d0a178e90...`, 2026-12-25 Chicago; `BARS-OPTION-AMEND-1.md`, sha256 `bb4a403dca3c3b9a...`, says which equity arithmetic the option uses, also before the code).

Built 2026-12-25 by PLO/NLH lane worker rejam38 (branch `agent/plo-lead26/rejam38-jammers-shown-jams`) on lead-26's rulings of 2026-12-25, after jamrole36 (#14410) showed that no public frequency separates the players whose re-jams are wide, and after the record this option reads was built (`server/src/engine/opponentHud/ShownJamRecord.ts`, the pull request before this one).

## Why

A Horse opens in a hold'em tournament, one opponent moves all in over it, the Horse folds. Or it 3-bets, the opponent moves all in, it folds. The price behind that fold is one stored table for every jammer (`HorseHoldemTournamentJamByRole`, about 95% Horse play). People's re-jams are far wider than it: premium share 19% against 36% stored, over a 3-bet 30% against 60% (nlh32, jamrole36). Reading people apart is worth +2.04 +/- 0.29 big blinds on 99 folds (jamrole36), but the same cell applied to Horses loses 0.87 +/- 0.04 (n 17,215), and identity may never select a strategy. What tells a wide re-jammer from the rest is the hands he SHOWED when such a jam was called.

Measured with definitions and bars hashed before the prices (`rejam38/DEFS.md`, `BARS-CONFIRM.md`): the 23 people with 8 or more shown re-jams show the stored cell's strong, middle and weak thirds at 16, 20 and 64% (Horses 35, 34, 31%). Valued on the SAME decisions, the call against the fold, in chips: Dec 1-24 +5.10 +/- 1.24 big blinds a decision (n 20, 8 people; this window FAILED its own sample bar of 30 and is development data); Nov 7-30, fresh, no look-ahead, +4.49 +/- 1.26 (n 7, 5 people); pooled +4.94 +/- 1.03 (n 27, 9 people; 4.8 standard errors against a bar of 3 stated before the November pull). Each person once +4.22 +/- 1.08; largest contributor removed +4.08. Where the stored table itself prices a fold and only the record makes the call: +1.78 +/- 0.20 (n 17). Known-card control against Horse jammers: fold-to-call changes of the read +0.12 +/- 0.28 (n 470); every recorded fold the rule turns into a call +2.95 +/- 0.27 (n 1,730).

Every value against a person is modelled on people's shown jams: a jam the Horse folded to is never shown. About one such decision against a person a day.

## What It Does

After the all-in call prices have answered (`HorseLogic` step `holdem_tournament_jammers_shown_jams`, `holdemJammersShownJamsReference`), where the standing answer is a fold and:

- two-card no-limit hold'em, a tournament, not an All-In-Or-Fold table, not a satellite, preflop;
- exactly one opponent is left in the hand and he is all in; nobody else is live or to act;
- the Horse made the only raise before his all-in raise (a re-jam), or the Horse made the second raise and his all-in raise is the third (a jam over its 3-bet);
- the decision carries his record of shown re-jams (the lifetime profile's 18 counts by role, depth band and tier of the stored cell; the engine attaches it to the request only at this node and only while the option is not off) and it holds 8 or more;

his range is the stored cell of that role and depth with each tier weighted by `(c + 32 e / n) / (e + 32 e / n)` (c his shown jams in the tier, e what the stored cells expect of his mix of roles and depths, n his shown jams: 32 pseudo-jams at the stored cell), the Horse's exact preflop equity against it (`holdemExactHeadsUpEquity`, card removal against its two cards) is priced by the engine's own all-in call price (`priceAllInCall`: equity x W - BF x (1 - equity) x C, BF the Horse's bubble factor where a pay jump is live), and where that price says call the fold becomes the call.

It only adds calls. It never raises, never folds, never changes a call. No bounty value is added. Cash games, Omaha, All-In-Or-Fold tables and satellites are untouched.

What it also does, said plainly: a jammer whose record is exactly what the stored cell expects is priced on the stored cell, and where the reference folded a hand that the stored cell itself prices as a call (the reference's fixed-strength exits `p.three_bet_faced_fold` and `p.reraised_fold`), the option calls. That part was 10 of the 27 decisions against people (+10.31 +/- 2.85) and 1,524 of the 1,730 against Horses (+3.35 +/- 0.29); it is in the measured rule and in the bars.

There is NO departure gate (lead-26, recorded caveat): a rule "read only players whose record departs from the stored cell" is not part of the option. In December the 374 Horses flagged as departing by chance read worse under the record (-0.070 +/- 0.005 log-likelihood); a departure gate would select exactly those.

Receipts: `holdem_tournament_jammers_shown_jams_seen` (occurrence counter), `holdem_tournament_jammers_shown_jams_call` (per hand, fold to call), `opponent_hud_shown_jams_attached` (the request carried a record).

## Prior anchor

- Baseline: the reference's own answer, kept wherever the node is not this one, the decision carries no record, the record is under 8 shown jams, or the price does not say call.
- Population weight: the stored jam-by-role cell (pooled, about 95% Horse play), at 32 pseudo-jams. Clause F: that table is one whose pooling is refuted for people; the option does not read it as people's range, it reads each jammer's own shown jams against it.
- Own record: the jammer's shown re-jams, 8 or more, every player by one rule.
- No unshown cards: the record counts a jam only from a showdown entry with mucked = false; a Horse's dealt cards are never read; no card is stored.

## Evidence

Not graded. Development and confirmation numbers on seen hands are in "Why". Known limits: against people the node gives about one changed decision a day, every value against a person is modelled, and the record must exist in the lifetime profiles before the option can act (the writer's release, then `server/scripts/shown-jam-backfill.ts`, the lead's to run).

## Replay

- Replay: NOT RUN (the grade tests the recorded folds of its window with the option's own pure function on the pinned tree, each jammer's record rebuilt from earlier hands only)

## Tests

`server/src/engine/aFoldToAJamIsPricedOnTheJammersOwnShownJams.law.test.ts` (the gate and the shrink against an independent calculation, the price against an independent calculation for both roles and every depth band, fold to call against a wide jammer with its RED arms: no option, no record, under the gate, a record as the stored cell expects; every other node untouched; off equal to absent and to a truthy non-boolean; only ever a fold into a call over all 169 classes; no identity; the 20 bb+ call of an all-in under 3 bb; prize pressure; receipts), `server/src/engine/aFoldToAJamIsPricedOnTheJammersOwnShownJamsIsFast.law.test.ts` (on under twice off), `server/src/services/aJammersShownJamsReachADecisionOnlyAtTheNode.law.test.ts` (the record is attached only at the node and only while the option is not off; bound in the request key, never in the sampling key), `server/src/engine/opponentHud/aShownJamRecordNeverPutsAProfileAtRisk.law.test.ts` (the one door to a decision).

## Off Status

- Off status: booked 2027-01-15. rejam38/RUN-GRADE.sh: one build, one grade, on its hashed bars (Chicago days 2026-12-26 to 2027-01-14 or later; under 16 changed decisions against people it answers NOT YET and a later day may run); the lane lead runs it. The record it reads must be released and backfilled first.
