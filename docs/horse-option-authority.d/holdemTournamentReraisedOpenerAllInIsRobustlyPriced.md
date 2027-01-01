# holdemTournamentReraisedOpenerAllInIsRobustlyPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; no switch row). Registered by migration `20261222073437_horse_option_register_reraised_opener_all_in_robust`. **Evidence MET** by its bars as hashed, on Horse-only evidence: graded once, 2026-12-26, through the lane's grade guard (guard `STATUS=CLEAN`, job exit 0, every bar the run judged passed). The bar on hands with a person dealt in (B3p) had 38 rows where it needs 50 and was NOT JUDGED, so this verdict carries no evidence about hands with a person. Window: hands dealt 2026-12-23 06:00Z to 2026-12-26 06:00Z (2026-12-23 00:00 to 2026-12-26 00:00 Chicago). Graded build: `95c32fdfd8a2df4990973a2a3ba2669f2ec1c5f7`. Bars, written and hashed before any option code: lane record `plo-lead16-01BNteGa/reraise25/BARS.md`, sha256 `708551c4ec5943a8cbf824975cdec944590fbb7676f9d896c053214bfd746718`; amendments, both before the window: `reraise25/BARS-AMEND-1.md` `bc442266ba78853a262534ef01028d6399aa7abeb92c9168def7c4890c284552` removed one rule before any code, `reraise25/BARS-AMEND-2.md` `7a90075d0871deeb7dc25950ac78480a4f18e8841f98235eec0e69aacaf86bc3` set three days and 1,200 changes and the fit window. The option is still off and may not act. Two holds stand (see "Standing Holds"): the fitted-shades record lists the four-bet-line table it reads as refuted against people with no accepted reason, so the switch tool refuses `on` and `on_shadow` (`TABLE_REFUTED_AGAINST_PEOPLE`); and the lane lead ruled on 2026-12-25 that it stays watch-only even after a passed grade. Nothing in this file switches anything.

Built 2026-12-22 by lane worker reraise25, the narrower successor of `holdemTournamentReraisedOpenerIsPricedByHandClass` (#13844, graded once, NOT MET on its call-price bar). The four older options of the family are unchanged. Diagnosis: `docs/horse-root-causes.d/the-reraised-opener-all-in-was-priced-on-horses-folding.md`.

## What It Does

No Limit Hold'em tournaments, preflop, not All-In-Or-Fold: folds, the Horse's one first-in raise, folds, one re-raise that is not all in, folds, and the Horse is to act with 40 big blinds effective or less. Aces, kings, queens and ace-king are never touched. The option has ONE move, the all-in 4-bet. It prices it twice:

1. **As Horses answer**: per hand class, a logistic in the price he gets, his class and his size ratio (6,577 answers, 1,000 re-raisers, each counted once).
2. **As people answer**: people who had re-raised and met a 4-bet folded 10 of 172, so the weakest 5.8% of his range folds.

The all in is made, whatever answer was handed in, only where its value at the WORSE of the two beats folding, beats the call's price (equity times measured realisation: only a hurdle) and is not under the measured value of the engine's own non-all-in 4-bet line. Otherwise the handed answer is returned untouched: a call is never made and never folded. In the prize zone every loss is weighted by the pairwise factor. A bounty the all in could win is not counted (chips only).

## What The Table Pools

Declared with its tests as `pools` in the option's declaration (2026-12-22, worker mergetrain26, the fit's own hands; each re-raiser one cluster).

- One answer curve and one range per cell for every hand class the opener holds: the answer misses by the same amount in each (p 0.97, 6,577 all ins) and so does the equity against his range (p 0.83, 60,389 re-raises).
- Known miss, not a pooling of the Horse's hands: by the re-raiser's OWN class the smooth answer curve is off by up to 3 points (classes at 5 to 10% of the call order call 3.0 +/- 0.8 points less often than it says, at 10 to 20% 2.1 +/- 0.5 more; p under 0.0001). It is the answer "as Horses do"; the option also needs the all in to win when he never folds, which does not read it.

## Prior anchor

- Baseline: the engine's existing preflop answer.
- Population weight: `HorseHoldemTournamentReraisedOpenerAllIn.data.ts`, hands 2026-12-04 to 2026-12-22 00:00 Chicago in which BOTH players are Horses (repository fit `server/scripts/holdem-tournament-reraised-opener-fit/refit7.py`, reproduced cell for cell; 462 hands with a person as opener or re-raiser dropped); each player counted once in a cell, 10 players and no player over 30%. The people's fold rate is their public action in no-limit hold'em, 2026-10-15 to 2026-12-21.
- Own record: not read. Both answers apply to every re-raiser alike; nothing reads whether he is a person or a Horse.
- No unshown cards: at a decision the engine reads public actions, stacks and the deciding Horse's own cards; no person's unshown card is in any table.

