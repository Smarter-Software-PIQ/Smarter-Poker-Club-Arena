# holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by `supabase/migrations/20261222070034_horse_option_register_short_first_in_priced_v_small_open.sql` (2026-12-22). Never on, never in shadow. Graded once, 2026-12-31, on hands dealt from 2026-12-24 00:00 to 2026-12-31 00:00 Chicago (lane `firstin24/job`, run by the lane lead through the lane's grade guard: `STATUS=CLEAN`, `job_exit=0`, `exit=0`): **Evidence NOT MET** (`B6 TWO-WAY; B10 PAIR; B13 UNDER THE GUN TO HIJACK, its own cell; B14 CUTOFF, BUTTON, SMALL BLIND`). Bars: lane record `plo-lead16-01BNteGa/firstin24/BARS-B.md` (sha256 `5e5ea15a4521db918a973ba2106a23ff0b32904e203e79dde7d8064524550aaf`), written before the code and before any hand of the grade window existed. `BARS-AMEND-1.md` (sha256 `8117e00fbce6a04282a413a1bc7260fef2ad2810a25649afab03a558be36f259`), written 2026-12-22 after a full run of the grade on seen hands and before the window opened, corrects how the grade values kept shoves, matches opens and judges scope; the option code did not change. `BARS-AMEND-2.md` (sha256 `255b208f578e4f383c12dc090cf1185adacb7565d3bca73206bd87e336a1710b`), written the same day on the lead's order, gives under the gun, lojack and hijack their own cell (200 valued changes, open less fold above two standard errors, kept folds worth less than changed ones). Real finishes more than two standard errors below the played action, in the window or pooled with the fitting week, stop the switch-on for a look. No live shadow sample is evidence for it (lane rule). Stays OFF.

Built 2026-12-22 by PLO lead-24 worker firstin24 (branch `agent/plo-lead24/firstin24`). Standing rulings it keeps: no open shove of 20-35 bb from early position (it never adds a shove), tournament Horses are not passive (every change enters the pot with a raise), short stacks understand their value and position (priced by seat, depth, cover, prize money and knockout heads; nothing within 2% of the money, where it has no proof), no blanket rule, and whether a player is a person never decides (no label is read).

## Why

Measured on every No Limit Hold'em tournament hand dealt 2026-12-14 to 2026-12-21 (376,161 hands, 787,393 first-in decisions of Horses), luck-adjusted chips, group means, errors clustered by player:

- Folds first in at 10-25 bb of hands that other Horses really open in the same seat, depth and cover: the open earned 0.75 +/- 0.04 bb over folding on the classes this option changes (10,749 folds of 8 days, 109 with a person live): under the gun +0.26 +/- 0.08, lojack +0.30 +/- 0.10, hijack +0.69 +/- 0.11, cutoff +0.55 +/- 0.12, button +0.79 +/- 0.10, small blind +1.26 +/- 0.15.
- **Under the gun, lojack and hijack are NOT proven.** Their gain rests only on matched opens of other Horses. The floor that needs no matching (how often everybody folds, counting the whole open lost whenever anyone continues) is +0.17 +/- 0.05 bb above folding from the cutoff, button and small blind, but -0.38 +/- 0.04 bb from the early seats, so it does not settle them. The grade does.
- Who opens a marginal hand is the Horse's style, not a better spot: those opens earn the same for the tightest quarter of Horses (+0.51 +/- 0.09) and the loosest (+0.59 +/- 0.08).
- A covered Horse never opens small from the cutoff at 10-15 bb or from the button and small blind at 10-20 bb: no evidence, nothing built there. Opens that should fold: 62 seen, -0.01 +/- 0.64: nothing to build.
- Cause in source: `docs/horse-root-causes.d/a-short-stack-first-in-never-priced-the-small-open.md`.

## What It Does

Where the finished preflop answer is a fold, whoever made it (the push/fold chart, the opening bars or the option that turns a losing shove into a fold), and the Horse was folded to with 10-25 bb effective, the fold is compared with a 2.2 bb open and becomes it only where the class was opened at least 10 times and at least 15% of the time in that cell and the open beats the fold by more than two standard errors of its price. The fold is valued at the whole stack behind, with no waiting charge, which leans to the fold.

The price (`server/src/engine/HorseHoldemFirstInShortStackPrice.ts`, table `HorseHoldemFirstInShortStackPrice.data.ts`, fit `server/scripts/holdem-first-in-short-stack-fit`): chips against folding of really played opens (n 87,306) and shoves (n 64,186) by hand class, seat, effective depth and cover, with their error; the shares of the outcomes, so that once entry is closed the same chips are valued as prize money by the exact Malmuth-Harville quadrature of the short-stack open-jam option; the knockout head of a covered player for the share of hands that win his stack. While entry is open chips are the value. It stands aside with a declared reason (`FIRST_IN_WHY_NOT`): satellite, All-In-Or-Fold, no trusted context, no ante, two dealt, within 2% of the money or on the bubble, outside 10-25 bb, never played here, no readable head, no legal raise.

Order with the other first-in options, on the finished answer (`HorseLogic.firstInShovePricedAgainstTheOpen`, `firstInFoldPricedAgainstTheOpen`): the shove against the open first (holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen), then holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost may fold a remaining shove, then the fold against the open (holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen). With all three on the answer is the best of the three prices.

