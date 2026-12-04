# horseEstimatesAreSeededPerNode: Authority For The Live Switch

**State: OFF.** Source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261204023820_horse_option_register_horse_estimates_are_seeded_per_node`; switchable `off / shadow / on_shadow / on`. **EVIDENCE_LINE**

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

MEASURED_BLOCK

## Replay

- Replay: NOT RUN (the option changes no strategy, only which Monte Carlo sample a node uses; its bars grade it on the memory-on people replay against today's own Monte Carlo noise, lane BUILD.md S3-S5; an audited row would only re-measure that noise)

## Tests

`horseEstimatesAreSeededPerNode.law.test.ts` (505 real nodes, five seeds; mutation-checked in the lane), `horseEstimatesAreSeededPerNodeIsFast.law.test.ts`; staged in OPTION_SHADOW_STAGE so the slow-tail laws time it node by node.

## Remaining Run-To-Run Variation (next items)

- The EQUITY LOAD GOVERNOR (EquityLoadGovernor.ts) shrinks the sample when the worker's event loop is saturated: with it enabled the same node can still get a shorter sample and, near a threshold, a different decision. GOVERNOR_LINE
- The class-A dice themselves (their own lanes: preflop PREFLOPROLL, NLH flop first bet, tournaments, bomb pots, PLO value / barrel rolls).

## Watch And Rollback

- If trialled: any receipt outside postflop NLH / PLO4-6 high, any slow-tail breaker trip, or a people-present action-share move beyond its replay band: roll back.

## Prior anchor

- Baseline: the serving policy itself (its own prices and estimates); no new range, no new price.
- Population weight: none read by the option.
- Own record: none.
- No unshown cards: the deciding Horse's own cards and the public state only; no identity input.
