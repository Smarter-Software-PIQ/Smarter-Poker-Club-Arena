# horsePostflopValueIsPricedPerCaller: Authority For The Live Switch

**State: OFF (default OFF in source, never switched).** Registered by its declaration (`server/src/engine/horseOptions/declared/horsePostflopValueIsPricedPerCaller.json`) and register migration; default OFF in source, read `=== true`; PLO4/PLO5 cash and NLH cash, Lightning and tournaments, flop, turn and river only. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5; Evidence NOT MET for NLH: not graded yet.** Stage 2c of the owner's standing ruling that no Horse decision is decided by a random draw (stage 1: `horseBluffIsPricedNeverRolled`; stage 2: `horsePostflopIsPricedNeverRolled`; stage 2b: `horsePostflopFlipsAreDecidedByConvergedEv`; all Evidence NOT MET). Built 2026-12-13 (lane lead-20, worker nocoin2c, branch `agent/plo-lead20/nocoin2c`) on stage 2b's code. Its bars were written and hashed on Dec 13 before any grade data existed; the one grade runs later on hands dealt from Dec 14 00:00 Chicago (lane record `plo-lead16-01BNteGa/nocoin2c/`, `BARS.md`, `job/grade.sh`). Nothing is switched on by the change that adds it; this file does not authorize switching it on. **Preflop is not touched (stage 3, still owed).**

## The Defect It Answers

Stage 2b removed the bluff and close-EV draws but, by its scope, left the value sites rolling: on its grade days (Dec 11 and Dec 12) the postflop flips with a person in the hand fell only from 574 to 230 nodes, and 206 of the 230 left (89.6%) were value sites. Stage 2 had priced those sites and failed; its read-only diagnosis (lane record `nocoin20d`) named the faults this option rebuilds:

- the fallback value price put the Horse's equity against ALL opponents into a ONE-caller payoff: multiway it checked 40 of 63 hands at a mean equity of 0.422 against a fair share of 0.325;
- the fold share came from one model and the equity when called from another, so 27 of 130 measured-range verdicts implied more than 100% equity against the folding part;
- the PLO value source switched on the prices of `omahaValueRollIsPriced`, itself Evidence NOT MET in both PLO games;
- the predicted equity when called was not recorded for every source, so it could not be checked against showdowns.

## What It Does

When `opts.horsePostflopValueIsPricedPerCaller === true` (default OFF; off, nothing below is evaluated), postflop only (`HorsePostflopValueIsPricedPerCaller.ts`):

- It implies NO other option. It runs stage 2b's parts under its own name and receipts: the rolled bluff sites priced as stage 1 prices them (the size inside the engine's own band by that price), the main postflop equity converged (3x its budget, node-keyed stream), and the V38 close decisions taken at the highest converged EV (no draw, no tie rule, no passive default).
- Value sites, priced instead of rolled: the lead (V1), the slowplay (V2), the river third barrel of a weak made hand (V3, both tiers), the dangered check (V4), the multiway dominated-flush check (V15), the river block bet (V6), the river overbet against the monster bet (V12), thin value (V7) and the value raise facing a bet (V8); and the sizes of the monster, strong, thin, block and raise bets: each the best-priced position (low end, midpoint, high end) of the engine's own band.
- The price: ONE range model per live opponent. Holdings are sampled on this board from the unseen cards (a node-keyed stream of its own), each with the Horse's equity against it and a strength (its share against the other holdings over sampled run-outs, made hands and draws alike). The opponent's range is that sample weighted `exp(theta x strength percentile)`, theta set so the Horse's equity against it is the engine's converged equity (heads-up) or its n-th root (n opponents). His fold share to the wager (stage 1's fold model on his measured record) folds the WEAKEST part of that same weighted range; the equity when he calls is the Horse's equity against the rest. Both are averages over one range, so the equity against the folding part is always inside 0..1.
- The payoff counts every set of callers: a set S calls with probability `prod(1 - f_i) prod(f_j)`, the Horse's equity against S is the product of his equities against each continuing range, each caller adds the wager (capped at his stack). `EV(bet) = sum_S P(S) [S empty: P; else eq_S (P + C + k_S + sum k_i) - (C + k_S)]` against `EV(check) = eq P` or `EV(call) = eq (P + C) - C`. The bet is made at the best-priced size exactly when it is worth more; an exact floating-point tie keeps the bet. No tie band, no passive default.
- Every value verdict records its predicted equity when called and its source (`measured_fold`: every live opponent has a measured fold record; `anchor_fold`: the fold model's prior anchor for at least one) in the decision trace and in a per-hand receipt `horse_postflop_value_priced_per_caller_eqc_<source>_<equity to 0.05>`.
- No `omahaValueRollIsPriced` price is read. No rule is keyed to any player; no identity input, no person-vs-Horse label, no unshown card, no clock.

Not covered, and still owed under the owner's ruling: **stage 3 (preflop)**, every preflop draw; postflop, the facing-bet semi-bluff raise tables, the V53 pressure raise, the PLO trap hashes (t1, t2, t3: card-keyed, the same on every seed) and general size jitter outside the priced sites.

## Prior anchor

- Baseline: the equilibrium fold `s / (P + s)` of the wager (stage 1's bluff price) and the engine's own converged equity, which the range model is tilted to match.
- Population weight: PLO4/PLO5 turn and river fold: the per-player people fold table stage 1 reads. No new measured table is added by this option.
- Own record: the opponent's durable fold-to-a-first-postflop-bet counters (`HorseMind.foldToBetCountersOf`), as in stage 1.
- No unshown cards: public actions, the deciding Horse's own cards, its equity estimate and holdings sampled from the cards it cannot see.

## What Was Measured

- Laws: `server/src/engine/aHorsePostflopValueIsPricedPerCaller.law.test.ts` (11) and `server/src/engine/aHorsePostflopValueIsPricedPerCallerIsFast.law.test.ts` (ratio <= 4, telemetry off and on).
- Development (the census day Dec 10, grade3's job of 4,301 nodes, 20 seeds; not the grade): postflop flips with a person in the hand 183 nodes off -> 62 with stage 2b -> 7 with this option; all postflop 345 -> 128 -> 25; 3,056 preflop nodes, 0 differences; the largest priced-site trail 7.6e-16 bb; value verdicts on the first seed 325 (measured_fold 305, anchor_fold 20); of 893 seed-stable postflop nodes 4 changed, each with a recorded EV gain.
- Redraw control on this build's base engine, before the grade: see BARS.md of the lane record (G6).

## Grade

Not run yet. One grade, by `job/grade.sh <end date>` of the lane record, on hands dealt from 2026-12-14 00:00 Chicago; the bars (G0 to G9) and their sha256 are in the lane record's `BARS.md`, hashed on Dec 13 before any of those hands existed.

## Replay

- Replay: NOT RUN (the audited sets HVH48-A, B and D are replayed once inside the grade, job/grade.sh, after the window is complete)

## Off Status

- Off status: booked 2026-12-27. lead23/run-nocoin2c.sh; needs 30 anchor folds (7 on 2026-12-18).
