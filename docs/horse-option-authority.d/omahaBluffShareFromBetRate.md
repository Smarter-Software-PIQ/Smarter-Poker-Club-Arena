# omahaBluffShareFromBetRate: authority for the live switch

Owner order of 2026-11-17 11:49 America/Chicago. Evidence NOT MET: the option stays OFF.

## What it does

PLO4/PLO5 cash, the facing-bet expected value (turn and river): the bettor bluff share is the population prior moved continuously by his posterior-mean bet rate when checked to beside the population mean (ratio to the power 1.5, between 0.4 and 1.6). No sample threshold and no label: the value-leader cap of 0.65 and the maniac floor of 1.3 do not act.

Scope: PLO4 and PLO5 cash, one board, high only, no bomb pot, not Lightning. It acts where the rule it replaces is on; out of scope, and with the option unset or false, every decision is exactly as before.

Default OFF in source (read `=== true`). On live only by an option-switch row whose note cites this file and its sha256 (`authority: omahaBluffShareFromBetRate docs/horse-option-authority.d/omahaBluffShareFromBetRate.md sha256 <digest>`). The maintained rollback (switch row off, about 30 s) applies if harm is established.

## The owner's orders it rests on (verbatim)

- 2026-11-17 11:49 America/Chicago: "there should not be any blanket rules, you need to coordinate and re write any and all "blanket rules" to be fully adaptable to real time decisions, a blanket rule shouldn't be allowed to effect a decision, they must all be done by math, gto, players hand or preceived range of hands as well as the opponents range of hand, equity, EV etc."
- 2026-11-17, earlier the same day: the size of the bet must not make or break a decision.

## The rule it replaces

`omahaEvBluffShare` (`HorseOmahaFacingBetEv.ts`): `k = Math.min(k, 0.65)` for a labelled value leader and `Math.max(k, 1.3)` for a labelled postflop maniac, applied at every size, street and texture, and only when the read is flagged measured (audit row 16, blanket by label).

That rule stays in source and keeps deciding while this option is off: it is live production behaviour. It retires only after this option is evaluated and switched on.

## The priced comparison

`omahaPricedBluffFactor` (HorseOmahaPricedMode.ts). The posterior mean shrinks toward the population with few (decayed) opportunities, so a thin or stale read moves the share a little and a deep fresh one moves it fully. Through the one read interface a per-street or per-texture bet rate replaces the pooled one where known.

The opponent read comes through one interface (`omahaPricedReadOfUser`, HorseOmahaPricedWiring.ts): the pooled read today, without its labels; the per-street, per-texture read through `omahaPricedSetStreetRatesSource` when it is delivered. Every opponent range is drawn from the cards the Horse does not hold. Order of the rules: docs/OMAHA-RULE-PRECEDENCE.md.

## Receipts

omaha_priced_facing_inputs_changed_to_call, \_changed_to_fold (shared with omahaFacingBetRangeIsContinuous) (HorseDataLedger.ts).

## Tests

HorseOmahaPricedRules.test.ts, HorseOmahaPricedRulesRecorded.test.ts (real decisions from production, per family), HorseOmahaNoBlanketRule.law.test.ts (no registered categorical rule decides with the priced options on; the open parts are pinned), HorseOmahaPricedReceiptGate.test.ts (the worker receipt admits a priced raise that became a call only under the decision's own option), OmahaPricedRangeCalibration.test.ts (the calibration arithmetic and the measured prior). Server tsc 0.

## Follow-up of 2026-11-18 (priced2: opponent kind, review notes N1-N4)

**Batch integration 2026-11-18 (lead ruling on review R2 B1/B2 of priced2 54d47a6a706): everything in this section acts ONLY with the default-OFF option `omahaPricedPriorsByOpponentKind` on (no league yet; do not switch on without a WIN); the re-raise counted once (N1) acts only with the OFF-ONLY option `omahaRaiseEvCountsLossesOnce`. With both off this family is byte-identical to #11212 (HorseOmahaPricedKindOptions.test.ts and HorseOmahaPricedRulesRecorded.test.ts, on recorded decisions whose seats' kinds are known). Unpriceable spots, stated honestly: with omahaPricedPriorsByOpponentKind on, a spot the comparison cannot price hands back to the OLD CATEGORICAL RULE, which then decides, beside the family's `_unpriced_kept` receipt; with it off the decision given is kept, as in #11212.**

Every opponent figure a priced comparison reads now comes from his own KIND's prior (`omahaPricedKindPrior`, HorseOmahaPricedMode.ts; kind from `gs.humanUserIds`, else the seat's `is_horse`): a Horse is never priced on a person's bluff table, bet rate, fold rate or reference rate, nor a person on a Horse's. Each posterior is re-centred on that prior, so a player with no opportunity reads exactly it (no step at the first opportunity). The Horse figures are measured on the same 5,379-hand production window as the person figures (archive plo-handoff-review-01a1cbbd/priced2-013U37/calib). Where the comparison cannot price a spot at all, the categorical rule acts there as with the option off, beside the `_unpriced_kept` receipt (it no longer falls open). Cause and measurements: archive priced-01BNteGZ/ALLON-DIAGNOSIS-20261118.md. Evaluation protocol of this source: archive priced2-013U37/PASS-BAR.md. The v2 verdict below was measured on the #11212 source and is NOT carried over to this source.

