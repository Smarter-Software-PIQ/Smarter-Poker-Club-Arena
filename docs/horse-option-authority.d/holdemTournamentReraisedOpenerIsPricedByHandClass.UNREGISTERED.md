# holdemTournamentReraisedOpenerIsPricedByHandClass: Authority For The Live Switch

**Retired on 2026-12-28** (lead-28): the option, its code, its switch name and its own law are gone. This page stays as the record of its grade; files it names that are gone are in the repository's history at e730142ce1df.

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261221023101_horse_option_register_reraised_opener_priced_by_hand_class`. **Evidence NOT MET**: graded once (finished 2026-12-22 1:05 AM Chicago, hands dealt on 2026-12-21 Chicago, tree 32679ca6ad8, the head of #13844) and it fails one bar, B4 realisation: really played calls returned 0.491 +/- 0.474 bb less than the option's call price (n 1,819; limit 1 standard error). Every other bar passed (B3 chips +1.559 +/- 0.182 bb per change, n 3,464; people dealt in +1.497 +/- 1.307, n 95; B4b range -0.0030 +/- 0.0020; prize zone +1.243 +/- 0.767, n 234; strong hands 0 changed of 964; HVH-TRN2 40 fixed, 35 newly wrong; flag-off, cost, determinism, law tests). The record stands as NOT MET; bars are not re-read after a grade. **Do not regrade or switch it on: its all-in price also rests on Horses' folds** (root cause `docs/horse-root-causes.d/the-reraised-opener-all-in-was-priced-on-horses-folding.md`); the successor is `holdemTournamentReraisedOpenerAllInIsRobustlyPriced`. Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/rangeclass24/BARS.md`, sha256 `93fb2aa8f99ce867...`; amendment `rangeclass24/BARS-AMEND-1.md` `2d2cb8339c0cadb2...`, hashed before the held-out tests were run and before any code), on hands dealt from 2026-12-21 00:00 Chicago; one grade runs once from `rangeclass24/job/grade.sh` through the lane's grade guard. Nothing here claims MET.

