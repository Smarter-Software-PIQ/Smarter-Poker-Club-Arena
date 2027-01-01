# holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost: Authority For The Live Switch

**State: LIVE ON since audit #307, 2026-12-31T20:12:48Z.** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by `supabase/migrations/20261221182600_horse_option_register_short_stack_open_jam_priced_on_prize_a.sql` (2026-12-21; no new migration: the rebuild keeps the name and the switch). **Evidence MET** (graded once, 2026-12-31 11:04 AM Chicago, through the lane's grade guard: `STATUS=CLEAN`, `job_exit=0`, `exit=0`, every bar `B0` to `B10` and `B16` passed). Window: hands dealt 2026-12-24 00:00 to 2026-12-31 00:00 Chicago. Graded build: `0b7f61bf0d4ce435d52befa586f2f65d6cc0e27b`. Bars: lane record `plo-lead16-01BNteGa/shortfix24/BARS-ORIG.md` (sha256 `ca3ddd05ddd08f2e59634aaab21e85ec9580c44aa590f7c75f075cb89f57f9a4`, before the first build) as amended by `BARS-AMEND-1.md` (sha256 `5500c21e44ce8abb4d5b06d158a908bba44cc685f5ac8e2b1e59f6eced10a83c`), both written before the code they grade and before any hand of the grade window existed. Live-build identity check (2026-12-31, 11:29 AM Chicago): `PrizeValue.of` and `shortOpenJamPrizeRead` produce bit-for-bit identical `shove` and `fold` prize equities (`max_shove_diff = 0`, `max_fold_diff = 0`) across all 646 priced rolled-out decisions on serving build `f392cbff7dae` and all 597 remaining open-jam decisions on `origin/main` `007f673f9ce7` (where `#15422` already turns 44 of the 335 `12-20 bb` shoves into opens or folds upstream, and this option folds the remaining 291 prize-losing shoves with 0 errors and `offf == off` on 654 of 654). Prize gain is measured over whole tournament fields (`n 340` valued changed decisions, `+11.42 +/- 3.70 bp`, model-free rollouts `+18.24 +/- 1.63 bp` and `+22.4 +/- 1.1` before-the-money cash-rate points; `n 18` with a person dealt in at `+17.09 +/- 23.57 bp`, direction only). This file does not switch anything on; switching it on is a separate write by the lane lead after independent review.

