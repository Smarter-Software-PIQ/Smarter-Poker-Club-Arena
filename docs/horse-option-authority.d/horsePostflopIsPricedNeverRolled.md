# horsePostflopIsPricedNeverRolled: Authority For The Live Switch

**State: OFF (default OFF in source, never switched).** Registered by its declaration (`server/src/engine/horseOptions/declared/horsePostflopIsPricedNeverRolled.json`) and register migration; default OFF in source, read `=== true`; PLO4/PLO5 cash and NLH cash, Lightning and tournaments, flop, turn and river only. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5; Evidence NOT MET for NLH.** Stage 2 of the owner's standing ruling that no Horse decision is decided by a coin flip (stage 1: `horseBluffIsPricedNeverRolled`). Built 2026-12-11 to 2026-12-13 (lane leads 19 and 20, workers nocoin19b and nocoin20, branch `agent/plo-lead20/nocoin20`). One build, one grade on held-out hands of Dec 8 and Dec 9 (bars sha256 dadd036272abb999bcf78805526570c7b01a28faaa5f389c1e938f5255bab245, set by the lane lead Dec 11 and hashed before the grade): five bars met, the audited-set bar NOT MET and the value-pricing bar not judgeable at two days' volume, so Evidence NOT MET (see "Real-Hand Grade 2026-12-13"). Nothing is switched on by the change that adds it; this file does not authorize switching it on. **Preflop is not touched: preflop determinism is stage 3 of the ruling and is still owed.**

## The Defect It Answers

With every determinism option off (production today) about 1,829 Horse decisions a day with a person live at the node change their action with the random draw (census: lane folder `nocoin19/CENSUS.md`, Dec 10, 20 seeds). The three older determinism options (`horseCoreEvIsDeterministic`, `preflopDecisionIsDeterministic`, `horseEstimatesAreSeededPerNode`) failed their grades, and stage 1, which switched them on with its bluff price, scored no better on the audited sets than one more draw of the unchanged engine (redraw control, `nocoin19/redraw/`). The diagnosis (lane log `nocoin19/LOG.md`, Dec 11 6:40 PM): the estimate option freezes ONE unconverged equity sample, the core option takes ONE fixed side of a close V38 mix, and the preflop option replaces a priced mix with an unpriced one. After the bluff tables the largest postflop draws are the value-side frequency rolls: V7 thin value (210 a day), V8 value raise (87), V2 slowplay (69), V1 lead (38), V4 dangered check (28).

## What It Does

When `opts.horsePostflopIsPricedNeverRolled === true` (default OFF; off, nothing below is evaluated), postflop only (`HorsePostflopIsPricedNeverRolled.ts`):

- It turns NONE of the three older determinism options on.
- Bluff sites (the flop/turn bluff table, the NLH c-bet / semi-bluff / pure-bluff ladder, the heads-up and multiway river bluff tables in every mode, tournaments included, and the barrel plan): priced exactly as stage 1 prices them (`HorseBluffIsPricedNeverRolled.ts`), at the size band's midpoint.
- Converged estimate: the main single-board postflop equity estimate runs at 3 times its sample budget with no early exit, in a stream keyed by the node (saved and put back), and its standard error is carried to the close decisions.
- Close decisions (the V38 EV mix, checked-to, facing a bet and the river call): the higher-EV action when its gap exceeds 2 standard errors of the gap; inside 2 SE the lower-variance action (fold or check, then call, then the smaller wager), and the receipt says which rule decided (`_v38_ev`, `_v38_lower_variance`). Never a draw, never a fixed side.
- Value sites V1 (lead), V2 (slowplay), V4 (dangered check), V7 (thin value), V8 (value raise): the bet or raise is made exactly when `EV(bet) = F P + (1 - F) [ eqCalled (P + 2A - C) - A ]` beats the check (`eq P`) or the call. `F` is the bluff sites' fold share. `eqCalled`, by source, recorded on every decision:
  - `omaha_value_priced`: PLO4/PLO5 cash heads-up in the priced scope reads the engine's existing PLO value prices;
  - `measured_continuing_range`: hold'em heads-up where the measured cell qualifies: the board-relative strength of the hands PEOPLE showed after continuing against a bet of that street and size (`HorsePostflopValueContinuingRanges.data.ts`: showdown hands 2026-11-17 to 2026-12-08 06:00Z, strictly before the grade days; each person counted once; at least 4 people and 10 hands; no person above 30% of a cell; 31 cells);
  - `fallback_half_equity`: no qualifying cell: the folded part of his range is beaten with probability `(1 + eq) / 2`.