Built 2026-12-20 by lane lead-24 worker rangeclass24, the successor of `holdemTournamentReraisedOpenerIsPricedBySize` (#13806 with the position follow-up #13814; not graded when this was built; its range-calibration bar read -0.0086 +/- 0.0024 against a limit of about 0.0080 on seen Dec 17 data). The predecessor and its code path are unchanged: with only its switch on it behaves exactly as built. Diagnosis: `docs/horse-root-causes.d/the-reraised-opener-priced-a-limp-reraise-and-a-lucky-realisation.md`.

## What It Does

The predecessor's node and answers, unchanged: No Limit Hold'em tournaments, preflop, not All-In-Or-Fold, the exact public line (folds, the Horse's one first-in raise, folds, one re-raise, folds); aces, kings, queens and ace-king never touched; it stands aside where the engine's own non-all-in 4-bet line is measured to be worth more; otherwise the best of fold, call and all in (all in at 40 big blinds effective or less) in one canonical form; a non-all-in raise is never made. What changes is the re-raiser's range and the call's realisation (`HorseHoldemTournamentReraisedOpenerByClass.data.ts`):

1. **A weight per hand class** (169) instead of ten strength bins. A bin spread its share evenly over its classes, so the shape of the range inside a bin was never measured.
2. **The opener's exact position**: the number of players who acted after the Horse's open (1 to 7, 8 or more), not three groups (the groups hid a trend of +0.004 at 4 behind to -0.015 at 5 behind).
3. **The opener-hand association**: the Horse holding class o prices against w(x) x exp(beta x g(o) x g(x)), g the centred log strength place, beta fitted by maximum likelihood with each re-raiser counted once (raise 0.0182, all in 0.0150). Stronger opens meet stronger re-raises beyond card removal (bigger opens carry stronger hands and meet tighter re-raises); a marginal table priced every strong opener too kind.
4. **Shrinkage measured, not chosen**: each cell is pulled toward its parent as a posterior mean, (n shares + a parent) / (n + a), n its players, one a per level estimated by the method of moments on the strength profile (the data file header lists them).
5. **Card removal once**: the table is the range before card removal (each re-raise weighted by the combos of its class over the combos left after the opener's class); `equityVsRange` removes the Horse's cards once.
6. No own-record stretch (a per-class table has no strength axis to stretch). Fold to an all-in 4-bet and the 4-bet line are the predecessor's tables, unchanged.

## Prior anchor

- Baseline: the engine's existing preflop answer; the option replaces it with a price at the node.
- Population weight: `HorseHoldemTournamentReraisedOpenerByClass.data.ts`, hands 2026-11-23 to 2026-12-19 00:00 Chicago, before the grade window (fit `server/scripts/holdem-tournament-reraised-opener-fit/fit6.py`); each player counted once in a cell, 10 players and no player over 30% (46 cells refused and priced by their parent); the call's realisation fitted on calls with play left, run-out luck removed. The tables pool every re-raiser (people are about 3% of re-raisers).
- Own record: not read (see 6 above).
- No unshown cards: at a decision the engine reads public actions, stacks and the deciding Horse's own cards against the measured tables.

## Evidence

One build, one grade (lane `rangeclass24/RUN-GRADE.sh "2026-12-22 00:00"`; verdict file copied whole):

```
lines 66641 (refused by the driver {'bounty_figures_missing': 211}), arm errors 0; option nodes in the job 8904; changed 3464, graded 3464; moves {'fold->all_in': 1165, 'fold->call': 723, 'call->fold': 606, 'call->all_in': 806, 'all_in->fold': 24, 'all_in->call': 132, 'all_in->all_in': 8}
replayed lines by pull group {'control': 5085, 'scope': 55675, 'near': 5881} (scope = the clean line, near = a raise and a later raise or all in off the clean line: every hand, control = 1 in 25.6 of the rest)
B0 replay part: option false vs absent differences 0: PASS (the repo flag-off check is recorded in LOG.md)
B2 scope: {'REPORTED_kept_answer_stood_or_off_seed_mix': 27}, errors 0: PASS
B3 chips from the decision onward: n 3464, mean +1.559 +/- 0.182; without the most frequent person (in 20 of the changed hands) n 3444, +1.559 +/- 0.182: PASS
B3 people present: n 95, +1.497 +/- 1.307; without the most frequent person n 75, +1.490 +/- 1.483: PASS
  reported fold->all_in: n 1165, +2.599 +/- 0.209
  reported fold->call: n 723, +0.436 +/- 0.128
  reported call->fold: n 606, +0.535 +/- 0.603
  reported call->all_in: n 806, +2.052 +/- 0.522
  reported all_in->fold: n 24, +5.509 +/- 3.685
  reported all_in->call: n 132, -0.390 +/- 0.684
  reported all_in->all_in: n 8, +0.000 +/- 0.000
  reported non-all-in re-raise: n 3003, +1.745 +/- 0.208
  reported all-in re-raise: n 461, +0.349 +/- 0.159
  reported size under 2.6x: n 519, +1.236 +/- 0.445
  reported size 2.6x to 3.4x: n 1796, +2.459 +/- 0.248
  reported size 3.4x and over: n 688, +0.266 +/- 0.538
  reported re-raiser a person: n 8, -7.535 +/- 8.257
  reported Horse-only hands: n 3369, +1.561 +/- 0.183
  reported stand-aside nodes (the handed answer stood, whatever it was): 336, of them option-off answer a non-all-in raise: 9
B3c strong hands (AA, KK, QQ, AKs, AKo) at the node: 964 nodes, changed 0, priced 0: PASS
B3b replaced option-off non-all-in 4-bets (raise->x): n 0, mean +nan +/- nan: reported, not judged (n < 50)
B4 realisation, held-out calls: n 1819, mean realised - predicted -0.491 +/- 0.474 bb: FAIL
B4b range, equity vs his real cards - equity the option used, priced non-all-in nodes: n 5304, mean -0.0030 +/- 0.0020 (limit 2 SE + 0.003); size class 0: n 692, -0.0015 +/- 0.0057; size class 1: n 2942, -0.0036 +/- 0.0027; size class 2: n 1670, -0.0028 +/- 0.0037 (limit 2 SE + 0.005): PASS
B5 prize zone: n 234, +1.243 +/- 0.767 (losses x the option's pairwise factor): PASS
B7 cost on 300 priced nodes: median on/off 0.755, p99 1.778, on median 0.97 ms (the law test's ratio is recorded in LOG.md): PASS
B8 determinism: nodes where off is one action over the seeds and on more than one: 0: PASS
B6 HVH-TRN2 restricted (the repo scorer): changed 93, fixed 40, newly wrong 35: PASS
B0 repo flag-off check (merge base vs build, full set): PASS (HORSE-FLAG-OFF VERDICT=CLEAN exit=0 (0 differences))
B1/B7/B8 law tests: PASS (Tests  34 passed (34))
H1 (pre-grade, held out Dec 14-18): PASS +0.0011 +/- 0.0011 n 18,826; H2: CENTRED +0.194 +/- 0.240 n 6,619 (rangeclass24/fit/out/heldout.txt)
VERDICT: Evidence NOT MET (B4 realisation, held-out calls)
```

Graded build and inputs: tree `32679ca6ad8`; driver `c52a46e2131f97f519dc41d238d5480116bffd3909018182f8d90ed4eddee0c6`; grader `ac01def125e51630f5cd3b9b0653a1652e1afbe7749e2f59f98246d80d3e9d9e`; fit `237a13a54def41f9710e41732124ac6cfbad7866940fe94c3c2c91c5a38c3208`; switch-state file `b23f2aadc1c697f5575b42e9694e0090b2739ed9833e2a8808f24e56a4f1f34f`.

Read after the grade (lane reraise25, never a second grade): over eight held-out days (Dec 14 - Dec 21) the call price reads -0.004 +/- 0.195 bb (n 11,773), so the failing day is noise around a price that is right on average; a two-sided 1 SE bar fails a right price 31.7% of the time. The cells do miss, in both directions.

Before the grade: pre-grade tests declared in the bars before they were run, fit to Dec 13 and tested on hands of Dec 14 - Dec 18 (Chicago), once: range calibration (his real class's equity minus the priced equity, priced population) +0.0011 +/- 0.0011 (n 18,826; limit 2 SE + 0.001), by the opener's strength band +0.0000 / +0.0021 / -0.0002, by players behind +0.0017 / -0.0006 / +0.0016, where the predecessor's table reads -0.0056 overall and -0.0191 on the top 5%; call centring (luck removed) +0.194 +/- 0.240 bb (n 6,619), -0.225 +/- 0.213 at stack-to-pot under 1.5 (n 3,185): centred. Lane record `rangeclass24/fit/out/heldout.txt`.

## Replay

- Replay: fixed 40; newlyWrong 12; changed 93; unchanged 5982; unjudged 14; set HVH-TRN2 full; scorer 6f27c1c445e; source placed verdict-only; arm on vs off; replayed 6075 of 7657; memory pooled
- Replay: fixed 40; newlyWrong 35; changed 93; unchanged 5982; unjudged 14; set HVH-TRN2 restricted; scorer 6f27c1c445e; source placed verdict-only; arm on vs off; replayed 6075 of 7657; memory pooled

## Tests

`server/src/engine/aHoldemTournamentReraisedOpenerIsPricedByHandClass.law.test.ts`: classes, scores, beta, every cell lookup, the tilted equities and the realisation against an independent calculation; every own cell keeps 10 players and no player over 30%; the table is calibrated by construction against its own fit sample at every level it is keyed on, through the pricing path, and the same check fails on card removal applied twice, on the association left out and on the ten-bin table; the predecessor's node tests under this switch (exact line, 721d1ef3 untouched, strong hands untouched on every seed, one answer per state or every handed answer untouched, seeds, off is off); precedence over all three predecessors; other nodes and cash untouched; cost against off and against the predecessor. The generic final-step law `aFinalStepOptionAnswerIsOneFunctionOfTheState` covers the option.

## Off Status

- Off status: dead. Its one grade (2026-12-22) failed B4; superseded by holdemTournamentReraisedOpenerAllInIsRobustlyPriced.