## Evidence

Development figures (not a grade): tables fitted to Dec 4 - Dec 13, read on the hands of Dec 14 - Dec 21 (Chicago; prize zone and strong hands left out): the all in's price against the re-raiser's real cards -0.099 +/- 0.098 bb (n 5,861); a change is worth +4.28 +/- 0.14 bb when he answers as Horses do and **+2.25 +/- 0.15 when he never folds** (n 4,877: fold to all in +2.83 +/- 0.14, n 2,090; call to all in +1.81 +/- 0.24, n 2,787, given-up calls at realised chips, run-out luck removed). These gains are measured on Horse re-raisers; people's re-raising ranges are not measured well enough to price apart.

The valuation against all ins that were really played (same tables, Dec 14 - Dec 21, Horse against Horse): at the nodes this option picks, realised chips minus valued -0.21 +/- 0.44 bb (n 962), the fold/call answer alone -0.09 +/- 0.07. At every non-strong all in played, picked or not, the Horses' answer is valued 0.30 +/- 0.07 bb too kindly (n 1,590); the never-folds value does not use it. The never-folds gain is the same in both halves of the window (+2.25 +/- 0.23 and +2.25 +/- 0.19).

### Grade 2026-12-26

One grade, run once: `reraise25/RUN-GRADE.sh "2026-12-26 00:00"` through the lane's grade guard (`lead21/tools/grade-guard.sh`), ended 2026-12-26 10:30 AM Chicago. The guard's line: `GRADE-GUARD 2026-12-26 10:30:08 CST name=reraise25 STATUS=CLEAN job_exit=0 exit=0 detail=job exit 0, no sub-step failed, every expected output has rows`.

An earlier start the same day ended at 3:25 AM Chicago as a tool crash (guard `STATUS=TOOL_CRASH`, job exit 70), not a grade: the replay driver read its stack-and-payout input file as one string, and the three-day file is longer than the longest string Node holds. It stopped in the first shard before a hand was replayed; no verdict and no `runs/GRADED` marker were written. The fix (lane record `reraise25/TOOLING-FIX-1.md`, countersigned by the lane lead 2026-12-26 9:16 AM Chicago) is tooling only and changes the input reader of one hashed file, `job/replay.mts` (sha256 `f8796ee005878cdce56b164cd8244d42f2c598050e62c8eb584175807cb7e23e` to `7aaeddeb8d9a810d91282d618038f6d16ab6d7744f30ef8caf6965a8525fb1e5`): the file is read in pieces and each hand's entry goes through the same parser. Bars, window, arms, seeds, grader and pass rules are unchanged. On development hands the old and the new driver write the same output (16,697 nodes; the sha256 is equal once the two wall-clock fields are removed). The grade is the one run after that fix.

