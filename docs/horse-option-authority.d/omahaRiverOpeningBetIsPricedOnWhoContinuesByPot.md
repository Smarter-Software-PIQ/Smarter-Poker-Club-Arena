# omahaRiverOpeningBetIsPricedOnWhoContinuesByPot: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261225072042_horse_option_register_omaha_river_bet_who_continues_by_pot`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/riverbet31/BARS.md`, first sha256 `f3b864ba9eb8847ac4cf87f3be0e9c50367a2b7381a022e0729c589ca118e02f`; with amendments A1 (form only, so that `horse-grade-bars-check.mjs` reads it CLEAN), A2 (the cells are split by the half of the band, because the table may not pool the two halves the data tell apart) and A3 (a development figure of the league replay re-read with the grade's settings), all made after the first code and before the pin and any window hand, none changing a bar or a threshold: `de9d117990ad1434bb9b262108191b91bf43e4aec10389c3d6d378dba8eedc00`; the lead may refuse any of them); one grade runs once from `riverbet31/job/grade.sh` through the lane's grade guard, on hands dealt from the first Chicago midnight after the final pin. Nothing here claims MET. This file does not authorize switching the option on: switches are made only by the lead through the delivery path.

Built 2026-12-25 by PLO lead-26 worker riverbet31 as the successor of `omahaRiverOpeningBetIsPricedOnWhoContinues` (#14024), whose one grade read Evidence NOT MET on the same day. Root cause: `docs/horse-root-causes.d/the-river-who-continues-price-had-no-pot-size-and-one-table-for-three-games.md`.

## The Defect It Answers

The first option priced a heads-up river opening bet on measured outcomes by game, band, size and position. Its grade (hands of Dec 23 and Dec 24, Chicago) failed two bars, and both failures were in those cells.

| measured                                                                                 | value                                                                                  |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| first option, bets it stopped, Horse opponent, every card known: PLO4                    | -8.43 +/- 1.21 bb (n 944): as built                                                    |
| the same: PLO6 (all in position, hands that win 89% of showdowns)                        | +6.1 +/- 2.7 bb (n 66): it stopped bets that earn                                      |
| the same: PLO5                                                                           | +15.4 +/- 6.6 bb (n 34)                                                                |
| PLO4 fold to a bet over 3/4 pot, by pot: under 15 / 15-30 / 30-60 / 60+ bb (Dec 15-21)   | 62.7% / 55.4% / 52.1% / 45.2%                                                          |
| PLO4 bet minus check on those bets, same classes                                         | -0.35 / -3.22 / -8.88 / -25.74 bb                                                      |
| first option on its graded window: stopped under 15 bb; kept non-value at 60 bb and more | -0.69 +/- 0.59 (n 216); -16.06 +/- 5.26 (n 180)                                        |
| league mirror, six-handed, forked replay: cost of checking a changed river decision      | 10.6 +/- 1.6 bb (n 250; the league folds 76% and 62% in pots under 15 and 15 to 30 bb) |

Three games sat in one table (thin PLO5 and PLO6 cells shrunk to a parent that is 85% PLO4), and no cell knew the pot.

## What It Does

PLO4 CASH ONLY (table and Lightning; high only, one board, no bomb pot; never a tournament), heads-up river, nothing to call, the Horse's first river action. In the wager_rules node, right after the first option's step: a BET that reaches that point (the brain's, or one a live bluff rule made) is priced and may become the CHECK (`server/src/engine/HorseOmahaRiverWhoContinuesByPot.ts`). It never makes a bet, a raise, a call or a fold. A PLO5 or PLO6 decision is returned as given (the same object). It stands down when the first option is on. Receipt `omaha_river_bet_priced_by_pot_checked`.

- q = the exact share of his holdings (the deck less the board, the Horse's cards and the known dead cards) that beat the Horse's hand. Bands (.10,.30], (.30,.50], (.50,.70], (.70,.85]. Outside them nothing changes: strong hands (q <= .10) and very weak hands (q > .85, the true bluffs) keep every bet.
- HALF: each band is split at its middle (q at or under .20 / .40 / .60 / .775 is the stronger half). The first table pooled the two halves; answered bets of the stronger half win 0.041 +/- 0.006 of the final pot more than the band's cell and of the weaker half 0.048 +/- 0.005 less, so this table keeps them apart.
- POT CLASS: the pot at the decision in big blinds: under 15, 15 to under 30, 30 to under 60, 60 and more.
- Measured cells (`HorseOmahaRiverWhoContinuesByPotTables.json`, PLO4 hands only): w, the Horse's share of the final pot when such a bet was answered; f0, the share folded to; fw, the part of the pot a folded-to bet returned; v, the part of the pot a check returned (bets after the check included); c, the same in position. Bets: band + size, then half + size, then + pot class, then + position; checks: band + position, then half + position, then + pot class; each cell shrunk to the one before by 40; a band + size parent under 30 answered bets or a check parent under 30 checks: no change.
- His fold f = f0 x m, m = (F + k g) / (E + k g) from his lifetime public river record against what the PLO4 population folds, k = 3,000 answers (hard shrinkage, the first option's measured choice).
- Who continues against HIS fold, the value test (a bet that wins over half against the hands that continue is never changed) and the gain = f fw P + (1 - f)(w' (P + 2B) - B) - v P are the first option's. The bet stands only when the gain exceeds the root sum of squares of its move over one standard error of w, of v and of f. Else the check.

No hand category, no fixed frequency, no random draw, no account, name or person/Horse label. The first option, its table, the three live river bluff options and `HorseOmahaRiverOpeningBet.ts` are not edited.

## Prior anchor

- Baseline: the measured outcomes of every heads-up PLO4 river opening bet and check by a Horse at this pot size (a rolling two weeks), not equilibrium: who continues is read, not modelled.
- Population weight: every opponent who answered such a bet, no label (99.0% of the answers are a Horse's); half + size + pot class + position shrunk by 40 to half + size + pot class, then to half + size, then to band + size.
- Own record: his own lifetime public river answers (OPPONENT-HUD x.foldToBet small / big), shrunk to the PLO4 population at k = 3,000 answers: the stored records of Horses run 1.37 times their present folds and do not predict the answer, so the record moves the fold only when it is very long.
- No unshown cards: public actions and chips returned; the only hole cards read by the fit and at decision time are the deciding Horse's own.

## What Was Measured Before The Window (not the grade)

- **Table.** 26,802 PLO4 cash hands that reached the river, Dec 11 06:00Z - Dec 25 06:00Z: 14,201 heads-up river opening bets in the bands, 10,088 checks, 21,107 bets of every hand for the population fold (58.5% / 49.8% / 39.1% / 29.3% folded to by pot class). All of it is development data: it holds the first option's graded window, which may never be test evidence again. Reproduced 718 of 718 cells on a second pull. The table declares what it pools (`pools`, written by the fit; standard errors clustered by the betting Horse): the pot class kept apart (fold 57.5% / 49.4% / 40.3% / 33.7% of the bets in the bands), the two halves of a band kept apart, the two halves of the fit window pooled (fold minus the cell -0.008 +/- 0.009 against +0.003 +/- 0.006).
- **Out of sample, the engine's own code** (cells fit on Dec 11-21, 17,348 PLO4 hands, read on the hands of Dec 23-24; it decides nothing). PLO4, Horse opponents, every card known: bets it stops lose 7.82 +/- 0.97 bb (n 1,441; in position, where the check ends the hand, 5.67 +/- 1.41, n 524); non-value bets it keeps -1.44 +/- 0.81 (n 893). By pot class, stopped / kept: under 15 bb -0.75 +/- 0.37 (n 278) / -0.56 +/- 0.39 (n 417); 15-30 -3.21 +/- 0.59 / -1.59 +/- 1.33; 30-60 -8.84 +/- 1.54 / -2.40 +/- 2.39; 60+ -27.65 +/- 5.05 (n 199) / -2.86 +/- 3.97 (n 137). It keeps 58.7% of 1,905 bets with q > .50 and 52.9% of 1,741 bluff-rule bets; 0 of 659 PLO5 and PLO6 river opening bets change.
- **What the pot class adds** (a prototype with whole bands, cells fit on Dec 15-21, read on Dec 22-24): with the pot class, stopped -9.06 +/- 1.07 (n 1,470) against kept -0.98 +/- 0.74 (n 1,164); without it, stopped -6.06 +/- 0.88 (n 1,914) against kept -4.03 +/- 0.98 (n 738).
- **League (reported, not a bar).** The forked replay with THIS option on (PLO4 six-handed, seed 411, 5,700 deals): 62 changed river decisions, checking cost 10.2 +/- 3.1 bb a changed decision; the league folded 27 of the 62 base bets. The league mirror is expected to read negative for this option as it did for the first one: its Horses do not answer river bets as the live tables do.
- **Against people** (Dec 15-24, PLO4): they folded 47.8% of big river bets (n 96, about 20 people), as Horses did (49.4%); 13 stopped bets by 8 people: no direction shown.
- **Law.** The 57 real audited river nodes (17 PLO4, 40 PLO5): the first option turns 16 PLO5 bets into checks, this one none; the two PLO4 bets become the check under both. Cost on / off under 1.5.

## Replay

- Replay: NOT RUN (a replay of river decisions with nothing to call differs from live by 2 to 4% in Omaha, checkgap24, so no bar rests on what a replayed brain would do; the grade reprices the RECORDED bets with the option's own rule, `riverbet31/job/replay.mts`, and uses the chips really returned)

## Tests

`server/src/engine/anOmahaRiverOpeningBetIsPricedOnWhoContinuesByPot.law.test.ts` (13 items): the table is PLO4 only, its fold falls with the pot, it keeps the two halves of a band apart and every pooling it declares holds its test; the pot decides where the first option's verdict is one for every pot; PLO5 and PLO6 are never priced (the first option changes real PLO5 bets, this one none); strong and very weak hands never priced; value bets never changed; the margin and the shrink to the parent; the hard shrinkage of his record; the real PLO4 nodes at every pot class; off, outside the spot and with the first option on, the same decision; no identity, no draw; the fit reads PLO4 rows only and needs the big blind; cost; the weekly read by pot class.

## Refit, Watch And Rollback

- Weekly: `node scripts/ops/horse-measured-table-drift.mjs` re-reads the table (fit `omaha-river-who-continues-by-pot`); from `server/`, `npx tsx scripts/omaha-river-who-continues-by-pot-fit.ts --read <pages>` says, by pot class, what the bets really returned against the check and whether the fold share has left the stored cell (exit 11).
- Refit: `node scripts/ops/horse-measured-table-refit.mjs --table omaha-river-who-continues-by-pot --window <the newest two weeks>`; a refit that moves a priced decision ships as the refit rules say (`docs/ops/horse-measured-table-refits.md`). Once this option is on it removes bets it measures: read the gaps in the root-cause record before a refit.
- Any option receipt outside PLO4 cash heads-up river, any receipt in PLO5 or PLO6, any decision other than a bet into a check, any error or decision over 50 ms: roll back.
- Rollback: `node scripts/ops/horse-option-switch.mjs set omahaRiverOpeningBetIsPricedOnWhoContinuesByPot off` returns the live decisions exactly.

## Off Status

- Off status: needs a test. One grade on fresh hands (riverbet31/RUN-GRADE.sh, END at least 96 hours after job/FROM; the lead books the date); the league mirror is reported, not a bar, which the lead may refuse first.
