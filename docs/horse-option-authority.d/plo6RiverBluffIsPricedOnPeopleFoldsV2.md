# plo6RiverBluffIsPricedOnPeopleFoldsV2: Authority For The Live Switch

**State: OFF.** Source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261209001001_horse_option_register_plo6_river_bluff_v2`; switchable `off / shadow / on_shadow / on`. **Evidence NOT MET for PLO6 cash: every pre-written bar (B1-B11) passed on the graded code, but the repository's required audited replay (EveryHorseOptionRecordsItsReplay; HVH48 auditor C, PLO6) reads fixed 0, newly wrong 5 of 9 changed decisions (see "Replay").** This file does not authorize switching the option on: switches are made only by the lead through the delivery path.

Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play is audited and improved fully. This supersedes the 2026-11-19 "PLO6 never" notes (HorseOmahaOptionGameScope.ts header, HorsePlo45High.ts) for PLO6 work done under that order.

Built 2026-12-08 by PLO lead-16 worker plo6-river-v2 (session 01BNteGa). Successor to `plo6RiverBluffIsPricedOnPeopleFolds` (v1, PR #12995, Evidence NOT MET: B4b, B6). Lane record: `plo-lead16-01BNteGa/plo6-river-v2/` (LOG.md; bars `bars/BARS-A.md`, sha256 90249af97654f0402815ace041019c8033cc486c24ec8b0352ac399d5f51608a, written before the build; results `out/gradeA.json`, `out/gradeA-analysis.txt`, `out/probesA.log`, `out/mutationsA.log`).

## The Defect It Answers

v1's one grade failed B6 (89 bets of an amount the legalizer had rounded, never priced) and B4b (a calling station bluffed before his record built up, -0.905 +/- 0.425 bb/100, -2.1 SE), and its people fold cells counted each answer once, so one player's habit was the population wherever a cell was read. Root cause: `docs/horse-root-causes.d/plo6-river-bluff-v1-priced-an-amount-it-did-not-bet.md`. The underlying leak is v1's: Horses bluff 0.2% of 806 shown PLO6 river bets while people fold 64.8-70.0% to Horse river bets of a third of the pot or more (`docs/horse-root-causes.d/plo6-river-bluff-was-never-priced.md`).

## What It Does

PLO6 high cash (one board, no bomb pot, not a tournament), heads-up river, nothing to call, a final CHECK (`HorsePlo6RiverBluffV2.ts`; v1's spot, range cell and exact six-card card removal):

1. every card-impact candidate amount is legalized FIRST; only legal amounts are priced (`omahaRiverOpeningPrice`); the bet is re-legalized and must equal the priced row's amount or nothing changes;
2. people's fold multiplier for the bet's line and size is the first usable cell of `HorsePlo6RiverBluffV2Tables.json` (`scripts/ops/plo6-river-bluff-v2-fit.mjs`): each PLAYER counted once (the mean of per-player folds / equilibrium folds), refused when one player holds over 1/3 of the cell's answers, the top three over 2/3, or under 5 players. Order: PLO6 -> PLO4+PLO5 pooled -> PLO4 -> PLO5 (each line+size, size, line, all) -> equilibrium. **On the 30 days to 2026-12-08 every PLO6 cell (13 players, top1 0.61), every PLO4+PLO5 cell (top1 0.49-0.54) and every PLO5 cell (top1 0.69-0.77) is refused; the PLO4 cells are read (29 players, top1 0.25);**
3. his own river record (`HorseMind.riverBetFoldRecordOf`) enters RELATIVE to the population, with the measured between-player spread (relative sd of per-player multipliers, PLO4 0.576) as its prior, combined by precision with his answers; the bluff is priced at the lower 0.75 bound of the multiplier (cell standard error included), so it is bet only when P(the bluff beats the check) >= 0.75. No record: the spread alone; two calls of two: no bluff at the graded nodes; a long record of calls: never.

Only a check into a bet; never a raise, never facing a bet, never multiway; no identity input, no unshown card, no random draw. Receipt `plo6_river_bluff_priced_v2` (acted receipt).

## What Was Measured (graded once, bars written before the build)

Every arm ran with `plo6EquityBudgetIsMeasured: true` (PR #12990's 2.5x PLO6 budget) in both arms. Real-node replay: the 851 PLO6 person-present heads-up river nodes where a Horse had nothing to call (v1's extract, 30 days; the Horse's own cards only), memory off, live hybrid cash profile, 30 node-mixed seeds, `EQUITY_GOVERNOR=off`, decision code sha256 HorsePlo6RiverBluffV2.ts 0a9910b9, table 8f64c003, HorseLogic.ts 18984ad6. ON turns 657 of 14,502 OFF checks into bets at 29 nodes. Harness cards: `server/scripts/horse-grade.ts`, heads-up PLO6 100 bb, ON minus the same-seed no-op, base options `{plo6EquityBudgetIsMeasured: true}`.

| Bar                                                                                     | Result                                                                                                                                                                                                                                                                                 | Verdict |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| B1 flag-off, set full, origin/main vs HEAD (the branch stacked on #12990/#12995/#12988) | 0 differences in 34,254 decisions (17,127 states x 2 seeds, 1,600 of them PLO6 cash)                                                                                                                                                                                                   | PASS    |
| B2 realised fold equity per size                                                        | b40-70 (85% of added): fold 0.597 +/- 0.040 (n 154) vs break-even 0.397; without the top person 0.516 (n 64). c70-110 (15%): 0.676 +/- 0.032 (n 216) vs 0.500; without the top person 0.691 (n 81). If every called bluff loses: +9.62 +/- 1.90 and +22.01 +/- 3.98 bb per added bluff | PASS    |
| B3 no value into bluffs                                                                 | 0 changes where OFF did not check; 0 of 657 added bets at nodes whose showdown share vs his range is >= 0.5                                                                                                                                                                            | PASS    |
| B4a station record 10 of 100 at the real nodes                                          | 0 nodes bluffed                                                                                                                                                                                                                                                                        | PASS    |
| B4b probe `caller`, 3,000 deals x 2                                                     | 411: 0.00 (0 divergent deals); 412: 0.00 (0); pooled 0.00 +/- 0.00                                                                                                                                                                                                                     | PASS    |
| B5 cost                                                                                 | per-node ON/OFF median 1.18, p99 1.49; worst ON decision 12.6 ms                                                                                                                                                                                                                       | PASS    |
| B6 sizes priced on amounts                                                              | 0 of 657 added bets outside the node's legalized candidate amounts; every node bets one amount across its seeds                                                                                                                                                                        | PASS    |
| B7 field                                                                                | mirror HU 2,500 pairs: 431 +9.40 +/- 8.82, 432 +10.05 +/- 7.03, pooled +9.73 +/- 5.64; probe `folder`: 411 +11.58 +/- 4.10, 412 +14.45 +/- 4.65, pooled +13.02 +/- 3.10                                                                                                                | PASS    |
| B8 minimum samples                                                                      | 851 nodes, 657 added bluff node-seeds                                                                                                                                                                                                                                                  | PASS    |
| B9 thin record                                                                          | 2 calls of 2: 0 nodes bluffed; 2 folds of 2: 228 nodes bluffed vs 34 with no record                                                                                                                                                                                                    | PASS    |
| B10 the fit                                                                             | cells read at added bluffs: plo4/chk/b40-70 (16 players, top1 0.26, top3 0.57) 560, plo4/vsAgg/c70-110 (14 players, top1 0.23, top3 0.43) 97; the shipped table equals the per-player mean recomputed from the answers within 4.9e-07 over 64 cells                                    | PASS    |
| B11 priced = bet                                                                        | 0 of 657 added bets differ from the priced row's amount                                                                                                                                                                                                                                | PASS    |

Reported: added bluffs on recorded traffic about 22 per 30 days (657 / 30 seeds) against unknown players (memory off); with real records the count moves with each player's record (B9). v1 added 227.

## Replay

Run after the grade because the repository requires it for any MET claim (it was not among the pre-written bars of BARS-A): v1's PLO6 audited set (HVH48 auditor C, 10,117 decisions placed from decisions.csv), both arms with plo6EquityBudgetIsMeasured, seeds 1,7,42, memory off. The option changed 9 decisions (all checks -> bets, receipt plo6_river_bluff_priced_v2): the auditor had judged 5 of those checks correct and 4 are unjudged; none of its judged-bad decisions was fixed. Scorer-written row (`plo6-river-v2/gradeA-hvhC/score.txt`):

- Replay: fixed 0; newlyWrong 5; changed 9; unchanged 10108; unjudged 4; set HVH48 auditor C PLO6 cash (placed from decisions.csv, meta rebuilt from the Horse's own cards); scorer a65e649867c; source placed verdict-only; arm on vs off; replayed 10117 of 10117

## Tests

`aPlo6RiverBluffV2PricesWhatItBets.law.test.ts` (real node of hand b38a403d: off checks every stream, on bets one priced amount and names the option; a 5-chip rounding legalizer cannot make it bet an unpriced amount; two calls stop the bluff, two folds support it, a station is never bluffed; a cell is the per-player mean and a dominated cell is refused and never read; PLO5, a bet, a bet to call and a third player untouched; cost < 3x). Proven to fail with each fix removed (raw candidates priced; v1's k = 75.9 record weight; answer-counted fit; wiring removed): `out/mutationsA.log`.

## Watch And Rollback

- If trialled: any receipt outside PLO6 cash heads-up river, any raise or facing-bet change, any error, breaker trip or decision over 50 ms: roll back.
- Added river bluffs against people losing below 0 by more than 2 SE after 30 such bets (realised all-fold share against the break-even), or any bluff into a player whose own river record shows more calls than folds over 10+ answers: roll back.

## Prior anchor

- Baseline: people's per-player fold multipliers (each player counted once) for the line and size; today the PLO4 cells (the only qualifying population), equilibrium behind them.
- Population weight: PEOPLE-ONLY (answers by people to Horse bets), each player counted once.
- Own record: his public answers to river aggression (HorseMind riverBetFolds / riverBetOpps) relative to the scope's population fold rate, weighted by their own precision against the measured between-player spread.
- No unshown cards: the deciding Horse's own cards and the public state only. No identity input.

## Off Status

- Off status: dead. It prices PLO6 bluffs on PLO4 players' folds because every PLO6 cell is refused (one player holds 61% of the answers), and PLO6 never reads another game's table; a PLO6 river bluff needs its own cells. It borrows PLO4/PLO5 numbers and may not be switched on while it does.