- No rule is keyed to any player; no identity input, no unshown card, no clock.

Not covered (stated so nobody assumes it): every preflop draw (open and 3-bet sizes, PLO pressure draws, the tournament preflop frame); postflop sizes outside the sites above; the facing-bet semi-bluff raise tables and the V53 pressure raise; the V6 block bet.

## Prior anchor

- Baseline: the equilibrium fold `s / (P + s)` of the wager and the fallback `(1 + eq) / 2` share where nothing is measured.
- Population weight: hold'em value sites: the measured people continuing ranges above (each person once, dominance refused); PLO4/PLO5 turn and river fold: the per-player people fold table stage 1 reads; PLO value: the engine's existing PLO value prices.
- Own record: the opponent's durable fold-to-a-first-postflop-bet counters (`HorseMind.foldToBetCountersOf`), as in stage 1.
- No unshown cards: public actions, the deciding Horse's own cards and its equity estimate only.

## What Was Measured

- Laws: `server/src/engine/aHorsePostflopIsPricedNeverRolled.law.test.ts` (14: the value price and its source, the measured table's qualification, the tie rule draws nothing, never fires off, turns none of the older three on, preflop equal on every seed, one action kind over 12 seeds at a priced node) and `server/src/engine/aHorsePostflopIsPricedNeverRolledIsFast.law.test.ts` (ratio <= 4, telemetry off and on).
- Development (the census day Dec 10, the 641 nodes that flip off, 21 seeds; not the grade): postflop people-present flips 186 -> 11.

## Real-Hand Grade 2026-12-13 (lane lead-20 worker nocoin20; bars sha256 dadd036272abb999bcf78805526570c7b01a28faaa5f389c1e938f5255bab245, hashed before the grade)

One grade of engine commit 41ae64bfcfd. Lane record: `plo-lead16-01BNteGa/nocoin20/` (BARS.md, grade/out/score.json, grade/out/g6.json, LOG.md). HELD OUT: every development run used the Chicago day Dec 10; the grade used Dec 8 and Dec 9: every voluntary postflop Horse decision of has_human hands, PLO5 cash, PLO4 cash, NLH cash, NLH tournaments, capped at 1,200 nodes a family a day by hand hash: 2,295 + 3,230 nodes, of which 571 + 595 NLH tournament nodes were refused by the harness (bounty figures missing) and 1,724 + 2,635 = 4,359 scored. Memory as of each decision, the production switch rows (112 rows, unchanged since 2026-12-11 08:16 CST), seeds 301-320 (20), arms off and this option.

- G0 nothing changes when off: see the G0 line at the end of this section.
- G1 random flips with a person in the hand, postflop (action kind differs across the 20 seeds): off 595 nodes -> this option 45 nodes over the two days (weighted 704.0 -> 53.7): 7.6% of off, a fall of 92.4% (bar: at least 80%): MET. Dec 8: 252 -> 22; Dec 9: 343 -> 23. All postflop nodes, Horse-only included: 1,304 -> 131. All streets (Dec 9 all-street job, a person live): 281 -> 151 nodes (989 -> 524 a day, a fall of 47%): the 143 preflop flips are untouched (stage 3). What still varies with it on (45 nodes): 24 at no priced site (the facing-bet semi-bluff raise tables, the V53 pressure raise), the rest inside V38 where another draw upstream moves the inputs.
- G2 no proven chip loss (inverse-probability value per changed decision, from the decision on): +1.66 +/- 3.09 bb (n 1,526 valued of 1,720 changed): MET. People-present +1.29 +/- 5.80 (n 723); Horse-only +2.00 +/- 2.70 (803); with the top PLO5 player +6.16 +/- 7.07 (370); without him +0.22 +/- 3.40 (1,156); PLO5 +6.16 +/- 7.07 (370); PLO4 +16.61 +/- 17.47 (175); NLH cash -3.91 +/- 4.85 (489); NLH tournaments -1.50 +/- 1.35 (492). No split is below zero by 2 SE. Proven: no loss beyond 2 SE in any split; NOT proven: a gain (every interval includes zero; the two hold'em point estimates are below zero).
- G3 bluff frequency at bluff-priced nodes (bet share over 20 seeds): flop 0.468 -> 0.540 (n 261, x1.15); turn 0.448 -> 0.412 (n 192, x0.92); river 0.421 -> 0.431 (n 102, x1.02); bar 0.5x to 1.5x: MET.
- G4 cost: the cost law passes 5 of 5 runs (ratio <= 4): MET. Reported: replay time per decision on 302 nodes, median of 3 runs: p50 on/off 1.21, p99 1.09.
- G5 value pricing against reality (predicted equity when called against the Horse's real showdown share when its live bet was called by one person): fallback: predicted 0.654, realised 0.700, n 15; measured ranges: predicted 0.475, realised 0.600, n 5; the PLO prices record no predicted equity (206 priced decisions): bar needs n >= 30 a source: NOT JUDGEABLE (and NOT RUN for the PLO source). Which source priced the 493 value decisions: PLO prices 206, measured ranges 130, fallback 157.
- G6 audited sets against the redraw control (control: the unchanged engine redrawn, fixed minus newly wrong A -30.8 SD 6.3, B -43.4 SD 6.2, D -34.2 SD 4.0, measured 2026-12-11): (a) HVH48-A 15 fixed / 34 newly wrong = -19 (bar >= -18.2; 1.9 SD better than a redraw): NOT MET by 0.8; HVH48-B 0 / 41 = -41 (bar >= -31.0; 0.4 SD): NOT MET; HVH48-D 7 / 27 = -20 (bar >= -26.2; 3.6 SD): met. (b) on nodes where the unchanged engine gives one action kind on all 15 seeds: A 2 fixed / 6 newly wrong (20 changed), B 0 / 6 (12), D 0 / 1 (5): NOT MET. **G6 NOT MET.** The raw repo audit rows are under "Replay" below, unchanged; the repo's audit law is not amended.
- Reported, not a bar: the redraw control rerun on the graded engine (12 fresh seeds a set, 2026-12-13): A -36.9 SD 7.3, B -50.5 SD 6.6, D -42.6 SD 4.7. Against that fresh control set A (-19) and set D (-20) would clear mean + 2 SD and set B (-41 against -37.3) still would not; part (b) does not depend on the control. The locked bar used the Dec 11 numbers and stays NOT MET.
- G7 scope: preflop 2,196 nodes, 0 differences on any seed; 2,274 changed postflop nodes, every one carries the option's own receipt: MET.
- Reported: V38 decisions settled by EV 771, by the lower-variance rule 164. Changed modal actions: size only 1,248, check->bet 344, bet->check 58, call->raise 34, call->fold 23.
- G0 flag-off (`scripts/ops/horse-flag-off-check.sh origin/main <PR head> --set full`): on head 646281e347e (origin/main 5b0f9624dfd merged; the graded engine files unchanged since 41ae64bfcfd) against origin/main: 0 differences of 34,254 decisions: MET.

**Verdict: Evidence NOT MET.** G6 fails (PLO set B is no better than a redraw, and where the engine does not flip the option makes 13 audited decisions newly wrong against 2 fixed); G5 cannot be judged on two days. G1, G2, G3, G4 and G7 are met. The option stays OFF.

## Replay

- Replay: fixed 15; newlyWrong 34; changed 126; unchanged 3154; unjudged 70; set HVH48-A; scorer 6f27c1c445e; source placed verdict-only; arm nc vs off; replayed 3280 of 3280
- Replay: fixed 0; newlyWrong 41; changed 104; unchanged 3659; unjudged 63; set HVH48-B; scorer 6f27c1c445e; source placed verdict-only; arm nc vs off; replayed 3763 of 3884
- Replay: fixed 7; newlyWrong 27; changed 110; unchanged 2624; unjudged 75; set HVH48-D; scorer 6f27c1c445e; source placed verdict-only; arm nc vs off; replayed 2734 of 3891

## Off Status

- Off status: dead. Its one grade was NOT MET in every game; superseded by horsePostflopFlipsAreDecidedByConvergedEv.
