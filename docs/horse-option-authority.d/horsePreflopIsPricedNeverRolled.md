# horsePreflopIsPricedNeverRolled: Authority For The Live Switch

**State: OFF (default OFF in source, never switched).** Registered by its declaration (`server/src/engine/horseOptions/declared/horsePreflopIsPricedNeverRolled.json`) and register migration; default OFF in source, read `=== true`; PLO4/PLO5 cash, NLH cash and NLH tournaments, preflop only. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5; Evidence NOT MET for NLH** (not graded yet: the one grade is owed on hands from Dec 14). Built 2026-12-13 (lane lead-20, worker nocoin3, branch `agent/plo-lead20/nocoin3`) on the owner's standing ruling: a Horse decision is never decided by a random draw (stage 3 = preflop). Bars written and sha256-hashed (c44ab6fe102fff1a2c11536a720c8c189e141fa9e580c690d651217e397e7f8a) on Dec 13 before any hand of the grade window existed; one grade, on hands dealt from Dec 14 00:00 Chicago, is owed (lane folder `plo-lead16-01BNteGa/nocoin3/`: BARS.md, job/grade.sh). Nothing is switched on by the change that adds it; this file does not authorize switching it on.

## The Defect It Answers

With every option off, preflop decisions are drawn: Hold'em cash opens are jittered from 3.5 to 4.5 big blinds (sd 0.43) and the size carries no hand information (lane `nlh7-cash/REPORT.md`, n 567 opens); every one of 101 tournament Horses with 5+ deep opens used several sizes from one seat group (lane `nlh7-trn-pre/REPORT.md`); 3-bet and 4-bet sizes, the PLO pot shade, the bluff / squeeze / trap / limp mixes, the Nash chart's mixed cells, the V38 call band and a +/-0.03 strength jitter are rolled. On the census day (Dec 10, 20 seeds) 205 people-present preflop decisions changed their action and 206 changed their size between two runs of the same node. The older `preflopDecisionIsDeterministic` replaced the draws with band centres and unpriced share rules, and replaced 24 PLO5 decisions with an unpriced 3-bet share (lane `nocoin19/LOG.md`); this option implies none of the older determinism options.

## What It Does

When `opts.horsePreflopIsPricedNeverRolled === true` (default OFF; off, nothing below is evaluated), in scope (preflop; PLO4/PLO5 cash, NLH cash, NLH tournaments; one board, no bomb pot) the decision runs in a frame whose strategy stream is seeded by the node (the Horse's own cards and the public state, no player id), and every draw takes a priced replacement (`HorsePreflopPricedNeverRolled.ts`):

- Sizes (NLH open, cash 3-bet, the 3-bet / squeeze / 4-bet multipliers, the PLO pot-limit shade, the tournament open bands with their min-raise): the size function itself is evaluated over its own band on a fixed grid and every candidate priced by the spot's range EV, card-blind: `EV(s) = F(s) P + (1 - F(s)) k (P + a(s) + c(s))`. `F(s)` is the chance every player still to answer folds (per-player measured fold shares by game, seat and size bucket; each player counted once; a cell one player holds over 30% or seen by fewer than 8 players is replaced by its parent; non-decreasing in size), `k` the measured realised net of the raiser per chip of the answered pot (each answering player once, shrunk to 0 by its standard error). Candidates within the engine's 0.12 bb indifference limit tie, and the smallest tied size is played: a fixed rule per spot that never reads the cards.
- Mixes (3-bet bluff, squeeze, 4-bet bluff, premium slowplay flat, monster over-limp, blind-vs-blind limp, limp behind): the branch of higher EV on the Horse's exact cards against the measured range (NLH: the exact class equity table; PLO: the engine's seeded Omaha sampler and its fitted realisation), the measured fold share (the raiser's own fold-to-3-bet read when the engine has one), an exact tie keeps the less committing branch.
- PLO elite 3-bet: EV(pot 3-bet) against EV(call) on the opener's measured open width, never a fixed share.
- Owner's caps kept: out of position and from an early seat a priced bluff re-raise or PLO elite 3-bet fires only inside the share of the band the site already gave it, so those ranges are never wider than today's.
- Nash chart mixed cells (open jam, call of a jam, big blind against the small blind's jam): chip EV against the chart's own jam / call ranges by seat and depth.
- V38 call band: call iff the price is met. Strength jitter: 0. VPIP-floor call-down: never (owner ruling: the floor is met by a limp or limp-fold only).
- Receipts: `horse_preflop_priced_never_rolled_size`, `_mix`, `_chart`, `_band`, `_unjittered`, `_plo_three_bet`, `_vpip_floor`, `_refused_draw` (must never fire), `_decided` (per-hand rule receipt). No identity input, no unshown card, no clock.

## Prior anchor

- Baseline: where a fold cell is refused all the way up, the fold anchor 0.5; a refused realised-net cell is 0.
- Population weight: `HorsePreflopPricedNeverRolled.data.ts`, generated from 53,292 has_human hand records of the four games (Nov 16 06:00Z to Dec 14 03:28Z, all before the grade window), each player counted once, cells over 30% refused.
- Own record: the raiser's own fold-to-3-bet read (`HorseMind.foldTo3BetOf`, 8+ opportunities) replaces the population share at the 3-bet mixes.
- No unshown cards: public actions, the deciding Horse's own cards only.

## What Was Measured

- Laws: `server/src/engine/aHorsePreflopIsPricedNeverRolled.law.test.ts` (one answer on every seed and no refused draw on the recorded people-present preflop nodes; the open size does not change with the hole cards; the picker's tie rule; the tables are shares, non-decreasing in size) and `server/src/engine/aHorsePreflopIsPricedNeverRolledIsFast.law.test.ts` (ratio <= 4, telemetry off and on).
- Development (the census day Dec 10, 3,056 preflop nodes, 20 seeds; seen data, not the grade): people-present kind-varying 205 -> 0, size-varying 206 -> 0; a trace of live-stream draws inside the frame found only the think-time stream advance.

## Grade (owed)

Bars G0-G7 (lane `nocoin3/BARS.md`, sha256 c44ab6fe102fff1a2c11536a720c8c189e141fa9e580c690d651217e397e7f8a): G0 flag-off 0; G1 preflop people-present action flips down at least 80% and size flips 100%; G2 no proven chip loss per changed decision in any split (2 SE); G3 VPIP / PFR / 3-bet by position and game within max(5 points, 25%) of today; G4 size carries no more hand information than today; G5 cost law 5 of 5; G6 audited sets against a redraw control re-run before grading (mean + 2 SD); G7 preflop only, owner rulings kept. Window: hands from Dec 14 00:00 Chicago; earliest window end Dec 16 00:00 Chicago. Run once: `nocoin3/job/grade.sh "<window end>"` writes `grade/verdict.txt`.

## Replay

- Replay: NOT RUN (the audited replay is part of the one grade, run after a redraw control on the graded engine; owed with the grade, window from Dec 14 00:00 Chicago)
