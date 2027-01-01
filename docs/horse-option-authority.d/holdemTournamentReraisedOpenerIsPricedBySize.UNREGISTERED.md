# holdemTournamentReraisedOpenerIsPricedBySize: Authority For The Live Switch

**Retired on 2026-12-28** (lead-28): the option, its code, its switch name and its own law are gone. This page stays as the record of its grade; files it names that are gone are in the repository's history at e730142ce1df.

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261220194418_horse_option_register_reraised_opener_priced_by_size`. **Evidence NOT MET**: graded once (2026-12-21 4:27 AM Chicago, window 2026-12-19 00:00 to 2026-12-21 00:00 Chicago, graded tree c769f2eac96c, the head of the follow-up #13814; its nine files are identical in the merged commit `25dacfa4d8e`) and it fails one bar, B4b range: the Horse's equity against the re-raiser's real cards minus the equity the option used, on priced non-all-in nodes, -0.0105 +/- 0.0014 (n 10,916), outside its limit (2 standard errors + 0.003) in every size class. Every other graded bar passed (B0 replay part and the repo flag-off check, 0 differences; B2 scope; B3 chips from the decision onward +1.384 +/- 0.129 bb, n 7,125, people present +1.555 +/- 0.745, n 162; B3c strong hands 0 changed of 1,815; B4 realisation on 3,765 held-out calls +0.060 +/- 0.344 bb; B5 prize zone +1.122 +/- 0.427, n 497; B6 HVH-TRN2 restricted 39 fixed, 35 newly wrong; B7 cost; B8 determinism; the law tests 31 of 31). The record stands as NOT MET: bars are not re-read after a grade; its successor `holdemTournamentReraisedOpenerIsPricedByHandClass` (#13844) is a new option graded on fresh hands. A first run of this grade at 1:14 AM was a tool crash (the flag-off scratch folder was missing), not a grade: it wrote no verdict and was not counted. Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/reraise22/BARS.md`, sha256 `596514fa25bc2a01...`; amendments `reraise22/BARS-AMEND-1.md` `8435d939...` and `reraise22b/BARS-AMEND-2.md` `9b9808f9f3447...`, the second hashed before the last code change and before any window hand was read), on hands dealt from 2026-12-19 00:00 Chicago; one grade runs once from `reraise22b/job/grade.sh` through the lane's grade guard. Nothing here claims MET.

Built 2026-12-18 by lane lead-23 worker reraise22 and finished 2026-12-20 by lead-24 worker reraise22b, the successor of `holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer` (#13561, graded once 2026-12-18 on Dec 17 hands: chips +1.287 +/- 0.216 bb per changed decision, n 3,074, but NOT MET on scope, one limp-re-raise priced, and on the realisation bar, -0.849 +/- 0.617 bb, n 1,228). Diagnosis: lane records `reraise22/WHY.md`, `reraise22/DROP.md` and `docs/horse-root-causes.d/the-reraised-opener-priced-a-limp-reraise-and-a-lucky-realisation.md`.

## What It Does

No Limit Hold'em tournaments, preflop, not All-In-Or-Fold: the Horse made the one first-in raise, another player re-raised (all in or not), everyone else folded, and the Horse is to act. A priced node is answered with the best of fold, call (where legal) and all in (offered only at 40 big blinds effective or less and never where the call ends the betting), ties fold, then call, then all in, in one canonical form whatever answer it is handed. A non-all-in raise is never made.

1. **The exact public line only.** Folds, the Horse's one raise, folds, one re-raise, folds. A limp, call, completion, check or further raise before the decision (the re-raiser's own earlier limp included) puts the decision outside the node: the handed answer passes through untouched. The predecessors read `preflopRoles`, a map by seat in which a limper who re-raises loses his limp.
2. **Aces, kings, queens and ace-king are never touched.** The handed answer stands, whatever it is, with no priced verdict (the predecessor replaced those 4-bets with a call at -6.1 +/- 2.2 bb each, n 182).
3. **The re-raise size keys the range and the fold to an all in.** Re-raise-to over open-to, three classes (edges 2.6 and 3.4).
4. **The opener's position keys the range under the size** (follow-up, lead-24 worker rangefix24, 2026-12-20): the number of players who acted after the Horse's open (each folded or made the re-raise), three classes (3 or fewer, 4-5, 6 or more). Re-raisers re-raise far tighter against an early open, and the Horse's strong hands are mostly early opens; without this level the range was too weak exactly when the Horse was strong (held out, before the grade window: equity offset +0.022 / -0.012 / -0.033 by class without it, -0.002 / -0.008 / -0.010 with it).
5. **It stands aside where the engine's own non-all-in 4-bet line is measured to be worth more** (mean - 2 SE of its realised value over the pot, by depth and hand tier, times the pot, beats the best priced answer): the handed answer is returned untouched, a test on the state alone.

