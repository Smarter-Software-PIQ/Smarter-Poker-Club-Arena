# horsePreflopIsPricedNeverRolled: Authority For The Live Switch

**State: OFF (default OFF in source, never switched).** Registered by its declaration (`server/src/engine/horseOptions/declared/horsePreflopIsPricedNeverRolled.json`) and register migration; default OFF in source, read `=== true`; PLO4/PLO5 cash, NLH cash and NLH tournaments, preflop only. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5; Evidence NOT MET for NLH** (graded once, 2026-12-16 11:27 PM Chicago, window 2026-12-14 00:00 to 2026-12-16 00:00 Chicago, graded engine b338295ce78a: G4, G5, G6 and G7 NOT MET; G0 to G3 MET; the numbers are in "Grade" below). Built 2026-12-13 (lane lead-20, worker nocoin3, branch `agent/plo-lead20/nocoin3`) on the owner's standing ruling: a Horse decision is never decided by a random draw (stage 3 = preflop). Bars written and sha256-hashed (c44ab6fe102fff1a2c11536a720c8c189e141fa9e580c690d651217e397e7f8a) on Dec 13 before any hand of the grade window existed; the one grade, on hands dealt from Dec 14 00:00 Chicago, has been run (lane folder `plo-lead16-01BNteGa/nocoin3/`: BARS.md, job/grade.sh). Nothing is switched on by the change that adds it; this file does not authorize switching it on.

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