- Window: hands dealt 2026-12-23 06:00Z to 2026-12-26 06:00Z (three days, read-only export).
- Build: `95c32fdfd8a2df4990973a2a3ba2669f2ec1c5f7`. Bars sha256 `708551c4ec5943a8cbf824975cdec944590fbb7676f9d896c053214bfd746718` with amendments `bc442266ba78853a262534ef01028d6399aa7abeb92c9168def7c4890c284552` and `7a90075d0871deeb7dc25950ac78480a4f18e8841f98235eec0e69aacaf86bc3`. Replay driver `reraise25/job/replay.mts` sha256 `7aaeddeb8d9a810d91282d618038f6d16ab6d7744f30ef8caf6965a8525fb1e5`, grader `9ddc338f5834f085019daf8e19fb0e08f315a9ac84783a1695dc73d2719ceba2`, fit `33e3bbdd511ad47dfc1e907b56c7f1c0013768c8ad174078d20f9fd65c01bf60`, production switch rows read at grade time `aaac50982bff1c65953d79904e8138a527526fd502ff725bc3386e255f26eb06` (114 rows; the run's `tree.txt`).
- Decisions replayed: 172,905 Horse decisions (450 more were refused by the driver: bounty figures missing), arm off (the production switch rows) against arm on (off plus this option), 0 arm errors. 8,812 nodes were priced. The option changed 1,343 decisions, every one to an all in; 1,288 are valued (the minimum is 1,200). Not valued: 40 changed calls that production did not play, 11 that are the same all in in another form, and 4 where a person had re-raised (reported apart).
- Verdict, copied unedited from `reraise25/job/runs/end-2026-12-26_00-00/verdict.txt` (sha256 `85e8548dde9a8700abade567bd6d48b9560ff6c1182acd47e21597fb70491c1c`; the figures behind each line are in `grade.json` beside it):

```text
lines 172905 (refused by the driver {'bounty_figures_missing': 450}), arm errors 0; priced nodes 8812; changed 1343, valued 1288, re-raised by a person 4, not valued {'call not played': 40, 'same all in, other form': 11}
B0 replay part: option false vs absent differences 0: PASS
B2 scope (0 outside the node, 0 priced outside, every change an all in): {}, errors 0: PASS
B3 chips from the decision onward: he answers as Horses do n 1288, +4.719 +/- 0.266; HE NEVER FOLDS n 1288, +2.370 +/- 0.286; without the most frequent person (in 6) n 1282, +4.722 +/- 0.266; n 1282, +2.368 +/- 0.287; changed calls production did not play 40 (6.6%, limit 25%): PASS
B3s each move when he never folds: fold->all_in n 726, +2.575 +/- 0.250 (2 SE); call->all_in n 562, +2.107 +/- 0.571 (1.645 SE): PASS
B3p people dealt in, he never folds: n 38, +3.220 +/- 1.457: cannot be judged (n < 50)
B3c strong hands (AA, KK, QQ, AKs, AKo) at the node: 1088 nodes, changed 0, priced 0: PASS
B4 price of the all in, real cards minus the option's range, he never folds: n 1328, +0.044 +/- 0.204 bb (limit -1.28 SE = -0.261): PASS
B4a the answer on really played all ins: n 1114, -0.120 +/- 0.074 bb (limit -0.398); he called minus predicted +0.0137 +/- 0.0067: PASS
B4b range, real equity minus the equity used, every priced node: n 8779, +0.0001 +/- 0.0016 (2 SE + 0.003); size 0: n 1653, -0.0066 +/- 0.0036; size 1: n 5658, +0.0004 +/- 0.0019; size 2: n 1468, +0.0062 +/- 0.0038 (2 SE + 0.005): PASS
B5 prize zone, losses x the factor, he never folds: n 35, +1.504 +/- 1.642; knock-out and mystery events, chips only: n 319, +3.788 +/- 0.490: PASS
B7 cost on 300 priced nodes: median on/off 0.786, p99 2.042, on median 0.78 ms: PASS
B8 determinism: nodes where off is one action over the seeds and on more than one: 0: PASS
  reported depth 0: Horse answer n 157, +1.363 +/- 0.439; never folds n 157, +1.296 +/- 0.437
  reported depth 1: Horse answer n 730, +4.793 +/- 0.312; never folds n 730, +2.362 +/- 0.306
  reported depth 2: Horse answer n 401, +5.900 +/- 0.603; never folds n 401, +2.806 +/- 0.710
  reported size 0: Horse answer n 240, +3.576 +/- 0.607; never folds n 240, +1.892 +/- 0.630
  reported size 1: Horse answer n 990, +5.094 +/- 0.298; never folds n 990, +2.455 +/- 0.326
  reported size 2: Horse answer n 58, +3.057 +/- 1.572; never folds n 58, +2.912 +/- 1.608
  reported Horse-only hands: Horse answer n 1250, +4.701 +/- 0.271; never folds n 1250, +2.345 +/- 0.292
  reported off non-all-in raise: Horse answer n 0, +nan +/- nan; never folds n 0, +nan +/- nan
  reported re-raised BY A PERSON: 4 changes, handed answers {'fold': 1, 'call': 2, 'all_in': 1}, the option's own never-worse price mean +2.54 bb; valued where he showed: n 0, +nan +/- nan
B6 HVH-TRN2 restricted (the repo scorer): changed 6, fixed 4, newly wrong 1: PASS
B0 repo flag-off check (merge base vs build, full set): PASS (HORSE-FLAG-OFF VERDICT=CLEAN exit=0 (0 differences))
B1/B7/B8 law tests: PASS (Tests  32 passed (32))
VERDICT: Evidence MET (all bars in this run pass)
```

- Graded-Code: sha256 e3f1e3753fab36eb194a2530960920f1436843e4c844b2d91f69323faa558bea; files server/src/engine/HorseHoldemTournamentReraisedOpenerAllIn.ts, server/src/engine/HorseHoldemTournamentReraisedOpenerAllIn.data.ts, server/src/engine/HorseHoldemTournamentReraisedOpener.data.ts; graded 2026-12-26 on 95c32fdfd8a2

The line is printed by `scripts/ops/horse-option-graded-code.mjs` in the grade tree at the graded commit and hashes the same on `origin/main` `2e3982b805b1`: the three files are byte-identical at both. Not in the hash: the call site in `server/src/engine/HorseLogic.ts`, a shared file that carries no graded-region marker for this option (29 commits touched it between the graded commit and that main), and three modules the option's file imports that differ between the two commits: `HorseHoldemTournamentAllInCall.ts` (one comment line), `HorseHoldemTournamentOpenerReraise.ts` (a dead-small-blind seat order from #13982, 4 lines) and `HorseHoldemTournamentRaiseDefence.ts` (the class-against-range equity counts combos from a table, 15 lines). What stands in for the hash there is the on-arm check below.

What the grade does not show, and what was read after it:

- **People.** B3p (hands with a person dealt in, he never folds) had n 38 and its bar is conditional on n of 50 or more: NOT JUDGED. The 4 changes where a person had re-raised were not valued (he showed his cards in none). Every valued gain is measured against Horse re-raisers. The grade is no evidence that the all in wins against a person.
- **B6 used the switch rows of 2026-12-10.** The hashed `job/b6.sh` replays the fixed HVH-TRN2 set with `trn2-score/job/switch-rows-live.json` (sha256 `b23f2aadc1c697f5575b42e9694e0090b2739ed9833e2a8808f24e56a4f1f34f`, 111 rows), in which `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` (on in production since 2026-12-24) is absent. A re-read on 2026-12-26 (a re-read, not a grade; lane record `rr29`): the same driver bytes, the same fixed set, the same commit, with the live rows of 2026-12-26 (the grade's own 114-row file) gives the same counts, changed 6, fixed 4, newly wrong 1 in the restricted view and fixed 4, newly wrong 0 in the full view, and every action, kind and receipt of both arms is the same as in the graded replay on all 6,075 nodes. The reason it cannot differ: this driver does not supply `finalPoolCentsPerChip`, the input the knockout head option prices on, so that option is on and inert in every replay made by this driver, the window replay included. No replay here runs the two options together. They decide different nodes (a call of a lone all in or a first-in all in, against an opener facing a re-raise that is not all in), and `docs/horse-option-preemption.json` names neither.
- **On-arm check against today's main** (2026-12-26, lane record `rr29`): `scripts/ops/horse-flag-off-check.sh 95c32fdfd8a2df4990973a2a3ba2669f2ec1c5f7 2e3982b805b18f91c6914fd8da3e4c7eae3ef55f --set full --variant +holdemTournamentReraisedOpenerAllInIsRobustlyPriced=on`: 0 differences in 34,254 decisions (same action, amount, full decision JSON and receipts), the option on in both builds. The option's receipts are the same on both: 48 priced nodes, 6 all ins. This is a check of the seeded set (48 priced nodes), not a second grade.
- **Independent review** (lane record `review28`, 2026-12-26, a reviewer who did not build the option): hashes, bars before the window, window, guard and the tooling fix check; its own recompute from the run's replay lines agrees (B3 he never folds +2.340 +/- 0.286, n 1,288; B3s fold to all in +2.565 +/- 0.250, n 726, call to all in +2.048 +/- 0.570, n 562; B4 +0.013 +/- 0.204, n 1,328; B4a -0.125 +/- 0.074, n 1,114; B8 0; B3p +3.246 +/- 1.458, n 38). It found the grade sound and the option not ready to act, for the two holds below.

## Standing Holds

The option is off. It may be watched (`shadow`); it may not act (`on`, `on_shadow`). As of 2026-12-26:

1. **The four-bet-line table is refuted against people.** `docs/horse-fitted-shades.json` (`populationPoolings.refuted`) lists `src/engine/HorseHoldemTournamentReraisedOpener.data.ts`, from which this option reads the measured value of the non-all-in 4-bet line, with this option among its readers and no `acceptedOn` entry. The switch tool's check 11f refuses `on` and `on_shadow` for it (`TABLE_REFUTED_AGAINST_PEOPLE`), a rollback included, and allows `shadow` with a warning. The four-bet line itself was read apart on 2026-12-25 (lane record `pooled42/DEFS-B.md`) and cannot be told: 13 rows with a person re-raising and 9 with a person opening, where 40 from 8 people are needed.
2. **The lane lead's ruling of 2026-12-25 (2:28 PM Chicago): watch-only even if the grade passes.** Upheld on 2026-12-26 after the grade: the evidence on people is the gap.
3. **Shadow slots.** Three rows are in shadow on 2026-12-26 (`holdemFacingBetIsPlannedOnOwnEvidence`, `holdemTournamentBlindDefenceIsRobustlyPriced`, `ownPublicHistoryIsAsOfItsRead`) and three is the most the switch tool allows at once, so `shadow` is refused today (`SHADOW_CONCURRENCY_VIOLATION`) until one ends.

## Replay

Machine-read (README.md, "The Replay row"); the run row is written by the committed scorer and copied unedited.

- Replay: fixed 4; newlyWrong 1; changed 6; unchanged 6069; unjudged 1; set HVH-TRN2 restricted; scorer 1892296cc9a; source placed verdict-only; arm on vs off; replayed 6075 of 7657; memory pooled

What this row is. Bar B6 of the grade, run 2026-12-26 on the graded build `95c32fdfd8a2df4990973a2a3ba2669f2ec1c5f7` by the hashed `reraise25/job/b6.sh`: the HVH-TRN2 audited set (5,000 real no-limit hold'em tournament Horse preflop decisions of Dec 1 to 9; `docs/audits/2026-12-10-hvh-trn2/`) in its restricted view, which is the gate, re-decided with the switch rows of 2026-12-10 off against the same rows plus this option. Copied from `reraise25/job/runs/end-2026-12-26_00-00/T2.restricted.score.txt` (sha256 `58860e7d99dae8b4fc542950189af1fad6f82442fed9ec704e690c3c5728906c`), whose head reads:

```text
placed: 7657 audited decisions placed at a node, 0 not placed
arm off: 6075 rows; option set declared on 6075 of 6075 rows, 0 refused by today's registry; base arm; sanitized by the harness: holdemFacingBetIsPlannedOnOwnEvidence:shadow>dropped x1509, holdemTournamentBlindDefenceIsPriced:shadow>dropped x1509, omahaReraisedPotCallIsPriced:shadow>dropped x1509
arm on: 6075 rows; option set declared on 6075 of 6075 rows, 0 refused by today's registry; on vs base: holdemTournamentReraisedOpenerAllInIsRobustlyPriced; differs from base on 79 of 6075 rows; sanitized by the harness: holdemFacingBetIsPlannedOnOwnEvidence:shadow>dropped x1509, holdemTournamentBlindDefenceIsPriced:shadow>dropped x1509, omahaReraisedPotCallIsPriced:shadow>dropped x1509
refused by the harness (bounty_figures_missing): 16 nodes, 16 with an audited decision; not replayed, not scored
```

The full view of the same replay, reported beside it and not a row: fixed 4, newly wrong 0, still wrong 1. The one decision newly wrong in the restricted view is a three-handed Spin at 35 big blinds: a call became the all in; the audit prices the call +2.58 bb and the all in +0.93 bb, and the option priced the all in +6.42 bb at its worse answer. Both are chip prices with no prize factor. The difference is the re-raiser's range: the audit takes a top band of a fixed strength order and has the top of it call; the option reads the measured hands of Horses who re-raised in that cell, against which the Horse's hand has 0.55 equity. In the audit's full view a 4-bet that is not all in is the best action at that node (+6.57 bb).

## Tests

`server/src/engine/aHoldemTournamentReraisedOpenerAllInIsRobustlyPriced.law.test.ts`: the prices against an independent calculation; the people's rate; ranges calibrated against their fit sample through the pricing path; every class at every node gives one answer (the all in) or every handed answer untouched, exactly by the rule; strong hands, deeper stacks, all-in re-raises, limp-re-raises, cold callers and cash untouched; the prize zone; seeds; off is off; precedence; cost. The generic final-step law covers it too.

## Off Status

- Off status: ready. OFF; Evidence MET on Horse-only evidence (graded once 2026-12-26 on 95c32fdfd8a2, every judged bar passed, people not judged); watch-only next: `shadow` when a shadow slot is free. `on` and `on_shadow` stay refused until the refutation of the four-bet-line table against people closes in docs/horse-fitted-shades.json and the lane lead lifts the watch-only ruling of 2026-12-25.
