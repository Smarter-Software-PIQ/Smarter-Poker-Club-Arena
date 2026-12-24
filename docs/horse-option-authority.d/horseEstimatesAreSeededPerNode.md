# horseEstimatesAreSeededPerNode: Authority For The Live Switch

**State: OFF.** Source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261206204505_horse_option_register_horse_estimates_are_seeded_per_node`; switchable `off / shadow / on_shadow / on`. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5; Evidence NOT MET for NLH** (v1: bars S3b, S4b, S5a and the per-node S5b check failed in every game and S6 one NLH card; v2, graded once on well-mixed seeds: PLO4 fails S4b and the per-node S5b check, PLO5 the per-node S5b check, NLH S5a and the per-node S5b check; S6 fails NLH 3-seat seed 412 -14.89 +/- 6.84; see "v2" below). PLO6 and NLH tournaments are covered by the law only. Real-hand grade 2026-12-11 (lane lead-18, bars f3b468bd; see "Real-Hand Grade 2026-12-11"): Evidence NOT MET.

Built 2026-12-04 by PLO-OWNER lead-14 lane MCSEED (session 013U37bY) on Dan's order of 2026-12-03: "the same spot must be decided the same way every time; no coin flips". Lane record: `plo-lead7-01TLQer8/l14-mcseed/BUILD.md` (bars `BARS.md`, sha256 4936d89f, and `SITES.md`, sha256 333ded7f, written before the build).

## The Defect It Answers

`fastRandom` (HorseEval) is one xorshift stream, time-seeded per process, shared by the class-A dice and every Monte Carlo / range-sampling estimate (class B). The same node therefore priced its equity on a different sample on every run, and a fully priced decision near its threshold could flip between runs (lane MTTBET T11: the priced first-bet size changed with the seed on 2 of 6 real nodes; the roll census: person-present action changes with no class-A die involved, PLO5 5.6 and NLH 1.9 a day).

## What It Does

Postflop NLH and PLO4 / PLO5 / PLO6 high, cash and tournaments, multi-board included (not hi-lo, short deck or fixed limit; preflop is preflopDecisionIsDeterministic's):

- the decision runs in one estimate frame seeded by the node (HorseEstimateNodeSeed.ts: own cards, every board, street, button, blinds, pot, bet, every seat's stack / bet / fold / all-in, the public action history, and a constant seeding-scheme version; never a player id, a clock, another seat's cards, or the live option set, so a shadow arm prices the node on the same sample as its live arm);
- every class-B entry point (simulateEquity with its NLH fast kernel, the correlated multi-board equity, the V32 defence sampler, the joint / Omaha-variant / remaining-variant range samplers) draws from a stream seeded by hash(node, site, the call's own inputs) and the shared stream is put back after each call, so the class-A dice see the live stream as if no Monte Carlo had run; preflopEquity read postflop uses a cache whose values are seeded by their inputs alone;
- sample counts are unchanged; estimateRangeAdvantage, estimateRiverRangeComposition, the Omaha math core and the SeededRandom users were already input-seeded and are untouched;
- per-hand receipt `horse_estimates_seeded_decided` (none -> the action decided on the seeded sample).

## What Was Measured (bars written before the build)

Replay: people-present postflop nodes, PLO4 / PLO5 cash Nov 24 - Dec 1 and NLH cash Nov 22 - 29 (23,957 nodes), memory on, live switch rows, five seeds, both arms. Each node gets its own stream per seed (warm(seed ^ node hash)), identical in both arms: with one seed list for every node the option hands every node the same five class-A draws, an artefact the OFF arm hides behind its own Monte Carlo; the literal-seed run is in the lane record and fails more cells.

- S1 flag-off: see the PR (0 differences in 28,000 required).
- S2 cost: `horseEstimatesAreSeededPerNodeIsFast.law.test.ts` and the slow-tail law: see the PR.
- S3 determinism: the estimate trace is identical on five seeds on 23,957 of 23,957 nodes and in a second process on 23,957 of 23,957 (PASS); but 50 PLO nodes with no class-A die drawn change their raise SIZE between seeds: omahaValueSizeIsUnreadable reads the shared stream POSITION as a size unit without advancing it (a class-A size site the draw count cannot see). FAIL as written. Law (505 nodes, mutation-checked X1-X6): PASS.
- S4 class-A unchanged: stream never replaced (PASS); drawn values uniform, KS p 0.89 / 0.12 / 0.53 (PASS); action shares at class-A nodes: 5 of about 45 cells outside 2 SE, by 0.3 to 0.7 points (FAIL).
- S5 no systematic shift: the simulateEquity estimate ON minus OFF over 23,957 nodes +0.0002 +/- 0.0002 (PASS); aggressive share in all 9 game x street cells within 2 SE (PASS); class-A-free nodes whose action changes 0.0 to 1.8% per cell; but 7 of 86 changed class-A-free nodes take an action the option-off brain never took in 25 seeds and 24 of 99 of their estimates sit outside 2 SD of the option-off values (FAIL). ROOT CAUSE: those estimates were already deterministic (sd 0 across 25 seeds) because their caller pins the stream from the cards before calling simulateEquity (HorseOmahaOopChecks, omahaBareOverpairOopFlopCheck, live on); the frame re-seeds them with the node seed, so a decision the option-off brain makes the same way every time changes. Fix for a second build: a caller that pins the stream owns its sample.
- Reported: people-present decisions whose action would differ ON vs OFF, per day: PLO5 69, NLH 31, PLO4 26.
- S6 mirror cards (3,000 pairs, memory on): PLO5 -7.82 +/- 4.89, -8.98 +/- 4.55, -0.50 +/- 3.52, +4.69 +/- 3.31; PLO4 +7.60 +/- 4.58, -2.63 +/- 3.98, -4.87 +/- 3.27, +2.96 +/- 3.17; NLH -4.19 +/- 8.01, -14.89 +/- 6.84 (-2.18 SE, FAIL), -0.85 +/- 4.35, +1.48 +/- 4.40; noop divergent 0.

## v2 (lead-15 MCSEED2, 2026-12-05; stacked on #12699; bars BARS-V2 b4fc1b8a written before the build)

What v2 adds, all under the same option (off: byte-identical, flag-off 0 in 28,000):

- the three decision units that hashed the live stream POSITION (the omahaValueSizeIsUnreadable size band, LIVE; omahaStrongHandSlowplayMix; omahaPricedMix) hash the node seed and the site salt inside a frame, so the same spot gets the same unit. Caveat: this makes them reproducible, NOT priced; the census names the lanes that still owe a priced replacement;
- a caller that pins the stream itself (the Omaha bare-overpair flop verdict) keeps its own sample: its estimates equal the option-off values;
- the roll census scanner now sees position reads; the 8 pre-existing ones are in a separate shrink-only list (3 class A); the 156 class-A baseline is not raised.

Graded once (lane BUILD.md; replay seeds well mixed: PR #12701 node-mixed-v1, seeds 1/7/42/101/202, extra option-off seeds 1001-1020; 23,957 people-present postflop nodes, memory on, live rows, governor off; the literal one-seed-list arm was not run):

- PLO4 (4,588 nodes): NOT MET. Pass: trace identical on five seeds and in a second process; 0 class-A-free nodes change action or size; stream never replaced; class-A values uniform (KS p 0.07); S5a 0 of 6; estimate mean shift +0.0004 +/- 0.0005; aggressive share; 41 pinned nodes, 0 moved; option-off arm byte-identical to v1. Fail: S4b flop call -0.73 +/- 0.23 and fold +0.58 +/- 0.21 points at nodes where a class-A die fired (the same cells as v1); per-node S5b 2 of 6.
- PLO5 (12,901 nodes): NOT MET. Every bar above passes (S4b included; S5a 0 of 38; 119 pinned nodes, 0 moved) except per-node S5b: 3 of 38 changed nodes carry an estimate outside 2 SD of its own option-off draws.
- NLH (6,468 nodes): NOT MET. S5a: the same two nodes as v1 (one seeded estimate at +1.9 / +3.3 SD of its own option-off draws takes an action the option-off brain never took in 25 seeds; this is one legitimate tail draw, which v2 does not change); per-node S5b 5 of 38. Everything else passes.
- S6 mirror cards: S6 mirror cards (3,000 pairs, memory on, seeds 411/412): PLO5 3-seat 411: -6.89 +/- 4.88; PLO5 3-seat 412: +2.72 +/- 5.12; PLO5 6-seat 411: -2.63 +/- 3.58; PLO5 6-seat 412: +2.33 +/- 3.12; PLO4 3-seat 411: +7.79 +/- 4.91; PLO4 3-seat 412: +2.72 +/- 3.87; PLO4 6-seat 411: -4.90 +/- 3.40; PLO4 6-seat 412: +2.97 +/- 3.15; NLH 3-seat 411: -4.19 +/- 8.01; NLH 3-seat 412: -14.89 +/- 6.84; NLH 6-seat 411: -0.85 +/- 4.35; NLH 6-seat 412: +1.48 +/- 4.40; FAIL (below -2 SE): NLH 3-seat seed 412 -14.89 +/- 6.84; noop divergent 0.
- Reported: people-present decisions whose modal action would differ, per day: PLO5 63.6, NLH 29.3, PLO4 23.3.

## Real-Hand Grade 2026-12-11 (lane lead-18 worker grade3; bars sha256 f3b468bd94041a39cb1e246602b053021d3cd3b6768a235bc92620ba5284c655, written and hashed before any data)

One grade of the code on origin/main eb1efa4bb9a (the option's files and HorseLogic/HorseEval/HorsePreflop are unchanged on 7376ecf4718). Lane record: `plo-lead16-01BNteGa/grade3/A-nocoinflip/` (BARS.md, out/scoreA.json, census-table.md). Slice: every voluntary Horse decision of has_human hands created 2026-12-10 06:00Z to 2026-12-11 06:00Z (Chicago Dec 10), PLO5 cash, PLO4 cash, NLH cash and NLH tournaments, capped at 1,200 nodes a game by hand hash: 4,294 nodes replayed (7 refused: bounty figures missing), memory as of each decision (history, bet read with --betread-hand-asof, as-of HUD, --bounty-asof), the live switch rows of 2026-12-11 14:16Z, seeds 101-110 through the harness, arms off / this option / the three no-coin-flip options together (horseCoreEvIsDeterministic + preflopDecisionIsDeterministic + horseEstimatesAreSeededPerNode).

- A1 determinism (covered nodes = this option's receipt in any seed; same action and size in all 10 seeds): 412 of 1228 covered nodes still vary: NOT MET. Off arm: 984 of 4,294 nodes vary; this arm: 914; the three together: 302 (220 of them covered).
- A2 chips vs the mixed baseline (inverse-probability estimate of EV(this arm's action) - EV(off mix) from the realised chips of the live roll, at off-seed-dependent nodes whose live action is in the off mix): -0.19 +/- 1.59 bb (n 776), bar mean - 2 SE >= 0: NOT MET. Without the dominant player -0.78 +/- 1.41 bb (n 560); dominant player only +1.34 +/- 4.38 bb (n 216); people in the hand +0.31 +/- 1.98 bb (n 498); Horses only -1.08 +/- 2.65 bb (n 278). Unmatched live actions 63.
- A2b changed decisions, chips from the decision onward (valued when one modal action folds and the live action continued): +44.49 +/- 47.01 bb (n 2), bar mean + 2 SE >= 0 with n >= 30: NOT JUDGEABLE. Unvalued changes by kind: check>raise 35, raise>raise 34, raise>check 24, fold>call 4, call>raise 3, call>fold 1, jam>check 1.
- A3 no new exploit (a value-only bettor beats a deterministic call-at-indifference rule, a bluffer beats a deterministic fold; sparring.sh, 2,000 pairs a cell, seed 20261211, BASE = the live rows): MET (PLO: every cell within 2 SE: value-only PLO5 +24.3 +/- 13.2, PLO4 -2.2 +/- 9.7; bluffer PLO5 +11.6 +/- 23.3, PLO4 -23.8 +/- 18.4 bb/100, + = the exploiter won more off the deterministic Horses than off the mix); NLH NOT JUDGEABLE (no NLH sparring harness).
- A4 speed: cost law passes 5 of 5; median ratio 0.99 (telemetry off) / 1.00 (on), limit as coded; replay per-decision time, median of 3 runs of a fixed 309-node subset: p50 on/off 0.96, p99 on/off 0.83: MET.
- A5 audited scorer rows (memory off, seeds 1,7,42; rows below): HVH48-A 10 fixed / 36 newly wrong: NOT MET; HVH48-B 2 fixed / 37 newly wrong: NOT MET; HVH48-D 8 fixed / 30 newly wrong: NOT MET; HVH-TRN2 restricted 0 / 0: NOT JUDGEABLE (judged 0 < 10).
- A6 flag-off identity: holds on main (latest recorded 0 differences of 34,254, PR #13154 check 2026-12-11 05:56Z); not re-run.

**Verdict: Evidence NOT MET** (A2 fails in every game; A1 fails; A5 fails; A3 not judgeable in NLH).

The three options together leave 302 of 4,294 people-present decisions that still change with the seed (about 950 action flips and 720 size-only flips a day across the four games, against 2,590 and 1,900 with all three off). What still rolls with all three on: the flop/turn bluff table (`ft_bluff_baseline_*`, census R1), the river bluff table (R2/R3), the barrel-plan intent (R6, `v39_outlook_recorded` / `plan_fingerprint_recorded`), the NLH open-size band in tournaments (`v74_nlh_open_size`: preflopDecisionIsDeterministic covers cash tables only) and Monte Carlo estimates where no node frame is entered. Hand ba4d147f (2026-12-10 12:41 PM CST, AJo calling a 41.6 bb turn overbet jam, `v20_commit_bar`): with memory as of the decision every arm, off included, calls in 10 of 10 seeds, so on main it is a deterministic call below the price measured in trn-streets/REPORT.md, not a roll; the flop and turn decisions before it in that hand still flip in every arm.

### The three no-coin-flip options together (same grade, reported)

- A1: 220 of 3292 covered nodes still vary (NOT MET). A2: +0.63 +/- 2.10 bb (n 760) (NOT MET; without the dominant player +1.30 +/- 1.98 bb (n 545)). A2b: -4.51 +/- 13.94 bb (n 34) (MET). A3: value-only PLO5 +17.1 +/- 19.3, PLO4 +1.2 +/- 13.2; bluffer PLO5 +18.6 +/- 32.4, PLO4 +12.3 +/- 21.4 bb/100 (MET in PLO). A4: p50 1.01, p99 1.06 (MET). A5: HVH48-A 10 fixed / 46 newly wrong: NOT MET; HVH48-B 2 fixed / 44 newly wrong: NOT MET; HVH48-D 10 fixed / 38 newly wrong: NOT MET; HVH-TRN2 restricted 3 / 27: NOT MET.

## Replay

- Replay: fixed 10; newlyWrong 36; changed 119; unchanged 3161; unjudged 71; set HVH48-A PLO5 Lightning vs people 48h (memory off, seeds 1,7,42); scorer 97e608bb4fe; source placed verdict-only; arm est vs off; replayed 3280 of 3280
- Replay: fixed 2; newlyWrong 37; changed 82; unchanged 3681; unjudged 43; set HVH48-B PLO4/PLO5 table cash vs people 48h (memory off, seeds 1,7,42); scorer 97e608bb4fe; source placed verdict-only; arm est vs off; replayed 3763 of 3884
- Replay: fixed 8; newlyWrong 30; changed 106; unchanged 2628; unjudged 65; set HVH48-D Hold'em cash vs people 48h (memory off, seeds 1,7,42); scorer 97e608bb4fe; source placed verdict-only; arm est vs off; replayed 2734 of 3891
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 6075; unjudged 0; set HVH-TRN2 restricted; scorer 97e608bb4fe; source placed verdict-only; arm est vs off; replayed 6075 of 7657
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 6075; unjudged 0; set HVH-TRN2 full; scorer 97e608bb4fe; source placed verdict-only; arm est vs off; replayed 6075 of 7657

## Tests

`horseEstimatesAreSeededPerNode.law.test.ts` (505 real nodes, five seeds; mutation-checked in the lane), `horseEstimatesAreSeededPerNodeIsFast.law.test.ts`; staged in OPTION_SHADOW_STAGE so the slow-tail laws time it node by node.

## Remaining Run-To-Run Variation (next items)

- The EQUITY LOAD GOVERNOR (EquityLoadGovernor.ts) shrinks the sample when the worker's event loop is saturated: with it enabled the same node can still get a shorter sample and, near a threshold, a different decision. Measured on the replay (option on, seed 1, scale against the full sample): the action differs on 1.9 / 2.8 / 4.1% of NLH, 2.3 / 3.4 / 4.0% of PLO4 and 2.0 / 3.6 / 3.6% of PLO5 postflop nodes at scales 0.6 / 0.35 / 0.2 (action or size 3.0-8.1%). Live share of reduced-sample decisions: not measurable from what the lanes may read (no governor field in the database; the per-decision scale is in the engine host's decision journal only); the live worker's governor read enabled false, scale 1 at 2026-12-04 02:23Z (release 955b1299), so it reduces no sample today unless re-enabled.
- The class-A dice themselves (their own lanes: preflop PREFLOPROLL, NLH flop first bet, tournaments, bomb pots, PLO value / barrel rolls).

## Watch And Rollback

- If trialled: any receipt outside postflop NLH / PLO4-6 high, any slow-tail breaker trip, or a people-present action-share move beyond its replay band: roll back.

## Prior anchor

- Baseline: the serving policy itself (its own prices and estimates); no new range, no new price.
- Population weight: none read by the option.
- Own record: none.
- No unshown cards: the deciding Horse's own cards and the public state only; no identity input.

## Off Status

- Off status: dead. Versions 1 and 2 failed their grades in every game.