- Laws: `server/src/engine/aHorsePreflopIsPricedNeverRolled.law.test.ts` (one answer on every seed and no refused draw on the recorded people-present preflop nodes; the open size does not change with the hole cards; the picker's tie rule; the tables are shares, non-decreasing in size) and `server/src/engine/aHorsePreflopIsPricedNeverRolledIsFast.law.test.ts` (ratio <= 2 since 2026-12-25, was 4; telemetry off and on; measured until settled) and `server/src/engine/aHorsePreflopPricedPloThreeBetIsPricedOnlyWhereRead.law.test.ts` (the PLO elite 3-bet price is worked out on its first read, once).
- Development (the census day Dec 10, 3,056 preflop nodes, 20 seeds; seen data, not the grade): people-present kind-varying 205 -> 0, size-varying 206 -> 0; a trace of live-stream draws inside the frame found only the think-time stream advance.

## Grade

The bars, as written before the window: Bars G0-G7 (lane `nocoin3/BARS.md`, sha256 c44ab6fe102fff1a2c11536a720c8c189e141fa9e580c690d651217e397e7f8a): G0 flag-off 0; G1 preflop people-present action flips down at least 80% and size flips 100%; G2 no proven chip loss per changed decision in any split (2 SE); G3 VPIP / PFR / 3-bet by position and game within max(5 points, 25%) of today; G4 size carries no more hand information than today; G5 cost law 5 of 5; G6 audited sets against a redraw control re-run before grading (mean + 2 SD); G7 preflop only, owner rulings kept. Window: hands from Dec 14 00:00 Chicago; earliest window end Dec 16 00:00 Chicago.

One build, one grade (lane `nocoin3/job/grade.sh "2026-12-16 06:00:00+00"`, started 2026-12-16 11:05 PM Chicago, verdict written 11:27 PM; verdict file `nocoin3/grade/verdict.txt`, copied whole):

```
horsePreflopIsPricedNeverRolled grade verdict: Evidence NOT MET
G0 MET
G1 MET
G2 MET
G3 MET
G4 NOT MET
G5 NOT MET
G6 NOT MET
G7 NOT MET
G1 {"off": {"kind_varying_people": 150, "size_varying_people": 231, "kind_varying_all": 260, "by_family_kind_people": {"nlh_tourn": 22, "plo5_cash": 30, "plo4_cash": 15, "nlh_cash": 83}}, "nc": {"kind_varying_people": 0, "size_varying_people": 0, "kind_varying_all": 0, "by_family_kind_people": {}}, "a": "MET", "b": "MET", "ratio_kind": 0.0}
G2 {"splits": {"all": [2.2976, 3.6435, 445], "people_present": [5.8102, 4.5606, 298], "horse_only": [-4.8233, 5.9932, 147], "with_dominant_person": [4.702, 4.4899, 99], "without_dominant_person": [1.6096, 4.5086, 346], "action_changes": [3.0209, 8.7732, 39], "size_only_changes": [2.2281, 3.9061, 406], "fam_plo5_cash": [27.8275, 23.597, 51], "fam_plo4_cash": [-14.4089, 13.519, 53], "fam_nlh_cash": [2.6371, 3.6173, 220], "fam_nlh_tourn": [-1.7626, 1.1379, 121]}, "failing": [], "changed": 610}
G3 {"judgeable": 30, "outside": []}
G4 {"nlh": {"off": {"n": 6627, "rho": 0.0059, "mean_abs_rho": 0.1457}, "nc": {"n": 228, "rho": -0.0665, "mean_abs_rho": 0.1359}, "verdict": "NOT MET"}, "plo": {"off": {"n": 2327, "rho": 0.0009, "mean_abs_rho": 0.2825}, "nc": {"n": 21, "rho": -0.1292, "mean_abs_rho": 0.1292}, "verdict": "NOT JUDGEABLE"}}
G5 cost law runs passed 3 of 5
G6 {"A": {"control_mean": -7.42, "control_sd": 1.56, "threshold": -4.29, "option_fixed": 0, "option_newly_wrong": 6, "option_changed": 61, "option_diff": -6, "control_changed_mean": 31.6, "verdict": "NOT MET"}, "B": {"control_mean": -10.5, "control_sd": 2.32, "threshold": -5.87, "option_fixed": 0, "option_newly_wrong": 14, "option_changed": 53, "option_diff": -14, "control_changed_mean": 37, "verdict": "NOT MET"}, "D": {"control_mean": -15.25, "control_sd": 3.79, "threshold": -7.66, "option_fixed": 2, "option_newly_wrong": 8, "option_changed": 68, "option_diff": -6, "control_changed_mean": 74.1, "verdict": "MET"}}
G7 {"postflop_differences": 0, "preflop_changed_uncovered": 0, "rulings_violations": {"short_allin_fold": 3}, "rulings_opportunities": {"deep_early_open_shove": 564, "vpip_floor_raise_or_call": 948, "aces_stack": 7, "short_allin_fold": 6}}
scored 4952 of 4956 refused {"bounty_figures_missing": 4}
```

Reading of the failed bars, from the file: G4, NLH: the correlation of size with hand strength is -0.0665 on 228 option decisions against 0.0059 on 6,627 option-off decisions (PLO not judgeable, 21 decisions). G5: the cost law passed 3 of 5 runs. G6: audited sets A and B below the redraw control's threshold (A 0 fixed, 6 newly wrong; B 0 fixed, 14 newly wrong); D met (2 fixed, 8 newly wrong, against a control mean of -15.25). G7: 0 postflop differences and 0 uncovered preflop changes, and 3 violations of the short all-in ruling as the grade scores it (a fold facing an all in of under 3 big blinds while holding 20 or more) in 6 opportunities.

The three G7 violations (from the grade's replay output, `grade/out/main.jsonl`) are one PLO4 cash hand, `25541e86-ad73-438d-aa46-871324ebc11a`: seats 5, 6 and 1 each face an all in of 2.32 big blinds holding 267, 301 and 425 big blinds, and the option folds on 20 of 20 seeds at each. The option-off arm folds the same three decisions (20, 19 and 20 of 20 seeds). The fold is the brain's protected preflop priced refusal (`phase13_reason_protected_preflop_priced_refusal`), which the option's priced answer kept; the option did not introduce it and did not correct it.

## Replay

- Replay: fixed 0; newlyWrong 6; changed 61; unchanged 1150; unjudged 54; set HVH48-A; scorer 6f27c1c445e; source placed verdict-only; arm nc vs off; replayed 1211 of 1211
- Replay: fixed 0; newlyWrong 14; changed 53; unchanged 2119; unjudged 39; set HVH48-B; scorer 6f27c1c445e; source placed verdict-only; arm nc vs off; replayed 2172 of 2293
- Replay: fixed 2; newlyWrong 8; changed 68; unchanged 1307; unjudged 56; set HVH48-D; scorer 6f27c1c445e; source placed verdict-only; arm nc vs off; replayed 1375 of 2532

## Off Status

- Off status: dead, and it cannot go back on test. Its one grade (2026-12-16) failed G4 (sizes show hand strength), G6 (audited sets) and G7 (3 folds of an all-in under 3 big blinds with 20 or more, against the ruling), as well as G5 (cost); one build has one grade. Cost is no longer one of its faults: 3.9 to 4.2 times the option-off decision when first measured until settled (2026-12-24), about 3.1 after the Omaha scorer skip of that day, 1.2 to 1.3 since 2026-12-25 (the PLO elite 3-bet price was worked out for every Omaha decision facing a raise and read at one site; limit now 2). A successor is a new option with its own name and bars hashed before its code, and it has to answer the three other bars: (G4) the size bar read 228 option decisions, too few to tell a correlation of -0.07 from 0, so its window must be sized by `scripts/ops/horse-grade-bar-power.mjs` and its size rule shown card-blind on the graded hands; (G6) on audited sets A and B it fixed 0 decisions and made 6 and 14 newly wrong, no better than a random redraw, so its mix prices must be shown right on those sets before a window is spent; (G7) the fold of an all-in under 3 big blinds with 20 or more is the brain's protected preflop refusal, which this option kept, so the successor must leave that decision to the rule that calls it or carry the call itself.
