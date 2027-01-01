# omahaRiverOpeningBetIsPricedOnWhoContinues: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaRiverOpeningBetIsPricedOnWhoContinues`). Registered by migration `20261222173444_horse_option_register_omaha_river_bet_who_continues`. **Evidence NOT MET**: graded once on 2026-12-25 00:38 CST (build `d932eb1b8c38`, window END 2026-12-25 00:00 CST, `STATUS=CLEAN`, `VERDICT: Evidence NOT MET` on B4 and B14). Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/omahabluff25/BARS.md`, sha256 `243025a1967e60889504a077f6c57d9849eb8b3dfd892cb1e12dbe7b8d923073`, amendment A1 included, made before the grade window began); the verdict stands, the option stays OFF, and the window hands never grade it again. Nothing here claims MET. This file does not authorize switching the option on: switches are made only by the lead through the delivery path.

Built 2026-12-22 by PLO lead-24 worker omahabluff25 on the audit omahariver25 (independent check of the week's Omaha river play, same day). Root cause: `docs/horse-root-causes.d/the-river-bluff-classifier-looked-only-at-wins-under-half-when-called.md`.

## The Defect It Answers

The live river bluff options (`omahaRiverBluffIsPricedOnBlockers`, `omahaRiverBluffIsPricedOnPeopleFolds`, `omahaRiverBluffIsPricedOnRangeAdvantage`; `HorseOmahaRiverOpeningBet.ts`, `HorseOmahaOpeningBluff.ts`) call a bet a bluff when the model Horse wins under half when called, and bet it when the model's EV clears the fold rate's sampling error.

| measured (audit omahariver25; Horse opponents, every card known, PLO4 cash) | bet minus check, bb a bet |
| --------------------------------------------------------------------------- | ------------------------- |
| all bluff-rule river bets (93% a pair, two pair or trips)                   | -5.4 +/- 1.0 (n 1,195)    |
| middling hands (a random hand beats them 30 to 85% of the time)             | -8.8 +/- 1.6 (n 593)      |
| very weak hands (beaten 95% and more)                                       | +0.8 +/- 1.7              |
| strong hands (all river bets)                                               | +20 +/- 4                 |

Against people, middling river bets in PLO4 + PLO6 cash: -4.06 +/- 1.38 bb (n 135, 21 people; every bet counted, folds included). Why the price was wrong (this lane, recorded bets of Dec 15-21): it priced a fold of 0.69 to a bet over 3/4 pot where 0.55 really folded (n 4,625); the stored lifetime river records ran 1.38 times the recent folds and did not predict the answer (Brier 0.2447 with the record at k = 75.9, 0.2241 with none; n 8,193).

## What It Does

PLO4, PLO5 and PLO6 cash (table and Lightning; high only, one board, no bomb pot; never a tournament), heads-up river, nothing to call, the Horse's first river action. In the wager_rules node, after the river opening rules and the strong-hand check: a BET that reaches that point (the brain's, or one a live bluff rule made) is priced and may become the CHECK (`server/src/engine/HorseOmahaRiverWhoContinues.ts`). It never makes a bet, a raise, a call or a fold. Receipt `omaha_river_bet_priced_on_who_continues_checked`.