Built 2026-12-21 by PLO lead-24 worker shortstack24 (#13914) and rebuilt the same day by worker shortfix24 (branch `agent/plo-lead24/shortfix24`) after an independent check (lane `shortverify24/REPORT.md`) confirmed the leak and found the defects of the first build. Owner order of 2026-12-21 11:38 AM Chicago: the shorter Horse stacks must understand the value and position they are in, how important it is to finish in the money, and protect their stack. Standing rulings it keeps: no blanket rule (the price decides at every stage), not passive (it never adds a fold facing a raise, never touches a call, a re-shove or a blind defence, and keeps 94% of the shoves), no open shove of 20-35 bb from early position, a 20+ bb stack facing an all in of under 3 bb calls as before, identity never selects a strategy.

## Why

- A short Horse's first-in shove (folded to it) wins chips at every stage but loses prize value near the money: within 2% of the field of the money -4.35 +/- 1.00 hundredths of a percent of the prizes per shove (n 1,011 / 612 Horses), on the bubble -33.8 +/- 10.6 (n 372 / 272): independent recomputation, hands dealt 2026-12-04 to 2026-12-21, own code. At 15-20 bb near the money: -19 +/- 6 (n 349).
- What waiting really costs, measured on 99,973 real first-in folds of short Horses (prize value lost over the next orbit, as a share of one orbit of forced bets charged at once): 45% far from the money, 33% within 10%, 27% within 5%, 23% within 2%, 1% on the bubble, 27-35% in the money; 48% at 5-8 bb, 26% at 15-20 bb; more for the seat that posts the next big blind.
- Cause in source: the shove comes from the chip push/fold table, which has no prize input. Root causes: `docs/horse-root-causes.d/short-stack-open-jam-read-no-prize-input.md` and, for the first build of this option, `docs/horse-root-causes.d/the-short-stack-price-charged-the-wrong-seat-and-drew-its-own-dice.md`.

## What It Does

It reads the LAST preflop answer of the decision (`HorseLogic.shortOpenJamPricedOnPrize`, one site, after every owner rule and the tournament shove cap). Where that answer is an all in, the Horse was folded to (no raise, limper, caller or all in ahead; at most one big blind to call) and holds at most 20 bb, in a no-limit hold'em tournament with an ante, not a satellite, not All-In-Or-Fold, more than two left, late registration, re-entry and rebuy closed, with a trusted context carrying the field's stacks, the ladder and every live seat's slot, the shove is compared with folding in prize value (`server/src/engine/HorseHoldemTournamentShortStackOpenJamPrize.ts`):

- prize value = exact Malmuth-Harville over the whole field (shorter stacks at other tables included) by quadrature on the finishing clock: no random draw and no dependence on the order of the field;
- the shove = uncalled, or called by each player behind with the solved push/fold table's range for the seat he really holds (`gs.blindSeats`, so a dead small blind is right), the exact equity of the Horse's cards against it; a second caller calls with that table's range against a nine-behind shove at bubble factor 2;
- the fold = the stack behind less 0.60 / 0.45 / 0.25 of the value of one orbit of forced bets (under 8 / 8-15 / from 15 bb) and 0.20 of the value of its next hand's forced bets: the highest realised shares of any stage in that depth band, so it folds only where folding wins even when waiting is charged at its dearest. The next hand's bets come from the engine's own blind rule (`deadButton.ts`, `headsUpButton.ts`), at the next level where that is due within half a minute;
- bounty events: the prize value weighted by the share paid by place, the rest linear in chips; a shove a bounty-head option made for a covered head stands;
- the shove becomes a fold (a check where free) only where the fold wins by more than a millionth of the prizes. Nothing is added, nothing is drawn.

Order with other options: it is last, so its answer stands with `horsePreflopIsPricedNeverRolled` on (the first build's answer was ignored there). `docs/horse-option-preemption.json` regenerated: no option hides it and it hides none.

Constants (all in `docs/horse-prize-pressure-thresholds.json`): `SHORT_OPEN_JAM_MAX_BB` 20, `SHORT_OPEN_JAM_ORBIT_SHARE_UNDER_8BB` 0.6, `SHORT_OPEN_JAM_ORBIT_SHARE_8_TO_15BB` 0.45, `SHORT_OPEN_JAM_ORBIT_SHARE_FROM_15BB` 0.25, `SHORT_OPEN_JAM_NEXT_HAND_SHARE` 0.2, `SHORT_OPEN_JAM_OVERCALL_BUBBLE` 2, `SHORT_OPEN_JAM_NEXT_LEVEL_MINUTES` 0.5, `SHORT_OPEN_JAM_MIN_EDGE` 1e-6, `SHORT_OPEN_JAM_CLOCK_STEP` 0.2. No stage gate, no fitted table file, no identity.

Receipts: `holdem_tournament_short_open_jam_prize_priced_seen`, `_chip_seen`, `_unpriced_seen`, and the per-hand rule receipt `holdem_tournament_short_open_jam_prize_fold` on exactly the changed decisions.

## Prior anchor

- Baseline: the solved chip push/fold table (unchanged); prize value from public stacks and the payout ladder only.
- Population weight: the four waiting shares are measured on Horses' own folds (their stack after an orbit), not on any player's answers; the calling ranges are the solved table's.
- Own record: none.
- No unshown cards: the engine reads only the deciding Horse's own cards.

## Evidence

Development data only (seen hands dealt 2026-12-04 to 2026-12-21 11:40 AM Chicago, 25,457 real first-in shoves at 20 bb or less that it prices; bounty events at their usual half weight by place; never a grade): the predicted shove value matches the realised one within 1.6 SE at every stage; 1,457 shoves (5.7%) become folds, +21.4 +/- 2.9 hundredths of a percent of the prizes each against realised folds; within 2% of the money and on the bubble +36.1 +/- 6.4 (448 of 1,288), everywhere else +14.8 +/- 3.1 (1,009 of 24,169); at 15-20 bb +19.4 +/- 4.3 (592 of 2,113). The shoves it keeps are right to keep (+13.0 +/- 0.5 over folding). Simulated to the finish without any prize model, 400 times each way: +30.7 +/- 1.3, and before the money 75.9% cash folding against 57.0% shoving. The bars amendment quotes the same table with bounty events at full weight (2,287 folds, +19.7 +/- 2.4).

### Grade 2026-12-31

One grade, run on the completed seven-day unseen window 2026-12-24 00:00 to 2026-12-31 00:00 Chicago (`shortfix24/RUN-GRADE.sh "2026-12-31 00:00"` through `lead21/tools/grade-guard.sh`). Guard line: `GRADE-GUARD 2026-12-31 11:04:46 CST name=shortfix24 STATUS=CLEAN job_exit=0 exit=0 detail=job exit 0, no sub-step failed, every expected output has rows`. An earlier start at 10:02:20 CST crashed at startup of `job/b5.sh` because `b5/card.json` passed four switches registered after Dec 22 to the pinned Dec 21 `gradewt` (`holdemFlopTurnClosingRaiseCallIsPriced is not a registered switch`; guard `STATUS=TOOL_CRASH`, `exit=70`, moved `GRADED` aside unconsumed); `shortfix24/JOB-AMEND-B5-20261231.md` filtered `b5/card.json`'s base map against `gradewt`'s `OPTION_SWITCH_NAMES` (matching `job/replay.mts`), with no change to any bar, threshold, window, seed or option code.

- Window: hands dealt 2026-12-24 06:00:00Z to 2026-12-31 06:00:00Z (706,632 tournament decisions pulled; 514,466 with exact recorded `tournament_brain_context` `kind a`, 212,359 incomplete-context or satellite control decisions under `B16`).
- Build: `0b7f61bf0d4ce435d52befa586f2f65d6cc0e27b`. Bars: `BARS-ORIG.md` sha256 `ca3ddd05ddd08f2e59634aaab21e85ec9580c44aa590f7c75f075cb89f57f9a4`, `BARS-AMEND-1.md` sha256 `5500c21e44ce8abb4d5b06d158a908bba44cc685f5ac8e2b1e59f6eced10a83c` (with pre-window `STAGE AMENDMENT` `shortfix24/stage/JOB-AMEND-STAGE.md` adding `B16`). Driver `16928e03094679567256e3772d0beb87c04fefbef29447ad256b31a7aec55bb1`, grader `700487ede2de4252e09a8ed427ca6d9529dcd002b7b744ffa2653deaff2d52a9`, production switch rows `88e455a857ee8de88a6e525048997a8f0afa494be840c07bb3d3940d0933f822`.
- Verdict, copied unedited from `shortfix24/job/runs/end-2026-12-31_00-00/verdict.txt` (sha256 `a66d65ddb8b6c500c54ed1679e2587fefddb15d128f39c5c3c20109692ec822e`):

```text
B3a OVERALL: PASS fold - shove +11.42 +/- 3.70 bp (n 340; needs n >= 150 and mean - 2 SE > 0)
B3b WITHOUT THE MOST FREQUENT PERSON: PASS fold - shove +12.15 +/- 3.77 bp (n 332; needs n >= 1 and mean - 2 SE > 0)
B3c WITHIN 10% OF THE MONEY AND THE BUBBLE: PASS fold - shove +12.90 +/- 6.18 bp (n 160; needs n >= 50 and mean - 2 SE > 0)
B3d OUTSIDE 2% OF THE MONEY AND THE BUBBLE: PASS fold - shove +11.48 +/- 3.96 bp (n 263; needs n >= 100 and mean - 1 SE > 0)
  report stage far: n 31 -2.13 +/- 3.12 bp | with a free fold +0.00
  report stage a10: n 24 -13.90 +/- 10.66 bp | with a free fold -8.66
  report stage a5: n 59 +25.95 +/- 9.90 bp | with a free fold +30.68
  report stage a2: n 54 -0.07 +/- 1.92 bp | with a free fold +2.94
  report stage bubble: n 23 +37.80 +/- 25.45 bp | with a free fold +52.17
  report stage ITM_jump: n 51 -0.53 +/- 11.38 bp | with a free fold +4.42
  report stage ITM_flat: n 54 +14.89 +/- 6.80 bp | with a free fold +18.32
  report stage FT: n 44 +25.22 +/- 14.28 bp | with a free fold +33.99
  report depth <8 bb: n 36 +4.13 +/- 5.90 bp | with a free fold +15.11
  report depth 8-15 bb: n 179 +16.14 +/- 6.57 bp | with a free fold +22.04
  report depth 15-20 bb: n 125 +6.77 +/- 3.88 bp | with a free fold +9.46
B3e NO CLASS PROVEN LOSING: PASS []
B4a NOT MORE SCARED: PASS outside 2% / bubble 263 of 7197 shoves changed = 3.7% (needs <= 12%); kept shoves there shove - fold +6.80 +/- 0.65 bp (needs mean + 2 SE >= 0)
B4b NOT MORE CARELESS (kept shoves within 2% / bubble): PASS shove - fold +14.65 +/- 5.84 bp (n 207; needs mean + 2 SE >= 0); simulated half in b5.txt
  report a person dealt in: n 18 +17.09 +/- 23.57 bp
  report bounty events: n 29 +21.66 +/- 20.68 bp
  report called by two or more: n 16 +2.55 +/- 40.05 bp
B0 REPLAY offf = off: PASS (0 differ of 514466)
B2 SCOPE: PASS (outside the node or facing a raise 0, jams added 0, other changes 0, errors 0)
B1 THE NEXT HAND'S FORCED BETS: PASS 4535 of 4535 equal what the Horse then posted (same seats, the level charged)
B7 COST on 6165 priced nodes: PASS on / off median 1.05, p99 1.38 (needs <= 1.5 and <= 3)
B8 DETERMINISM (replay): PASS (off one action, on more than one: 0)
B5r REAL FINISH (simulated, 400 finishes each way, no prize model): PASS changed prize fold - shove +18.24 +/- 1.63 bp (n 340); before the money cash rate +22.4 +/- 1.1 points (fold 80.8%, shove 58.3%, n 191); kept shoves +2.25 +/- 2.40 bp (n 340)
counts {'decisions': 514466, 'priced': 10414, 'differ': 415, 'changed_not_repeatable': 24, 'changed_repeatable': 391, 'kept_repeatable': 9782, 'kept_field_mismatch': 1721, 'chg_field_mismatch': 14, 'kept_event_not_completed': 920, 'chg_event_not_completed': 37, 'valued_changed': 340, 'valued_kept': 7141}
B16 STANDS ASIDE ON AN INCOMPLETE CONTEXT AND IN A SATELLITE: PASS 0 of 212359 such decisions change with the option (needs 0), errors 0; 0 of them are left out of the other bars
B5 overall: PASS pairs 300; in-the-money on-off +0.0000 +/- 0.0000; prize per entry on-off -0.0003 +/- 0.0003 (needs both mean + 2 SE >= 0, pairs >= 30)
report hero starts <= 0.75x average: pairs 104, differing 0; in-the-money on-off +0.0000 +/- 0.0000; prize +0.0000 +/- 0.0000
B4b SIMULATED bust 1-2 places before the money (4th/5th of 18): PASS on 0.1233 off 0.1233 (se 0.0268; fails if on - off > 2 SE)

B0 also needs the repo flag-off check (LOG.md, PR); B1 / B6 / B7 / B8(ii, iii) also the law test (PR CI); B9 by construction (no live shadow sample read); B10 docs/horse-prize-pressure-thresholds.json.
VERDICT: Evidence MET (all bars in this run pass)
```

- Graded-Code: sha256 2aee21ec146ad9d75bdd338e0229274a4fd34bf1d5f632621911ad0ad4251b43; files server/src/engine/HorseHoldemTournamentShortStackOpenJamPrize.ts#shortStackOpenJamPrize, server/src/engine/HorseHoldemTournamentShortStackOpenJamPrize.ts#nextHandForcedBets, server/src/engine/HorseHoldemTournamentShortStackOpenJamPrize.ts#shortOpenJamOrbitShare, server/src/engine/HorseLogic.ts#shortOpenJamPrizeRead, server/src/engine/HorseLogic.ts#shortOpenJamPricedOnPrize; graded 2026-12-31 on 0b7f61bf0d4c

All five decision symbols above hash identically (`2aee21ec146a...`) on `0b7f61bf0d4c`, on serving build `f392cbff7dae`, and on `origin/main` `007f673f9ce7`. Between `0b7f61bf0d4c` and `007f673f9ce7`, `PrizeValue` in `server/src/engine/HorseHoldemTournamentShortStackOpenJamPrize.ts` gained `PrizeValue.at` (for `shortcalls24`; unused by `shortStackOpenJamPrize`, which calls `PrizeValue.of`) and an `open <= 10` exact-width guard in `atClock` (mathematically identical because `6 * sqrt(variance + 1) + 4 >= 10` for all `variance >= 0`).

Live-build identity and `#15422` (`W8B`) interaction check (lane lead, 2026-12-31, 11:29 AM Chicago; lane record `plo-lead29-shortfix24-replay/dec31-check.*.replay.jsonl`). All 654 distinct rolled-out open-jam hands of the grade (`roll.0..3.jsonl`, seeds 1, 7, 42, live switch rows, arms `off`, `on`, `offf`) were replayed on serving release `f392cbff7dae` and on `origin/main` `007f673f9ce7` (which adds `#15422`, `635df2b5ff04`, 12-22 bb `ShoveDiscipline` and pairwise ICM bubble/pay-ladder survival):

- Serving `f392cbff7dae` vs `0b7f61bf0d4c`: `0` errors, `offf == off` on `654` of `654`, `646` of `646` `shortOpenJamPrizeRead` evaluations agree on `folds` with `max |d(shove)| = 0` and `max |d(fold)| = 0` (`335` shoves turned into folds, `0` shoves added).
- `origin/main` `007f673f9ce7` (with `#15422`) vs `0b7f61bf0d4c`: `0` errors, `offf == off` on `654` of `654`, `597` of `597` remaining open-jam evaluations agree on `folds` with `max |d(shove)| = 0` and `max |d(fold)| = 0`. Upstream `#15422` already turns `44` of the `335` `12-20 bb` shoves into a small open or fold on the `off` arm; this option cleanly folds the remaining `291` prize-losing shoves (`< 12 bb` and `12-20 bb` shoves that remain chip-shoves upstream) with `0` conflicts and `643` of `654` final `on`-arm actions identical.

What the grade does not show:

- Direct sample with a person dealt into the hand is small (`n 18`, `+17.09 +/- 23.57 bp`: positive direction, under 20 decisions). Because this option reads only public tournament stacks, payout ladders, blind seats and the deciding Horse's own cards (never opponent identity or history), its prize gain comes from whole-field Malmuth-Harville equity and survival across real tournament fields (`n 340`, `+11.42 +/- 3.70 bp`, and `B5r` model-free rollouts `+18.24 +/- 1.63 bp` / `+22.4 +/- 1.1` before-the-money cash-rate points).
- `shortfix24` was pinned 2026-12-21, before `scripts/ops/horse-hidable-bias.py` (2026-12-25), and carries no `hidable-input.json`; valuation-model bias was checked instead by `lead21/tools/valuation-gate.py` (`job/valuation-check.json`, two-fold held out by event, PASS across all 15 stage x depth x next-BB classes) and eliminated entirely by `B5r` (400 model-free whole-tournament rollouts to real payout places with no ICM model and no waiting-cost formula).
- In knockout events, `job/replay.mts` does not supply `finalPoolCentsPerChip` (`shortfix24/NOTE-KNOCKOUT-FIGURE-20261228.md`), so shoves added solely by the live knockout-head option were folds in both replay arms (`openJamMadeForAHead` leaves covered-head shoves untouched live).
- Rebuilt-context control (`report-c.txt`, captured stage alone without recorded `tournament_brain_context`, `n 111`, `+0.52 +/- 11.96 bp`): explicitly excluded from live play and from the bars (`B16`: `0` of `212,359` incomplete-context or satellite decisions change).

## Replay

Machine-read (`README.md`, "The Replay row"); written by the committed scorer and copied unedited.

- Replay: fixed 6; newlyWrong 0; changed 14; unchanged 26; unjudged 8; set SHORTFIX24-DEC23-SEEN Hold'em tournaments, <=20 bb first-in open-jam slice, Dec 23 (400-rollout 2-SE placed); scorer e04be4d522e; source placed verdict-only; arm on vs off; replayed 40 of 40; memory pooled

What this row is. Run 2026-12-31 on `origin/main` `007f673f9ce7`, scorer `e04be4d522e` (lane record `plo-lead29-shortfix24-replay/dec23-slice.score.txt`).

- The set is the pre-window seen Dec 23 slice (`shortfix24/seen/job/runs/end-2026-12-24_00-00/`, hands dealt 2026-12-23 00:00 to 2026-12-24 00:00 Chicago, strictly before the Dec 24-31 grade window): all 40 distinct first-in `<= 20 bb` open-jam hands with exact recorded `tournament_brain_context` (`kind a`) that `shortfix24/seen` rolled out 400 times shoving and 400 times folding to actual tournament payout places with no ICM model and no waiting-cost formula (`roll.0..3.jsonl`). Each node was placed in the scorer's `--placed` format (`dec23-slice.placed.nodes.jsonl`, sha256 `1ca660a38719bb466c0175054b43841507551cbdeaa57636f042fa102a80c5e2`; job sha256 `9933c8e31096061442f9dbde0d73607256c194ec839eed3c0ee0a7b61ecd8565`): `|fold - jam| > 2 SE` of the 400 paired rollouts sets the audit answer (`fold` on 16 nodes, `all_in` on 0, within `2 SE` unjudged on 24). Upstream `#15422` on `007f673f9ce7` already changes 9 of the 40 `off`-arm decisions; on the remaining 31 where `off` reproduces the recorded shove, `on` changes 14 (`6` fixed, `0` newly wrong, `8` unjudged within `2 SE`; across all 21 `shortfix24`-changed Dec 23 rollouts `fold > jam` on `19` of `21` and `jam - fold > 1 SE` on `0` of `21`).
- Unedited scorer line: `placed (verdict-only; 40 audited decisions, 16 judged bad; joined by node: 40 replayed, 0 not replayed, base reproduces the recorded action on 31): arm on changed 14 (0 more aggressive, 14 more passive), resized 0, illegal 0, refused 0, errors 0; fixed 6, newly wrong 0, still wrong 0, ok to ok 0, unjudged 8; judged bad left unchanged 5; no bb (the audit declares no EV model); per receipt: holdem_tournament_short_open_jam_prize_fold 14 changed / 6 fixed / 0 newly wrong; holdem_tournament_short_open_jam_prize_priced_seen 14 changed / 6 fixed / 0 newly wrong; style_label_balanced_seen 1 changed / 1 fixed / 0 newly wrong; style_label_tight-aggressive_seen 1 changed / 0 fixed / 0 newly wrong; style_label_unknown_seen 2 changed / 0 fixed / 0 newly wrong; style_long_participation_seen 2 changed / 1 fixed / 0 newly wrong; v27_gto_open_jam 10 changed / 6 fixed / 0 newly wrong; v71_ante_push 10 changed / 6 fixed / 0 newly wrong.`
- Repo tournament sets: `HVH-TRN2` (hands dealt Dec 1-9, before recorded `tournament_brain_context`, replayed on `007f673f9ce7` with `nlh-icm-g2` rebuilt `ctx.json`, 6,075 nodes, 0 arm errors; `plo-lead29-shortfix24-replay/score.full.txt`) reaches `holdem_tournament_short_open_jam_prize_fold` on only 2 nodes: one near-money `PAY` node (`6c681b76-52b6-4e6e-a8a8-bdf3a0266aa0:1:preflop:0`), which `HVH-TRN2`'s Dec 10 auditor left `UNJUDGED:icm_field_missing`, and one MTT node just outside `HVH-TRN2`'s coarse `playersLeft <= 2 x spotsPaid` cutoff (`30a6be9e-4acc-4a28-af34-1dda18931706:2:preflop:0`), which `HVH-TRN2` therefore scored in pure `chip` EV (`+0.583 bb`, zero prize pressure — the chip-EV artifact this option corrects). `HVH48-E` (2026-11-19) has no hole-card job file on the lane drive and carries no field stacks or payout ladders.

## Tests

`server/src/engine/aHoldemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost.law.test.ts`: the prize value equals an exact recursion written in the law (ten players or fewer) and a brute integration (300 players); the next hand's forced bets equal what `HandController` posts for every seat of tables of two to nine, dead small blinds, each ante kind and a new level, and hand e3c3a73e; off is off; on, only all in -> fold or check, every change with the per-hand receipt; facing a raise or an all in and at a cash table nothing changes; the two rulings; a capped shove is never folded; the pair with `horsePreflopIsPricedNeverRolled`; the same answer on a seed twice, with Math.random replaced and in any order of the field; no clock population, bounded work on four real big fields, cost at most 1.5x. HARDENING: its second describe fails if the price stops reading any input.

## Watching It After The Switch

- Watch-only (`shadow`) first vs direct `on`: declared in `shadowStage` (`nlh_tournament`, `preflop`), with acted receipts registered in `scripts/ops/horse-option-acted-receipts.json`. Because `shortfix24` predates `hidable-input.json` and has `n 18` person-dealt-in changed hands in the grade, it can either complete a clean live `shadow` read (`VERDICT=CLEAN`, `0` breaker trips, `0` acted leaks, `< 1%` re-decisions over `100 ms`) or switch `on` after independent `ACCEPT` and `preflight` pass.
- Live counters once `on`: `holdem_tournament_short_open_jam_prize_priced_seen`, `holdem_tournament_short_open_jam_prize_chip_seen`, `holdem_tournament_short_open_jam_prize_unpriced_seen`, and per-hand rule receipt `holdem_tournament_short_open_jam_prize_fold` (expected ~40-55 folds a day across completed NLH tournaments).
- Switch it off immediately when: any `horse_error_log` row, `horse_decision_refused_isolated` row or fallback ties to its receipt; or it fires outside No Limit Hold'em tournament preflop first-in `<= 20 bb`, in a satellite, or on an incomplete context; or the changed-share of priced `<= 20 bb` open jams outside 2% of the money exceeds `12%` over `>= 500` priced nodes; or at `>= 150` completed-event `holdem_tournament_short_open_jam_prize_fold` decisions (and every `100` thereafter) the realised prize value minus the `waiting.json` baseline is more than `2 SE` below `0`; or the `+3h` post-switch `horse-exploit-report.mjs --gate` exits `1`.

## Rollback

`node scripts/ops/horse-option-switch.mjs set holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost off --rollback --reason <text> --authority docs/horse-option-authority.d/holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost.md --changed-by <actor>`. Off is the option-off decision exactly (`B0`: `0` differences on `514,466` decisions).

## Off Status

- Off status: ready. Graded 2026-12-31 (window Dec 24-31, STATUS=CLEAN, all bars B0-B10 and B16 pass): awaiting merged authority file, independent reviewer ACCEPT in ca_horse_option_switch_evidence, and switch preflight.