## Prior anchor

- Baseline: the engine's existing preflop answer; the option replaces it with a price at the node.
- Population weight: `HorseHoldemTournamentReraisedOpener.data.ts`, hands 2026-11-23 to 2026-12-19 00:00 Chicago, before the grade window; each player counted once in a cell, 10 players and no player over 30%, pulled toward the parent with the weight of 20 players. Each re-raise is counted as the prior before card removal (the engine removes the Horse's cards itself). The call's realisation is fitted on calls with play left, on results with the all-in run-out luck removed. The tables pool every re-raiser (people are about 3% of re-raisers); the 4-bet line is measured on Horse re-raisers.
- Own record: the re-raiser's own record stretch of the predecessor is kept unchanged (inert in both graded windows).
- No unshown cards: at a decision the engine reads public actions, stacks and the deciding Horse's own cards against the measured tables.

## Evidence

One build, one grade (lane `rangefix24/RUN-GRADE.sh "2026-12-21 00:00"`, launched by the lane lead through the lane's grade guard; the run that counts started 3:24 AM and finished 2026-12-21 4:27 AM Chicago, guard status CLEAN: job exit 0, no sub-step failed, every expected output has rows; verdict file `rangefix24/job/runs/end-2026-12-21_00-00/verdict.txt`, copied whole):

```
lines 133649 (refused by the driver {'bounty_figures_missing': 390}), arm errors 0; option nodes in the job 17741; changed 7125, graded 7125; moves {'call->all_in': 1742, 'fold->all_in': 2515, 'fold->call': 1422, 'call->fold': 1150, 'all_in->call': 258, 'all_in->fold': 23, 'all_in->all_in': 15}
replayed lines by pull group {'scope': 111739, 'control': 9684, 'near': 12226} (scope = the clean line, near = a raise and a later raise or all in off the clean line: every hand, control = 1 in 25.6 of the rest)
B0 replay part: option false vs absent differences 0: PASS (the repo flag-off check is recorded in LOG.md)
B2 scope: {'REPORTED_kept_answer_stood_or_off_seed_mix': 63}, errors 0: PASS
B3 chips from the decision onward: n 7125, mean +1.384 +/- 0.129; without the most frequent person (in 21 of the changed hands) n 7104, +1.381 +/- 0.129: PASS
B3 people present: n 162, +1.555 +/- 0.745; without the most frequent person n 141, +1.442 +/- 0.826: PASS
  reported call->all_in: n 1742, +1.348 +/- 0.369
  reported fold->all_in: n 2515, +2.632 +/- 0.141
  reported fold->call: n 1422, +0.326 +/- 0.118
  reported call->fold: n 1150, +0.243 +/- 0.437
  reported all_in->call: n 258, +0.259 +/- 0.326
  reported all_in->fold: n 23, +3.562 +/- 3.722
  reported all_in->all_in: n 15, +0.000 +/- 0.000
  reported non-all-in re-raise: n 6247, +1.545 +/- 0.145
  reported all-in re-raise: n 878, +0.238 +/- 0.130
  reported size under 2.6x: n 1061, +1.648 +/- 0.303
  reported size 2.6x to 3.4x: n 3705, +2.118 +/- 0.172
  reported size 3.4x and over: n 1481, +0.039 +/- 0.378
  reported re-raiser a person: n 19, +2.588 +/- 2.559
  reported Horse-only hands: n 6963, +1.380 +/- 0.130
  reported stand-aside nodes (the handed answer stood, whatever it was): 650, of them option-off answer a non-all-in raise: 12
B3c strong hands (AA, KK, QQ, AKs, AKo) at the node: 1815 nodes, changed 0, priced 0: PASS
B3b replaced option-off non-all-in 4-bets (raise->x): n 0, mean +nan +/- nan: reported, not judged (n < 50)
B4 realisation, held-out calls: n 3765, mean realised - predicted +0.060 +/- 0.344 bb: PASS
B4b range, equity vs his real cards - equity the option used, priced non-all-in nodes: n 10916, mean -0.0105 +/- 0.0014 (limit 2 SE + 0.003); size class 0: n 1379, -0.0106 +/- 0.0041; size class 1: n 6016, -0.0102 +/- 0.0019; size class 2: n 3521, -0.0110 +/- 0.0025 (limit 2 SE + 0.005): FAIL
B5 prize zone: n 497, +1.122 +/- 0.427 (losses x the option's pairwise factor): PASS
B7 cost on 300 priced nodes: median on/off 0.755, p99 1.713, on median 0.64 ms (the law test's ratio is recorded in LOG.md): PASS
B8 determinism: nodes where off is one action over the seeds and on more than one: 0: PASS
B6 HVH-TRN2 restricted (the repo scorer): changed 93, fixed 39, newly wrong 35: PASS
B0 repo flag-off check (merge base vs build, full set): PASS (HORSE-FLAG-OFF VERDICT=CLEAN exit=0 (0 differences))
B1/B7/B8 law tests: PASS (Tests  31 passed (31))
B4d (pre-grade, BARS-AMEND-2 definition, follow-up table per rangefix24/BARS-AMEND-3): CENTRED, rangefix24/fit/out/b4d.txt
VERDICT: Evidence NOT MET (B4b range, equity vs his real cards - equity the option used, priced non-all-in nodes)
```

Graded build and inputs (the run's `tree.txt`): tree `c769f2eac96c8b185421f27a74bc734bfa0203d9`; window 2026-12-19 00:00 to 2026-12-21 00:00 Chicago; bars `596514fa` + amendments `8435d939`, `9b9808f9`, `6d5612b6`; driver `831a19929bcb0e9b507275c5b67e4d38d04276b0005464e8047d981c7ec7ddc2`; grader `84c1693aea5562c90af09dd6e5b6b76eeffbfec75328b146cafd3cefa39c1e32`; fit `6c03605586b8122edb14f42cc729ca25ac0c0afb967681cb44e6cef2009ff563`; switch-state file `649930eb9efa8bd3bc2c407a45dff92d05e14b1aad029dec7d1621d20856a581`. The first run of the same command (1:14 AM) replayed the window and then stopped when the repository flag-off check refused a scratch folder that did not exist: a tool crash, no verdict, not a grade (moved aside as `runs/crashed-end-2026-12-21_00-00`). B4b was expected at risk before the grade (BARS-AMEND-2 and rangefix24: about -0.007 to -0.009 in sample); it read -0.0105: the Horse's equity against the re-raiser's real cards is about one point lower than the equity the option priced with, in every size class, so the re-raiser's range the option uses is still a little too weak even with the opener's position level (the per-hand-class model of #13844 is the successor built for this).

Before the grade:

Not graded. Follow-up with the opener's position level (proposed amendment `rangefix24/BARS-AMEND-3.md`, sha256 `6d5612b6...`): the same B4d test on the refitted table reads +0.160 +/- 0.240 bb overall, -0.272 +/- 0.213 at stack-to-pot under 1.5 (n 6,619 / 3,185): centred. Pre-grade test B4d of the first build (declared in BARS-AMEND-2 before it was run): the luck-removed table fitted to Dec 13, tested on the 6,619 opener calls with play left of Dec 14 - Dec 18 (Chicago): +0.154 +/- 0.240 bb overall, -0.290 +/- 0.214 at stack-to-pot under 1.5 (n 3,185): centred (both within 2 SE). Raw (with run-out luck): +0.009 +/- 0.272 and -0.416 +/- 0.271. Bars B0-B8 of reraise22/BARS.md unchanged, plus B3b, B4b and B3c (0 changed or priced decisions with AA, KK, QQ, AKs, AKo).

## Replay

- Replay: fixed 39; newlyWrong 12; changed 93; unchanged 5982; unjudged 15; set HVH-TRN2 full; scorer 6f27c1c445e; source placed verdict-only; arm on vs off; replayed 6075 of 7657
- Replay: fixed 39; newlyWrong 35; changed 93; unchanged 5982; unjudged 15; set HVH-TRN2 restricted; scorer 6f27c1c445e; source placed verdict-only; arm on vs off; replayed 6075 of 7657

## Tests

`server/src/engine/aHoldemTournamentReraisedOpenerIsPricedBySize.law.test.ts`: the exact line and the 721d1ef3 limp-re-raise passing through untouched (the predecessor prices it); strong hands passing through untouched for every handed answer and on every seed through `HorseLogic.decide`; the arithmetic, size class, cells and stand-aside test against an independent calculation; one answer per state or every handed answer untouched; seeds; off is off; precedence over both predecessors; other nodes and cash untouched; the cost law. The generic final-step law `aFinalStepOptionAnswerIsOneFunctionOfTheState` covers the option.

## Off Status

- Off status: dead. Its one grade (2026-12-21) failed B4b; superseded by holdemTournamentReraisedOpenerIsPricedByHandClass.
