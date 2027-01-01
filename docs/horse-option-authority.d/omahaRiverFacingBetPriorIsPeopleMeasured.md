# omahaRiverFacingBetPriorIsPeopleMeasured: Authority For The Live Switch

**Evidence NOT MET for PLO4; Evidence NOT MET for PLO5 (2026-12-10: graded once against the pre-registered bars; the audited replay failed).** **State: OFF (registered by migration 20261210060051; no switch row).** Game scope: `horse.omahaGameScope.omahaRiverFacingBetPriorIsPeopleMeasured` (0 both, 4 PLO4 only, 5 PLO5 only). NLH, PLO6 and tournaments: not in scope. It may go to shadow or on only after a grade is MET; the grade's bars were written and hashed before any grade run (lane folder plo-lead16-01BNteGa, river-restore worker, BARS.md, sha256 7de282beacdf...). The audited-replay counts in this file are no evidence either way: the PLO hand audit that judged them was checked on 2026-12-25 against what the decisions earned, and it can judge none of them.

Built 2026-12-09 by PLO lead-17 worker river-restore (lane record: worker folder river-restore, LOG.md and GRADE.md). Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game.

- Replay: NOT RUN (server/scripts/audited-decision-replay.ts was not run for this option; its one grade audited every changed decision of a memory-ON replay with the repository PLO hand audit instead (fixed 48 / newly wrong 137), see What Was Measured)

## The Defect It Answers

omahaFacingBetPriorIsPeopleMeasured priced the turn and the river through one flag and was switched off on 2026-12-08 for its turn calls. Its river part went off with it: the Horses then folded 66% of the most frequent person's river bets against a break-even near 41%, and two river folds were wrong on price alone. Root cause: docs/horse-root-causes.d/the-people-measured-facing-bet-price-had-no-street-gate-so-its-river-went-off-with-its-turn.md.

## What It Does

PLO4/PLO5 cash (tables and Lightning, the Omaha option game scope), RIVER decisions, heads-up, with omahaFacingBetPriorIsPeopleMeasured off. `omahaFacingBetEvCount` (HorseLogic) derives the people price's flag from the parent option or from this option when `omahaRiverOnlyPeoplePriorActs` (HorseOmahaFacingBetPeoplePrior.ts) is true: the decision is on the river and the river bettor raised neither the flop nor the turn of the hand (any raise, a check-raise included). The river decision is then the parent's own code path: the people-only river regions, the balanced share weighting a thin cell, his own shown bets, and the river options stacked on that price. Where the river bettor raised an earlier street the decision is exactly the decision with the option off. Flop and turn decisions are untouched. With the parent on, the parent decides everywhere and this option adds nothing. Off: nothing runs (flag-off 0 differences). No identity, no unshown card, no draw.

Tables: the live pooled people tables. A table with each person's weight capped does not exist on main, so the grade requires every result without the most frequent person as well.

