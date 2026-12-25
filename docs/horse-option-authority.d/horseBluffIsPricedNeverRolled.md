# horseBluffIsPricedNeverRolled: Authority For The Live Switch

**State: OFF (default OFF in source, never switched).** Registered by its declaration (`server/src/engine/horseOptions/declared/horseBluffIsPricedNeverRolled.json`) and register migration; default OFF in source, read `=== true`; PLO4/PLO5 cash and NLH cash, Lightning and tournaments, postflop (its implied determinism options also act preflop). **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5; Evidence NOT MET for NLH.** Built 2026-12-11 (lane lead-19, worker nocoin19, branch `agent/plo-lead19/nocoin19`) on the owner's standing ruling: no Horse decision may be decided by a coin flip; decisions come from the math. One grade on held-out hands (bars sha256 353bc01f4957d8d6816d3cf1d98a92e63855ad218dfb98c49440c34a0079ec8c, written and hashed before the grade): Evidence NOT MET (two bars not judgeable at the slice's volume, see "Real-Hand Grade 2026-12-11"). Nothing is switched on by the change that adds it; this file does not authorize switching it on.

## The Defect It Answers

The three determinism options (`horseCoreEvIsDeterministic`, `preflopDecisionIsDeterministic`, `horseEstimatesAreSeededPerNode`) all failed their grade (#13182). With all three on, about 1,031 Horse decisions a day in has_human hands (534 with a person live at the node) still change their action with the random draw (census: lane folder `nocoin19/CENSUS.md`, Dec 10, 20 seeds). A trace of every live draw inside the node frame names the decisive site of each: the largest are bluff FREQUENCY tables rolled against a random number, each with a size drawn from a band:

1. the flop/turn bluff table (`HorseFlopTurnBluffRange`, `fastRandom() < pFtUse`): 295 a day;
2. the NLH c-bet, semi-bluff and pure-bluff ladder rolls: 132 a day;
3. the heads-up and multiway river bluff tables (`HorseRiverBluffRange`, `HorseMultiwayRiverBluff`): 57 a day;
4. the V7 barrel plan: its intent (`fastRandom() < 0.35`), its continuation roll and its one-and-done give-up roll.

## What It Does

When `opts.horseBluffIsPricedNeverRolled === true` (default OFF; off, nothing below is evaluated):

- Its decision runs with `horseCoreEvIsDeterministic`, `preflopDecisionIsDeterministic` and `horseEstimatesAreSeededPerNode` on (`HorseLogic.decide`), so one switch removes the sources those three remove as well.
- At each rolled bluff site above, the site keeps its own eligibility (the draws, blockers and lines the tables already name) and its own size band, but the size is the band's midpoint (never a draw) and the bet is placed exactly when it is worth more than the check (`HorseBluffIsPricedNeverRolled.ts`):
  `EV(bet) = F P + (1 - F) [ eqCalled (P + 2s) - s ]` against `EV(check) = eq P`, a tie checks. `F` is the chance every live opponent folds, the product of each one's fold share `m s / (P + s)`, at most 0.95: PLO4/PLO5 turn and river read people's measured fold multiplier for the street, the line and the size from the PER-PLAYER fold table (each person counted once; a cell one person holds over 1/3 of carries its parent), then the opponent's own durable fold-to-bet record moves it; the flop and every other game anchor at the equilibrium (`m = 1`), moved by his own record. `eqCalled = (eq - F/2) / (1 - F)`: the folded part of his range is its weakest share, of which the hand is credited half.
- The barrel-plan intent is the continuation's own price on the next street (the pot after a called bet at the continuation size, the same size again, the same equity); the continuation and give-up rolls are the same price on this street.
- Receipts: `horse_bluff_priced_never_rolled_bet`, `_check` (the price ran at a site), `_plan` (the intent was priced). No identity input, no unshown card, no clock.

## Prior anchor

- Baseline: the equilibrium fold `s / (P + s)` of the bet (`m = 1`) where no per-player people cell exists (the flop; NLH).
- Population weight: PLO4/PLO5 turn and river: people's measured fold multiplier from the per-player fold table (`HorseOmahaPeopleFold.perPlayer.data.ts` through `HorseOmahaPeopleTables`), shrunk to the equilibrium by its own pseudo-answers; the pooled table is never read by this option.
- Own record: the opponent's durable fold-to-a-first-postflop-bet counters (`HorseMind.foldToBetCountersOf`): PLO through `omahaV38HisFoldMultiplier` (the person population of the game, 16 pseudo-answers); elsewhere against the equilibrium fold of a two-thirds pot bet (0.4), 16 pseudo-answers.
- No unshown cards: public actions, the deciding Horse's own cards and its equity estimate only.

## What Was Measured

- Laws: `server/src/engine/aHorseBluffIsPricedNeverRolled.law.test.ts` (9: the price, the per-player read, the line, one action over 12 strategy seeds at every priced spot, never fires off) and `server/src/engine/aHorseBluffIsPricedNeverRolledIsFast.law.test.ts` (ratio <= 4, telemetry off and on).
- Development (the census day Dec 10, 20 seeds, the 641 nodes that flip off or with the three on; not the grade): flips 626 off (2,913 a day), 226 with the three options (1,031), 112 with this option (547).

## Real-Hand Grade 2026-12-11 (lane lead-19 worker nocoin19; bars sha256 353bc01f4957d8d6816d3cf1d98a92e63855ad218dfb98c49440c34a0079ec8c, written and hashed before the grade)

One grade of engine commit f701af1b3aa (the head's later commits move the barrel continuation/give-up price into its own branch for a source law: 0 of 12,820 replayed decisions differ, 641 nodes x 20 seeds). Lane record: `plo-lead16-01BNteGa/nocoin19/` (grade/BARS.md, grade/out/score.json, CENSUS.md, LOG.md). HELD OUT: the census and every development run used the Chicago day Dec 10; the grade used Dec 9: every voluntary Horse decision of has_human hands created 2026-12-09 06:00Z to 2026-12-10 06:00Z, PLO5 cash, PLO4 cash, NLH cash, NLH tournaments, capped at 1,200 nodes a family by hand hash: 3,752 nodes, 699 NLH tournament nodes refused (bounty figures missing: the replay's bounty-event file does not rebuild Dec 9's figures), 3,053 scored. Memory as of each decision (history, bet read with --betread-hand-asof, as-of HUD with the live population rows, bounty), the live switch rows (SELECT 2026-12-11 14:22 CST), seeds 301-320 (20), arms off and this option. Per day = nodes x available / graded per family.

- G0 flag-off: `scripts/ops/horse-flag-off-check.sh` --set full on the registered head eae895c7c66 against origin/main 7e2f5258b38: 0 differences of 34,254 decisions (and 0 of 34,254 earlier, engine commit against its base): MET.
- G1 determinism (people-present decisions, i.e. a person live at the node, whose action kind differs across the 20 seeds): off 282 nodes (993 a day) -> this option 50 nodes (172 a day): 17.3% of off, a fall of 82.7% (bar: at most 20%): MET. What still varies with it on (per day): PLO5 flop 100, PLO5 turn 28, NLH cash flop 17 / turn 10, NLH tournament turn 9; by differing receipts mostly unreceipted value rolls (V7 thin value) and the V53 pressure value raise (32 a day).
- G2 covered sites (the option's price ran in at least one seed): 104 covered nodes, 0 vary in action or size; bar needs >= 200 covered: NOT JUDGEABLE.
- G3 chips from the decision on (inverse-probability estimate of EV(this option's action) - EV(the off mix) from the realised chips of the live roll, at nodes where the off arm varies and the live action is in its mix): -1.59 +/- 1.98 bb (n 666), bar mean + 2 SE >= 0: MET. Without the dominant player -1.63 +/- 1.44 (n 407); with him (PLO5) -1.54 +/- 4.57 (259); people-present -1.38 +/- 2.90 (434); Horse-only -2.00 +/- 1.73 (232): every split within 2 SE, MET. By game: NLH cash -1.77 +/- 1.72 (337), NLH tournaments -0.43 +/- 1.11 (49), PLO4 -2.12 +/- 2.61 (21). Proven: not losing beyond 2 SE; NOT proven: a gain (every point estimate is below zero).
- G4 bluff frequency at covered nodes (bet share over 20 seeds, games pooled): flop off 0.448 -> 0.500 (n 50, x1.12) MET; turn 0.443 -> 0.351 (n 37, x0.79) MET; river n 17 (< 30): NOT JUDGEABLE, so the bar is NOT JUDGEABLE.
- G5 cost: the cost law passes 5 of 5 runs (ratio <= 4); replay per-decision time, median of 3 runs of the first 308 job nodes (whole hands), seeds 301-303: p50 on/off 1.05, p99 on/off 0.76: MET.
- G6 audited replay (memory off, seeds 1,7,42; rows below): HVH48-A fixed 11 / newly wrong 46; HVH48-B 2 / 42; HVH48-D 8 / 36: NOT MET on all three. Of HVH48-A's 159 changed decisions 23 carry this option's own receipt (2 fixed / 9 newly wrong); the rest are the three implied determinism options (their own grade: 10 / 46 on the same set).

**Verdict: Evidence NOT MET** (G6 fails on every audited set; G2 and G4 are not judgeable at one day's volume). Changed modal actions (reported): check->bet 63, size only 67, call->raise 20, fold->raise 15, call->fold 14, raise->check 6.

## Replay

- Replay: fixed 11; newlyWrong 46; changed 159; unchanged 3121; unjudged 99; set HVH48-A; scorer 6f27c1c445e; source placed verdict-only; arm nc vs off; replayed 3280 of 3280
- Replay: fixed 2; newlyWrong 42; changed 112; unchanged 3651; unjudged 68; set HVH48-B; scorer 6f27c1c445e; source placed verdict-only; arm nc vs off; replayed 3763 of 3884
- Replay: fixed 8; newlyWrong 36; changed 167; unchanged 2567; unjudged 117; set HVH48-D; scorer 6f27c1c445e; source placed verdict-only; arm nc vs off; replayed 2734 of 3891

## Off Status

- Off status: dead. Its one grade was NOT MET in every game; superseded by horsePostflopIsPricedNeverRolled.