Constants (all in `docs/horse-prize-pressure-thresholds.json`): `FIRST_IN_MIN_BB` 10, `FIRST_IN_MAX_BB` 25, `FIRST_IN_OPEN_BB` 2.2, `FIRST_IN_ERRORS` 2, `FIRST_IN_NEAR_MONEY_SHARE` 0.02, `FIRST_IN_SHOVE_SHARE` 0.8.

Receipts: `holdem_tournament_first_in_fold_v_open_unpriced_seen`, `holdem_tournament_first_in_fold_v_open_kept_seen`, and the per-hand rule receipt `holdem_tournament_first_in_fold_became_the_open` on exactly the changed decisions (fold -> 2.2 bb raise).

## Prior anchor

- Baseline: really played first-in opens and shoves of the whole Horse population against everyone who was behind them.
- Population weight: every played hand counts once; errors are clustered by player.
- Own record: none; no player's history or label is read.
- No unshown cards: the fit reads the acting Horses' own classes only; the engine reads only the deciding Horse's own cards.

## Evidence

Not graded. Seen data only (cross-fitted: prices from half the events, decisions and results from the other half): 10,749 folds become opens in 8 days (1,344 a day), +0.75 +/- 0.04 bb each, valued on really played opens of the same class and cell. Real finishes over the same 8 days have no power (standard error 5 to 18 hundredths of a percent of the prizes against an expected gain of 2 to 3) and prove nothing either way; for this option the prize line leans down (-7.1 +/- 3.5, n 22,765, not explained by the Horse's style) while the cash rate leans up (+0.7 +/- 0.6 points): an open risk the grade reads again on fresh hands. The price held out by event is inside 0.10 bb + 2 standard errors in every class of 300 or more hands by size, seat, stage, hand type and bounty.

### Grade 2026-12-31

One grade, run once on the completed window 2026-12-24 00:00 to 2026-12-31 00:00 Chicago (`firstin24/RUN-GRADE.sh B "2026-12-31 00:00"` through `lead21/tools/grade-guard.sh`, after tooling repair `firstin24/JOB-AMEND-SVD-20261231.md`). Guard line: `GRADE-GUARD 2026-12-31 10:53:55 CST name=firstin24-B STATUS=CLEAN job_exit=0 exit=0 detail=job exit 0, no sub-step failed, every expected output has rows`. Verdict (`firstin24/job/runs/end-2026-12-31_00-00/verdict-B.txt`, sha256 `3918084defef664f83e2e34656e66cad2382e669a37c66ff67354870d7d409b8`):

- Passed: `B0` (`0` differ of `9,252`), `B1 SCOPE`, `B2 CHIPS` (`+0.354 +/- 0.100 bb`, `n 613`), `B3`, `B4 PRIZE` (`+1.879 +/- 0.805 bp`, `n 175`), `B5 NEAR THE MONEY`, `B7 PLAYED MINUS PRICED` (`1` of `36` classes outside `0.10 bb + 2 SE`), `B8 COST` (`median 1.00, p99 1.23`), `B9 DETERMINISM`, `B11 REAL FINISH` (`prize +1.0 +/- 3.8 bp, cash +2.8 +/- 0.9 points`, `n 11,820`), `B16` (`0` of `1,524`).
- Failed: `B6 TWO-WAY` (opening kept folds `+0.272 +/- 0.133` vs changed `+0.354 +/- 0.100`; opens priced below `0` earned `+0.512 +/- 0.246`, `n 403`), `B10 PAIR` (`13` of `2,444`), `B13 UNDER THE GUN TO HIJACK` (`+0.136 +/- 0.124 bb`, `n 428`, vs kept folds `+0.317 +/- 0.143`), `B14 CUTOFF, BUTTON, SMALL BLIND` (`+0.860 +/- 0.154 bb` on `n 185`, under the `200` minimum).
- Result: `VERDICT: Evidence NOT MET (B6 TWO-WAY; B10 PAIR; B13 UNDER THE GUN TO HIJACK, its own cell; B14 CUTOFF, BUTTON, SMALL BLIND)`. Option stays OFF; any follow-up is a new default-OFF `CO/BTN/SB`-only option with its own bars and grade.

## Replay

- Replay: NOT RUN (graded 2026-12-31 on the Dec 24-31 window: Evidence NOT MET on B6, B10, B13 and B14; option stays OFF)

## Tests

`server/src/engine/aShortStackFirstInPricesAllThree.law.test.ts`: every first-in short-stack spot carries three finite prices or a declared reason; the engine's price equals the fit's on 48 random spots; off is off; on, only fold -> 2.2 bb raise, the receipt on exactly the changed decisions; nothing facing a raise, at a cash table, in a satellite or within 2% of the money; nothing inside two standard errors; no early seat and no covered late seat is compared where it was never played; the pair with the shove-to-fold option; determinism, no clock population, cost at most 1.5x.

## Off Status

- Off status: dead. Graded 2026-12-31 (window Dec 24-31, STATUS=CLEAN): Evidence NOT MET on B6 two-way, B10 pair (13/2,444), B13 UTG-HJ (+0.136 +/- 0.124 bb, n 428, below kept +0.317), and B14 CO-BTN-SB sample size (+0.860 +/- 0.154 bb on n 185, needs 200).