Receipts `omaha_river_only_people_prior_priced` and `omaha_river_only_people_prior_changed` (the parent's receipts do not fire while it is off). Guards: `server/src/engine/theRiverOnlyPeoplePriorActsOnlyOnTheRiver.law.test.ts`, `server/src/engine/theRiverOnlyPeoplePriorIsFast.law.test.ts`.

## What Was Measured

Graded once, 2026-12-10 06:17-06:39Z, on head 1a7407caa020 against the pre-registered bars (sha256 7de282beacdf...), never loosened. Grading window: real hands 2026-11-20 00:00 to 2026-12-08 7:34 PM Chicago (the window BEFORE the post-rollback re-measure that motivated the option). Instrument: the lane's memory-ON strict-causal replay (every postflop PLO4/PLO5 cash Horse decision with a person live, seeds 1/7/42), production switch rows read at grade time (109 rows, the parent off): 27,441 decisions, 0 errors. Changed decisions: 204 (PLO4 21, PLO5 183), 200 fold to call and 4 call to fold; 170 against the most frequent person, 34 against every other person; 184 facing a bet, 20 facing a raise. Audit = the repository PLO hand audit at the built head, own cards only (189 of 204 priced). Valued = the recorded action equals one arm and the other arm folds; chips from that decision onward.

| Bar                                                                           | Result                                                                                                                                   |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| B1 flag-off                                                                   | PASS: 0 differences of 34,254 decisions, option absent, option off, and option off with the parent off                                   |
| B2 speed (repo cost law)                                                      | PASS: total on/off 1.01 (telemetry off) and 1.03 (on), 1,021 decisions; median per decision 1.07; p99 9.27 against 8.83 ms; worst case 0 |
| B3 guard                                                                      | PASS: law passes and fails under both mutations; 0 of 23,280 flop and turn decisions differ in any seed; every change faces a bet        |
| B4a audited replay, all bettors                                               | FAIL: fixed 48 / newly wrong 137                                                                                                         |
| B4b audited replay, without the most frequent person                          | FAIL: fixed 11 / newly wrong 20 (32 audited)                                                                                             |
| B4c audited replay, the most frequent person                                  | FAIL: fixed 37 / newly wrong 117                                                                                                         |
| B5a chips, most frequent person, Nov 20 - Dec 3                               | PASS: +89.10 +/- 34.18 bb per decision, n 80                                                                                             |
| B5b chips, most frequent person, Dec 4 - Dec 8 (floor -25 bb and -2 SE)       | PASS: +35.07 +/- 58.47 bb, n 15                                                                                                          |
| B5c chips, every other person, n >= 10                                        | NOT MET (thin): +26.03 +/- 27.15 bb, n 3                                                                                                 |
| B5d chips, total                                                              | PASS: +7,732.5 bb, n 98 (mean +78.90 +/- 29.28)                                                                                          |
| B6 simulated value-only bettor (Horses' bb/100, on minus off; 80 x 100 hands) | PASS: PLO4 +9.78 +/- 4.30, PLO5 +1.74 +/- 3.13                                                                                           |
| B7 simulated bluffer                                                          | PASS: PLO4 +27.00 +/- 6.12, PLO5 +40.48 +/- 7.45                                                                                         |
| B8a river fold rate to people's bets                                          | PASS: 78.3% to 59.0% against a break-even of 41.5%, n 1,018                                                                              |
| B8b the same without the most frequent person                                 | PASS: 85.1% to 74.7% against 40.3%, n 308                                                                                                |
| B9 river bets by a bettor who raised the flop or the turn                     | PASS: 71 decisions, 0 changed, 0 seed-level differences                                                                                  |
| B10 at least 30 changed decisions                                             | PASS: 204                                                                                                                                |

Per game the audit reads PLO4 fixed 8 / newly wrong 12 and PLO5 fixed 40 / newly wrong 125, so both games are NOT MET.

What failed, and what the two instruments say about the same decisions. The audit and the realised chips disagree in sign. On the 89 changed decisions that have both, the audit prices the change at -13.3 +/- 5.7 bb each and the Horses realised +84.9 +/- 31.3 bb each. The 68 the audit calls newly wrong were calls that needed 31% on average and won 33 of 68 (49%), +80.3 +/- 35.5 bb each. The 8 calls of a river raise the audit prices at -75.1 bb each realised +382.6 +/- 162.8. The realised sample is narrow: 95 of the 98 valued decisions are against one person, 80 of them before Dec 4, and the median valued decision is -26.7 bb (the mean comes from calls of 100 bb and over: +154.4 +/- 54.3, n 50). The bar stands as written: the audited replay failed, the option is NOT MET.

Out-of-sample (2026-12-08 7:34 PM to 2026-12-10 12:00 AM Chicago, the parent off live, reported and not a bar). On the 24-hour re-measure's own replay job (6,359 decisions): 0 of 5,836 non-river decisions differ in any seed; against the most frequent person the river fold rate goes 26 of 38 to 20 of 38 (the parent: 19 of 38); the option makes the parent's decision at 37 of those 38. Hand 66675616 (a full house folded needing 28%) becomes a call. Hand 7338e547 (two pair folded needing 8.5%) stays a fold: the bettor had raised the flop, so the gate is closed there; that exclusion is a line rule, not a price, and it keeps one of the two clear mistakes. No changed decision in this window has a real outcome (the live Horses folded), and the audit reads 1 fixed / 3 newly wrong on the 4 changes the grade replay finds.

Not proven: any chip result against people other than the most frequent one (3 valued decisions); that the positive realised result survives that person's value-heavy days at a larger sample (n 15 on Dec 4 to 8); which of the audit and the realised chips is right about river calls of people's bets. The option also acts on Horse-versus-Horse tables, which the replay does not hold.

## Off Status

- Off status: needs a test. Its one grade (2026-12-10) failed on the audited replay, whose judge cannot price these calls (2026-12-25); the chips bar against other people was too thin (n 3). A new grade needs other people and no audited bar.