- q = the exact share of his holdings (the deck less the board, the Horse's cards and the known dead cards) that beat the Horse's hand. Bands (.10,.30], (.30,.50], (.50,.70], (.70,.85]. Outside them nothing changes: strong hands (q <= .10) and very weak hands (q > .85, the true bluffs) keep every bet.
- Measured cells (`HorseOmahaRiverWhoContinuesTables.json`): w, the Horse's share of the final pot when such a bet was answered; f0, the share folded to; fw, the part of the pot a folded-to bet returned; v, the part of the pot a check returned (bets after the check included); c, the same where the check ended the hand. By game, band, size class (up to .40, .40 to .75, over .75 pot) and position; each cell shrunk to its parent by 40; a parent under 30 answered bets or 30 checks: no change.
- His fold f = f0 x m, m = (F + k g) / (E + k g) from his lifetime public river record against what the population of his game folds, k = 3,000 answers (hard shrinkage, measured: the lifetime record does not predict).
- Who continues against HIS fold: a player who folds more than the cell folds the hands the Horse beats first; one who folds less continues with the better folded hands first.
- A value bet (the Horse wins over half against the hands that continue) is never changed. Otherwise gain = f fw P + (1 - f)(w' (P + 2B) - B) - v P and the bet stands only when gain exceeds the root sum of squares of its move over one standard error of w, of v and of f. Else the check.

No hand category, no fixed frequency, no random draw, no account, name or person/Horse label. The three live options, their tables and `HorseOmahaRiverOpeningBet.ts` are not edited.

## Prior anchor

- Baseline: the measured outcomes of every heads-up river opening bet and check by a Horse in the game (a rolling two weeks), not equilibrium: who continues is read, not modelled.
- Population weight: every opponent who answered such a bet, no label (98.8% of the answers are a Horse's); the game + band + size + position cell shrunk by 40 to game + band + size, then to band + size over the three games.
- Own record: his own lifetime public river answers (OPPONENT-HUD x.foldToBet small / big; PLO6 the river-aggression answer count), shrunk to the population at k = 3,000 answers: measured on 8,193 recorded bets it does not predict the answer, so it moves the fold only when it is very long.
- No unshown cards: public actions and chips returned; the only hole cards read by the fit and at decision time are the deciding Horse's own.

## What Was Measured Before The Window (not the grade)

- **Table.** 28,539 PLO cash hands that reached the river, Dec 9 06:00Z - Dec 22 06:00Z: 13,200 heads-up river opening bets in the bands, 11,296 checks, 20,482 bets of every hand for the population fold. Reproduced 278 of 278 cells on a second pull (`docs/horse-measured-table-reproductions.json`).
- **Development replay** (the option's own rule on the recorded bets of Dec 15-21; these hands are in the fit and the audits had read them: it decides nothing). 12,828 heads-up river opening bets: 2,675 become the check, 3,498 stand, 2,020 are value bets, 4,635 are outside the bands. Stopped bets against a Horse opponent with every card known lost 7.08 +/- 0.78 bb to the check (n 2,649; PLO4 8.24 +/- 0.83, n 2,170); the non-value bets it keeps -0.23 +/- 0.68 (n 3,448). It keeps 2,876 of 4,597 bets by hands with q > .50 and 2,040 of 3,893 bluff-rule bets; the bluff-rule bets it stops lost 7.52 +/- 0.91 (n 1,852), those it keeps 2.05 +/- 0.85 (n 2,019). Against people: 26 stopped bets, bet minus check model +16 +/- 16 bb (10 people): no direction shown either way. **After the fit window** (hands of Dec 22 06:00Z to 17:30Z; not the grade): 141 stopped bets against a Horse opponent with every card known, -11.19 +/- 4.28 bb; PLO4 -14.09 +/- 3.54 (n 122); PLO6 +26.8 +/- 29.9 (n 12, nothing shown). 0 of 2,284 out-of-scope wagers changed.
- **Out of position the check is worth less than the showdown share.** A hand that 50 to 70% of holdings beat keeps 11% of the pot by checking first in PLO4 (it faces a bet and folds or pays), against a showdown share near 0.3. The audit's all-cards-known figure prices that check as checked down; the option prices what the check returned.
- **Law.** 57 real audited river nodes: with the three live bluff options on, 33 bets; with this option also on 18 become the check (the price says so at each) and 15 stay (bands' weak end, in-position PLO5 bets, hands outside the bands). Cost on / off 1.00.

## Replay

- Replay: NOT RUN (a replay of river decisions with nothing to call still differs from live by 2 to 4% in Omaha, checkgap24, so no bar rests on what a replayed brain would do; the grade reprices the RECORDED bets with the option's own rule, `omahabluff25/job/replay.mts`, and uses the chips really returned. What the brain does later because a bet became a check is the same hand only)

## Tests

`server/src/engine/anOmahaRiverOpeningBetIsPricedOnWhoContinues.law.test.ts` (13 items): the table against the fit's constants; q exact; "wins under half when called" does not decide; strong and very weak hands never priced; value bets never changed; the margin; the hard shrinkage of his record; the 57 real nodes; off and outside the spot the same object; no identity, no draw; the fit reads no opponent card; cost; the weekly read.

## Refit, Watch And Rollback

- Weekly: `node scripts/ops/horse-measured-table-drift.mjs` re-reads the table (fit `omaha-river-who-continues`); from `server/`, `npx tsx scripts/omaha-river-who-continues-fit.ts --read <pages>` says what each band's bets really returned against the check (exit 11: a band loses by 2 standard errors).
- Refit: `node scripts/ops/horse-measured-table-refit.mjs --table omaha-river-who-continues --window <the newest two weeks>`; a refit that moves a priced decision ships as the refit rules say (`docs/ops/horse-measured-table-refits.md`). Once this option is on it removes bets it measures: read the gaps in the root-cause record before a refit.
- Any option receipt outside PLO4/PLO5/PLO6 cash heads-up river, any decision other than a bet into a check, any error or decision over 50 ms: roll back.
- Rollback: `node scripts/ops/horse-option-switch.mjs set omahaRiverOpeningBetIsPricedOnWhoContinues off` returns the live decisions exactly.

## Grade (2026-12-25): Evidence NOT MET (B4, B14)

Graded once on 2026-12-25 00:38 CST through the lane's grade guard (`STATUS=CLEAN`, build `d932eb1b8c38`, END `2026-12-25T06:00:00Z`): `VERDICT: Evidence NOT MET`. Recorded in-scope bets 5,579, in the bands 3,660, stopped 1,056. Bars B0–B3, B5–B13 passed; **B4 FAIL** (stopped bets vs Horse opponent, every card known, bet minus check: all -6.732 +/- 1.195 bb n=1,044, PLO4 -8.427 +/- 1.211 n=944, but PLO5 +15.365 +/- 6.616 n=34 and PLO6 +6.133 +/- 2.696 n=66) and **B14 FAIL** (mirror PLO4 heads-up +1.90 +/- 1.83, 6-max -3.40 +/- 0.69). Option stays OFF.

## Off Status

- Off status: dead. Graded once 2026-12-25 (omahabluff25, build d932eb1b8c38): Evidence NOT MET on B4 (PLO5 +15.365 +/- 6.616 bb n=34, PLO6 +6.133 +/- 2.696 bb n=66) and B14 (mirror 6-max -3.40 +/- 0.69 bb); option stays OFF.
