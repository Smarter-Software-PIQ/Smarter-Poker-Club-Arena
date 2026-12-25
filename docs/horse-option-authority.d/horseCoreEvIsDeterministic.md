# horseCoreEvIsDeterministic: Authority For The Live Switch

**State: OFF (default OFF in source, never switched).** Registered by migration `20261206204503_horse_option_register_mathcore_deterministic`; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on` across PLO4/PLO5 cash and NLH cash, Lightning, and tournaments. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5; Evidence NOT MET for NLH.** Built on explicit owner order (2026-12-06 13:20 CST Mandate #1: "INSURE THAT ANY AND ALL DECISIONS ARE COMING FROM THE 'MATH BASED CORE ENGINE' AND NOT BY RANDOMNESS EVER"). Ships dark; this file does not authorize switching the option on before live shadow / offline grading meets all required bars. Real-hand grade 2026-12-11 (lane lead-18, bars f3b468bd; see "Real-Hand Grade 2026-12-11"): Evidence NOT MET.

Built 2026-12-06 (Horse Swarm Builder #5, branch `agent/horse-mathcore-deterministic-ad3eb4de`).

## The Defect It Answers

After the December 3 roll census (`#12660`), core EV pricing and preflop/postflop decision paths still carried live coin flips, wall-clock hourly mood drift, random sizing/strength jitter, and 22+ previously un-censused hidden hash-unit rolls:

1. `HorseEvEngine.evaluateSpot` (`V38-mix`): mixed near-indifference candidates via `spot.rand()` inside `MIX_WINDOW_POT` (0.08 pot), causing non-deterministic action flips across seeds (including the sole remaining seed-moving node `613/614` in bomb-pot v4).
2. `HorseEvEngine.riverCallVerdict` (`V38-river-call-band`) and `HorseLogic.decidePreflopV7Glue` (`V38-pf-call-band`): flipped a coin via `rand()` / `fastRandom()` within `+/-0.015` equity of the call price (55.5 action flips/day for `V38-pf-call-band`, the #1 flip source in the Dec 5 census recount).
3. `HorsePersona.resolveIndifferenceTieBreak`: added `+/-0.02 BB` hash jitter from `(handKey, street)` inside the indifference tie-break band.
4. `HorseLogic.moodOf` (`V9-hourly-mood`): hashed `userId + Math.floor(Date.now() / 3_600_000)` to drift `bluffFreq` (`+/-12%`) and `aggression` (`+/-4%`) with wall-clock time on every decision.
5. `HorseLogic.snapFraction` (`V9-snap`) and `decidePreflopV7Glue` (`V7-strength-jitter`): added `+/-4%` pot size jitter and `+/-3%` preflop strength jitter via `fastRandom()` (34.1 action flips/day).
6. `HorseLogic.v87SpotUnit` / `unit87` (17 live NLH sites) and `HorsePersona.followsSolver`: ran `personaHash(...) %` coin flips outside the prior AST census scanner.
7. `HorseLogic.omahaValueSizeIsUnreadableRule`, `omahaStrongHandSlowplayMixRule`, and `HorseOmahaPricedWiring.mixTakesLower`: called `omahaSlowplayUnit(saveFastRandom(), ...)`, leaking PRNG stream-position randomness into PLO nut sizing and mixing.
8. Remaining live preflop `NASH-call` (`decidePreflopV7Glue`), 8 live postflop action rolls (`NLH-overbet-value`, `V53-river`, `R8ft-semibluff-raise`, `R8gen-raise`, `ucr-checkraise-bluff`, `u28-river-raise-bluff`, `R8pump-raise`, `CALLDOWN-mix`), and 14 live postflop sizing jitter sites (`NUT-size`, `GTO-size`, `NLH-overbet-size`, `VALUE-size`, `V7-size`, `V86-value-size`, `V53-size`, `CBET-size`, `V8-raise-size`, `R8ft-size`, `R8gen-size`, `ucr-size`, `u28-size`, `R8pump-size`): still called `fastRandom()` or `v86Hash01(...)` even when `horseCoreEvIsDeterministic === true`.

## What It Does

When `opts.horseCoreEvIsDeterministic === true` (default OFF; 100% byte-identical when OFF):

- `HorseEvEngine.evaluateSpot`: strict deterministic `argmax EV`, breaking exact mathematical ties (`< 1e-9`) canonically by `check > call > bet > raise > fold` (smaller wager on identical kind), with zero `spot.rand()` call.
- `HorseEvEngine.riverCallVerdict`: strict deterministic `evCall >= 0`, with zero `+/-0.015` band coin flip.
- `HorseLogic.decidePreflopV7Glue` (`V38-pf-call-band`, `NASH-call`, `NASH-push`, `NASH-call2`): strict deterministic `gap38 >= 0` and deterministic `>= 0.5` Nash thresholds, with zero `fastRandom()` call.
- `HorsePersona.resolveIndifferenceTieBreak`: `jitter = 0`, zero `+/-0.02 BB` hash perturbation.
- `HorseLogic.moodOf` (`decideInternal`): neutral `0.5` (`bluffMod = 1.0`, `aggroMod = 1.0`), zero hourly `Date.now()` clock drift.
- `HorseLogic.snapFraction` (`V9-snap`) and `V7-strength-jitter`: zero `+/-4%` pot size jitter and zero `+/-3%` preflop strength jitter.
- `HorseLogic.unit87` (17 NLH sites): deterministic neutral `0.5` threshold/midpoint instead of `personaHash % 10000 / 10000`, and `followsSolver` returns deterministic `true`.
- `HorseLogic.omahaValueSizeIsUnreadableRule` / `omahaStrongHandSlowplayMixRule` / `HorseOmahaPricedWiring.mixTakesLower`: deterministic neutral midpoint `0.5` / `false` with zero `saveFastRandom()` read and zero `omahaSlowplayUnit` FNV hash draw.
- `HorseLogic.decidePostflop` remaining action & sizing rolls: deterministic polarized nut/equity check `(nutClass15 || cat >= 7) && equity >= 0.92` for `NLH-overbet-value`, deterministic `>= 0.5` thresholds for `V53-river`, `R8ft-semibluff-raise`, `R8gen-raise`, `ucr-checkraise-bluff`, `u28-river-raise-bluff`, `R8pump-raise`, and `CALLDOWN-mix`, and exact deterministic midpoints (`base + span * 0.5`) across all 14 postflop sizing jitter sites (`NUT-size`, `GTO-size`, `NLH-overbet-size`, `VALUE-size`, `V7-size`, `V86-value-size`, `V53-size`, `CBET-size`, `V8-raise-size`, `R8ft-size`, `R8gen-size`, `ucr-size`, `u28-size`, `R8pump-size`) plus `MONSTER-size` / `MONSTER-size2`, with zero `fastRandom()` or `v86Hash01` calls.

Public actions and own cards only; zero unshown opponent cards; zero identity keys; zero new random draws; exact per-hand receipt `horse_core_ev_deterministic_decided` mapped in `HorseHandOptionReceipts.ts`.

## What Was Measured

- Determinism law (`server/src/engine/aHorseCoreEvIsDeterministic.law.test.ts`): proves 100% identical decisions across 50 random seeds AND across 24 wall-clock hours on every covered path (evaluateSpot V38-mix, riverCallVerdict, V38-pf-call-band, NASH-call/push/call2, resolveIndifferenceTieBreak, moodOf 24-hour stability, snapFraction & strengthJitter, unit87 17 NLH sites, followsSolver, omahaValueSizeIsUnreadable / omahaSlowplayUnit / mixTakesLower, and all 8 postflop action rolls + 14 postflop sizing jitter sites with zero RNG stream consumption), plus exact flag-off identity.
- Cost law (`server/src/engine/aHorseCoreEvIsDeterministicIsFast.law.test.ts`, limit `ratio <= 4`): removes random/hash/clock mixing work without adding sampling or loops.
- Flag-off check (`scripts/ops/horse-flag-off-check.sh origin/main HEAD --set full`): 0 / 28,000 differences.
- Hardened roll census (`server/src/engine/everyHorseDecisionRollIsDeclared.law.test.ts` and `everyOmahaRandomBetDrawIsDeclared.law.test.ts`): AST scanner extended to uncover 56 pre-existing hidden hash/clock/jitter/persona-dial Class-A sites (baseline frozen and shrink-only at `212 + 3 = 215`), with `NASH-call`, `NASH-push`, `NASH-call2`, `MONSTER-size`, `MONSTER-size2`, and all 22 postflop action & sizing jitter sites synced to name `horseCoreEvIsDeterministic`.

## Prior anchor

- Baseline: unchanged EV calculations, people priors, opponent records, and equilibrium anchors on every street and game; this option only removes stochastic mixing, hash/clock drift, and random jitter on top of the already computed EVs.
- Population weight: unchanged; adds no population table or fit.
- Own record: unchanged; reads no new opponent record or identity.
- No unshown cards: public actions and the deciding Horse's own cards only.

## Real-Hand Grade 2026-12-11 (lane lead-18 worker grade3; bars sha256 f3b468bd94041a39cb1e246602b053021d3cd3b6768a235bc92620ba5284c655, written and hashed before any data)

One grade of the code on origin/main eb1efa4bb9a (the option's files and HorseLogic/HorseEval/HorsePreflop are unchanged on 7376ecf4718). Lane record: `plo-lead16-01BNteGa/grade3/A-nocoinflip/` (BARS.md, out/scoreA.json, census-table.md). Slice: every voluntary Horse decision of has_human hands created 2026-12-10 06:00Z to 2026-12-11 06:00Z (Chicago Dec 10), PLO5 cash, PLO4 cash, NLH cash and NLH tournaments, capped at 1,200 nodes a game by hand hash: 4,294 nodes replayed (7 refused: bounty figures missing), memory as of each decision (history, bet read with --betread-hand-asof, as-of HUD, --bounty-asof), the live switch rows of 2026-12-11 14:16Z, seeds 101-110 through the harness, arms off / this option / the three no-coin-flip options together (horseCoreEvIsDeterministic + preflopDecisionIsDeterministic + horseEstimatesAreSeededPerNode).

- A1 determinism (covered nodes = this option's receipt in any seed; same action and size in all 10 seeds): 103 of 269 covered nodes still vary: NOT MET. Off arm: 984 of 4,294 nodes vary; this arm: 743; the three together: 302 (220 of them covered).
- A2 chips vs the mixed baseline (inverse-probability estimate of EV(this arm's action) - EV(off mix) from the realised chips of the live roll, at off-seed-dependent nodes whose live action is in the off mix): +0.10 +/- 1.93 bb (n 780), bar mean - 2 SE >= 0: NOT MET. Without the dominant player +1.24 +/- 1.93 bb (n 562); dominant player only -2.83 +/- 4.78 bb (n 218); people in the hand -1.15 +/- 2.18 bb (n 496); Horses only +2.28 +/- 3.69 bb (n 284). Unmatched live actions 63.
- A2b changed decisions, chips from the decision onward (valued when one modal action folds and the live action continued): -15.65 +/- 9.21 bb (n 24), bar mean + 2 SE >= 0 with n >= 30: NOT JUDGEABLE. Unvalued changes by kind: raise>raise 65, check>raise 43, call>raise 13, call>fold 11, fold>call 7, fold>raise 3, raise>call 2, raise>check 2, jam>raise 1, raise>jam 1.
- A3 no new exploit (a value-only bettor beats a deterministic call-at-indifference rule, a bluffer beats a deterministic fold; sparring.sh, 2,000 pairs a cell, seed 20261211, BASE = the live rows): MET (PLO: every cell within 2 SE: value-only PLO5 +31.4 +/- 15.9, PLO4 -10.2 +/- 13.2; bluffer PLO5 +4.9 +/- 25.6, PLO4 +2.2 +/- 19.5 bb/100, + = the exploiter won more off the deterministic Horses than off the mix); NLH NOT JUDGEABLE (no NLH sparring harness).
- A4 speed: cost law passes 5 of 5 runs (the law prints no ratio; limit 4); replay per-decision time, median of 3 runs of a fixed 309-node subset: p50 on/off 0.95, p99 on/off 0.74: MET.
- A5 audited scorer rows (memory off, seeds 1,7,42; rows below): HVH48-A 1 fixed / 7 newly wrong: NOT JUDGEABLE (judged 8 < 10); HVH48-B 0 fixed / 7 newly wrong: NOT JUDGEABLE (judged 7 < 10); HVH48-D 1 fixed / 19 newly wrong: NOT MET; HVH-TRN2 restricted 3 / 27: NOT MET.
- A6 flag-off identity: holds on main (latest recorded 0 differences of 34,254, PR #13154 check 2026-12-11 05:56Z); not re-run.

**Verdict: Evidence NOT MET** (A2 fails in every game; A1 fails; A5 fails; A3 not judgeable in NLH).

The three options together leave 302 of 4,294 people-present decisions that still change with the seed (about 950 action flips and 720 size-only flips a day across the four games, against 2,590 and 1,900 with all three off). What still rolls with all three on: the flop/turn bluff table (`ft_bluff_baseline_*`, census R1), the river bluff table (R2/R3), the barrel-plan intent (R6, `v39_outlook_recorded` / `plan_fingerprint_recorded`), the NLH open-size band in tournaments (`v74_nlh_open_size`: preflopDecisionIsDeterministic covers cash tables only) and Monte Carlo estimates where no node frame is entered. Hand ba4d147f (2026-12-10 12:41 PM CST, AJo calling a 41.6 bb turn overbet jam, `v20_commit_bar`): with memory as of the decision every arm, off included, calls in 10 of 10 seeds, so on main it is a deterministic call below the price measured in trn-streets/REPORT.md, not a roll; the flop and turn decisions before it in that hand still flip in every arm.

Census of decisions that depend on a draw (people-present nodes, Dec 10; per day scaled from the capped slice to all people-present Horse decisions of that day; action flips / size-only flips):

| game      | street  | nodes graded | per day (people present) | OFF: action flips / size-only flips per day | core        | pf          | est         | all three on |
| --------- | ------- | ------------ | ------------------------ | ------------------------------------------- | ----------- | ----------- | ----------- | ------------ |
| nlh_cash  | flop    | 202          | 650                      | 212 / 68                                    | 209 / 29    | 212 / 68    | 174 / 74    | 161 / 10     |
| nlh_cash  | preflop | 815          | 2623                     | 267 / 373                                   | 45 / 441    | 0 / 0       | 267 / 373   | 0 / 0        |
| nlh_cash  | river   | 67           | 216                      | 42 / 48                                     | 35 / 16     | 42 / 48     | 23 / 55     | 23 / 13      |
| nlh_cash  | turn    | 119          | 383                      | 151 / 42                                    | 138 / 13    | 151 / 42    | 142 / 42    | 116 / 10     |
| nlh_tourn | flop    | 103          | 924                      | 269 / 90                                    | 269 / 18    | 269 / 90    | 188 / 126   | 152 / 9      |
| nlh_tourn | preflop | 993          | 8907                     | 404 / 601                                   | 90 / 646    | 404 / 601   | 404 / 601   | 90 / 646     |
| nlh_tourn | river   | 34           | 305                      | 45 / 27                                     | 36 / 18     | 45 / 27     | 36 / 27     | 36 / 0       |
| nlh_tourn | turn    | 63           | 565                      | 135 / 72                                    | 117 / 0     | 135 / 72    | 108 / 72    | 90 / 0       |
| plo4_cash | flop    | 150          | 150                      | 47 / 26                                     | 42 / 11     | 47 / 26     | 23 / 37     | 18 / 0       |
| plo4_cash | preflop | 411          | 411                      | 30 / 37                                     | 3 / 48      | 0 / 0       | 30 / 37     | 0 / 0        |
| plo4_cash | river   | 54           | 54                       | 3 / 10                                      | 3 / 6       | 3 / 10      | 3 / 9       | 3 / 5        |
| plo4_cash | turn    | 83           | 83                       | 16 / 15                                     | 15 / 9      | 16 / 15     | 15 / 16     | 13 / 0       |
| plo5_cash | flop    | 185          | 1111                     | 264 / 108                                   | 264 / 42    | 264 / 108   | 156 / 132   | 150 / 6      |
| plo5_cash | preflop | 837          | 5028                     | 529 / 216                                   | 330 / 246   | 0 / 0       | 529 / 216   | 0 / 0        |
| plo5_cash | river   | 45           | 270                      | 18 / 54                                     | 18 / 6      | 18 / 54     | 18 / 6      | 18 / 6       |
| plo5_cash | turn    | 133          | 799                      | 156 / 114                                   | 156 / 48    | 156 / 114   | 90 / 132    | 84 / 12      |
| all       | all     | 4294         | 22479                    | 2588 / 1901                                 | 1771 / 1597 | 1762 / 1274 | 2205 / 1955 | 953 / 716    |

Site list (201 class-A census entries with the option each names, if any): lane record census-sites.csv; fleet fire counts: census-telemetry.md (e.g. `v20_commit_bar` 2,841 a day, `nash_call_vs_jam` 25,930, `banded_mc_nlh` 85,699).

### The three no-coin-flip options together (same grade, reported)

- A1: 220 of 3292 covered nodes still vary (NOT MET). A2: +0.63 +/- 2.10 bb (n 760) (NOT MET; without the dominant player +1.30 +/- 1.98 bb (n 545)). A2b: -4.51 +/- 13.94 bb (n 34) (MET). A3: value-only PLO5 +17.1 +/- 19.3, PLO4 +1.2 +/- 13.2; bluffer PLO5 +18.6 +/- 32.4, PLO4 +12.3 +/- 21.4 bb/100 (MET in PLO). A4: p50 1.01, p99 1.06 (MET). A5: HVH48-A 10 fixed / 46 newly wrong: NOT MET; HVH48-B 2 fixed / 44 newly wrong: NOT MET; HVH48-D 10 fixed / 38 newly wrong: NOT MET; HVH-TRN2 restricted 3 / 27: NOT MET.

## Replay

- Replay: fixed 1; newlyWrong 7; changed 27; unchanged 3253; unjudged 19; set HVH48-A PLO5 Lightning vs people 48h (memory off, seeds 1,7,42); scorer 97e608bb4fe; source placed verdict-only; arm core vs off; replayed 3280 of 3280
- Replay: fixed 0; newlyWrong 7; changed 25; unchanged 3738; unjudged 18; set HVH48-B PLO4/PLO5 table cash vs people 48h (memory off, seeds 1,7,42); scorer 97e608bb4fe; source placed verdict-only; arm core vs off; replayed 3763 of 3884
- Replay: fixed 1; newlyWrong 19; changed 86; unchanged 2648; unjudged 62; set HVH48-D Hold'em cash vs people 48h (memory off, seeds 1,7,42); scorer 97e608bb4fe; source placed verdict-only; arm core vs off; replayed 2734 of 3891
- Replay: fixed 3; newlyWrong 27; changed 128; unchanged 5947; unjudged 90; set HVH-TRN2 restricted; scorer 97e608bb4fe; source placed verdict-only; arm core vs off; replayed 6075 of 7657
- Replay: fixed 14; newlyWrong 18; changed 128; unchanged 5947; unjudged 75; set HVH-TRN2 full; scorer 97e608bb4fe; source placed verdict-only; arm core vs off; replayed 6075 of 7657

## Tests

`server/src/engine/aHorseCoreEvIsDeterministic.law.test.ts`, `server/src/engine/aHorseCoreEvIsDeterministicIsFast.law.test.ts`, `server/src/engine/everyHorseDecisionRollIsDeclared.law.test.ts`, `server/src/engine/aTrialArmAndShareAreFixedAndCapped.law.test.ts`.

## Off Status

- Off status: dead. Its one grade failed A2 in every game, then A1 and A5.
