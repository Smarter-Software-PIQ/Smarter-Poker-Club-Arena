# omahaRiverFacingBetPriorIsPeopleMeasured: Authority For The Live Switch

**Evidence NOT MET for PLO4; Evidence NOT MET for PLO5 (2026-12-10: built, not yet graded; this line is replaced by the one grade's result).** **State: OFF (registered by migration 20261210060051; no switch row).** Game scope: `horse.omahaGameScope.omahaRiverFacingBetPriorIsPeopleMeasured` (0 both, 4 PLO4 only, 5 PLO5 only). NLH, PLO6 and tournaments: not in scope. It may go to shadow or on only after a grade is MET; the grade's bars were written and hashed before any grade run (lane folder plo-lead16-01BNteGa, river-restore worker, BARS.md, sha256 7de282beacdf...).

Built 2026-12-09 by PLO lead-17 worker river-restore (lane record: worker folder river-restore, LOG.md and GRADE.md). Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game.

- Replay: NOT RUN (server/scripts/audited-decision-replay.ts was not run for this option; its one grade audits every changed decision of a memory-ON replay with the repository PLO hand audit instead, see What Was Measured)

## The Defect It Answers

omahaFacingBetPriorIsPeopleMeasured priced the turn and the river through one flag and was switched off on 2026-12-08 for its turn calls. Its river part went off with it: the Horses then folded 66% of the most frequent person's river bets against a break-even near 41%, and two river folds were wrong on price alone. Root cause: docs/horse-root-causes.d/the-people-measured-facing-bet-price-had-no-street-gate-so-its-river-went-off-with-its-turn.md.

## What It Does

PLO4/PLO5 cash (tables and Lightning, the Omaha option game scope), RIVER decisions, heads-up, with omahaFacingBetPriorIsPeopleMeasured off. `omahaFacingBetEvCount` (HorseLogic) derives the people price's flag from the parent option or from this option when `omahaRiverOnlyPeoplePriorActs` (HorseOmahaFacingBetPeoplePrior.ts) is true: the decision is on the river and the river bettor raised neither the flop nor the turn of the hand (any raise, a check-raise included). The river decision is then the parent's own code path: the people-only river regions, the balanced share weighting a thin cell, his own shown bets, and the river options stacked on that price. Where the river bettor raised an earlier street the decision is exactly the decision with the option off. Flop and turn decisions are untouched. With the parent on, the parent decides everywhere and this option adds nothing. Off: nothing runs (flag-off 0 differences). No identity, no unshown card, no draw.

Tables: the live pooled people tables. A table with each person's weight capped does not exist on main, so the grade requires every result without the most frequent person as well.

Receipts `omaha_river_only_people_prior_priced` and `omaha_river_only_people_prior_changed` (the parent's receipts do not fire while it is off). Guards: `server/src/engine/theRiverOnlyPeoplePriorActsOnlyOnTheRiver.law.test.ts`, `server/src/engine/theRiverOnlyPeoplePriorIsFast.law.test.ts`.

## What Was Measured

Not yet graded.
