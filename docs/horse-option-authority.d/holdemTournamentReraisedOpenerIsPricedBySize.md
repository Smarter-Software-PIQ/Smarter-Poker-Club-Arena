# holdemTournamentReraisedOpenerIsPricedBySize: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261220194418_horse_option_register_reraised_opener_priced_by_size`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/reraise22/BARS.md`, sha256 `596514fa25bc2a01...`; amendments `reraise22/BARS-AMEND-1.md` `8435d939...` and `reraise22b/BARS-AMEND-2.md` `9b9808f9f3447...`, the second hashed before the last code change and before any window hand was read), on hands dealt from 2026-12-19 00:00 Chicago; one grade runs once from `reraise22b/job/grade.sh` through the lane's grade guard. Nothing here claims MET.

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

Not graded. Follow-up with the opener's position level (proposed amendment `rangefix24/BARS-AMEND-3.md`, sha256 `6d5612b6...`): the same B4d test on the refitted table reads +0.160 +/- 0.240 bb overall, -0.272 +/- 0.213 at stack-to-pot under 1.5 (n 6,619 / 3,185): centred. Pre-grade test B4d of the first build (declared in BARS-AMEND-2 before it was run): the luck-removed table fitted to Dec 13, tested on the 6,619 opener calls with play left of Dec 14 - Dec 18 (Chicago): +0.154 +/- 0.240 bb overall, -0.290 +/- 0.214 at stack-to-pot under 1.5 (n 3,185): centred (both within 2 SE). Raw (with run-out luck): +0.009 +/- 0.272 and -0.416 +/- 0.271. Bars B0-B8 of reraise22/BARS.md unchanged, plus B3b, B4b and B3c (0 changed or priced decisions with AA, KK, QQ, AKs, AKo).

## Replay

- Replay: NOT RUN (no audited set of opener-facing-a-re-raise decisions with both hands exists in the repo; the lane's one grade replays the window and the HVH-TRN2 set inside it)

## Tests

`server/src/engine/aHoldemTournamentReraisedOpenerIsPricedBySize.law.test.ts`: the exact line and the 721d1ef3 limp-re-raise passing through untouched (the predecessor prices it); strong hands passing through untouched for every handed answer and on every seed through `HorseLogic.decide`; the arithmetic, size class, cells and stand-aside test against an independent calculation; one answer per state or every handed answer untouched; seeds; off is off; precedence over both predecessors; other nodes and cash untouched; the cost law. The generic final-step law `aFinalStepOptionAnswerIsOneFunctionOfTheState` covers the option.