Also: the bet-rate factor is his rate over his KIND's reference rate (`omahaPricedBluffReferenceRatio`, the one owner) raised to his kind's MEASURED elasticity (Horse -0.10, person 0.38, from -0.2 +/- 1.0 over 113 Horse bettors and +0.72 +/- 0.95 over 10 persons, each shrunk toward 0 with a unit prior); the stated exponent 1.5 applies only to a seat whose kind the decision does not know.

### All nine families on, 2026-11-18 source (priced2-013U37/PASS-BAR.md configuration 1)

Incomplete when SSD1 dropped off the Mac (F5 77 of 80 sessions, M4 14 of 16, M5 12 of 16), aggregates as printed: field F4 -5.60 +/- 3.47, F5 -5.00 +/- 3.78, pooled -5.30 +/- 2.56; Horse-only M4 +0.09 +/- 1.84, M5 +1.53 +/- 1.28, pooled +0.81 +/- 1.12. Not a verdict (partial). Read: the Horse-only loss of v2/v3 (-7.8) is gone with the kind priors; the human-like field loss is not. The families stay never-on-together.

## Evidence rows

- Mechanism, scope, visibility (receipts), tests: MET.
- Option unset or false: decisions byte-identical to the base (HorseOmahaPricedRules.test.ts, nine spots, three seeds, unset / false / truthy non-boolean; and all 56 recorded decisions reproduce their recorded action with the option off).
- Value: NOT MET. Evaluation v2 (PASS-BAR-v2.md, source priced-01BNteGZ/eval2/RUN-SOURCE.txt; arm A = base + the option, A minus B in bb/100, standard error across sessions): human-like field F4 -0.39 +/- 0.91 bb/100 (80 sessions, 40000 pairs, 116 divergent pairs), F5 +0.80 +/- 1.04 bb/100 (80 sessions, 40000 pairs, 108 divergent pairs), pooled +0.20 +/- 0.69; Horse-only tables M4 +1.14 +/- 0.98 bb/100 (16 sessions, 8000 pairs, 366 divergent pairs), M5 -0.84 +/- 0.74 bb/100 (16 sessions, 8000 pairs, 297 divergent pairs), pooled +0.15 +/- 0.61. Illegal actions, brain exception fallbacks and truncated streets: 0 in total. VERDICT: EQUAL (the bar is WIN: the pooled human-like figure above two standard errors with no cell below minus two).
- Counterfactual replay of the real audited decisions, off vs on, final source priced-01BNteGZ/eval2/RUN-SOURCE.txt (judge: the audits own rules, audit2-01BNteGZ analyze.py, re-applied to both actions; it agrees with the audit verdict on 97.8% of the recorded actions): audit2 hands (721 PLO5 hands after the Nov 16 seal, 2,950 postflop Horse decisions), empty opponent memory: 0 decisions changed (0 more aggressive, 0 more passive), illegal 0, receipt refusals 0; of the changes the audit judged 0: judged-wrong fixed 0, newly wrong 0; no change the audit judge prices; off-arm decisions judged wrong 342, of them left unchanged 342; the same decisions with the winner's measured read: 4 decisions changed (4 more aggressive, 0 more passive), illegal 0, receipt refusals 0; of the changes the audit judged 4: judged-wrong fixed 2, newly wrong 0; audit-judge EV difference +38.5 bb over the 4 changes it prices (mean +9.62, se 5.92); off-arm decisions judged wrong 358, of them left unchanged 356; Nov 16 hands before the seal (476 PLO5 hands with the winner seated, 2,019 postflop Horse decisions, 965 judged by the audit rules), empty opponent memory: 0 decisions changed (0 more aggressive, 0 more passive), illegal 0, receipt refusals 0; of the changes the audit judged 0: judged-wrong fixed 0, newly wrong 0; no change the audit judge prices; off-arm decisions judged wrong 160, of them left unchanged 160; the same Nov 16 decisions with the winner's measured read: 2 decisions changed (2 more aggressive, 0 more passive), illegal 0, receipt refusals 0; of the changes the audit judged 2: judged-wrong fixed 1, newly wrong 1; audit-judge EV difference +25.8 bb over the 1 changes it prices (mean +25.82, se nan); off-arm decisions judged wrong 168, of them left unchanged 167.

## Limits

The exponent 1.5 and the bounds are stated, not fitted. With the pooled read a player who bets most flops and few rivers still carries one ratio on every street.

## Replay

Machine-read (README.md, "The Replay row"); a run row is written by the scorer and copied unedited.

- Replay: LEGACY (as of 2026-11-19 this file records a replay in prose only; it was not written by the scorer's --row, so the scorer commit and the validity of its arms' option sets are not recorded. A row needs a new run)

## Off Status

- Off status: dead. It keys on person against Horse, which the owner's rule forbids (one policy for every opponent); locked off-only 2026-11-21. A version without the label would be a new option.
