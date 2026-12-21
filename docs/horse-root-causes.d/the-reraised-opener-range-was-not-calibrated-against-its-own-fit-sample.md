---
group: Hold'em
options: [holdemTournamentReraisedOpenerIsPricedByHandClass]
guards:
  [
    aHoldemTournamentReraisedOpenerIsPricedByHandClass.law.test.ts,
    aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts,
  ]
---

### holdemTournamentReraisedOpenerIsPricedByHandClass (lane lead-24 rangeclass24, 2026-12-20): why every range table of this family priced the re-raiser too weak, and the guard that stops a mis-calibrated table from pricing again

- Symptom: after the position fix the by-size option's range still read the re-raiser's equity too kind by a flat -0.006 to -0.008 (Dec 17, seen data: -0.0086 +/- 0.0024 against a limit of about 0.0080; held out Dec 14 - Dec 18 with the position-keyed table: -0.0056 +/- 0.0011, n 18,826, top 5% of opener hands -0.019).
- Why and how. Four separate mistakes, each found by checking a table against ITS OWN fit sample (lane `rangeclass24/BARS-AMEND-1.md`; the family's first record: `the-reraised-opener-priced-a-limp-reraise-and-a-lucky-realisation.md`):
  1. Card removal applied twice (reraise20 - reraise22): ranges were fitted on the re-raisers' hands as dealt, AFTER the opener's cards were out, and the engine then removed the opener's cards again. About 0.0015 of equity (reraise22b measured it; fixed there by counting each re-raise as the prior before card removal).
  2. No position cell (to #13806): re-raisers re-raise far tighter against early opens, and the Horse's strong hands are mostly early opens (fixed by #13814 with three groups); the three groups still hid a trend from +0.004 (4 behind) to -0.015 (5 behind).
  3. Coarse strength bins (every table to #13814): ten bins over the strength order, each spread evenly over its classes; the range's shape inside a bin was never measured.
  4. The opener's own hand is associated with the re-raiser's beyond card removal (stronger opens meet stronger re-raises: bigger opens carry stronger hands and meet tighter re-raises); no marginal table can carry it. Even a per-class table fitted on the same hands, with no shrinkage at its root, read -0.0032 against its own sample; by the opener's strength place the offset ran from -0.0107 (0.02-0.05) to +0.0055 (0.40 and weaker). The moment estimate of the shrinkage, taken on raw class shares, was dominated by class-level noise and pulled cells that truly differ in strength 15-20% back to their parent.
     The common reason none of this was caught before a grade: no test ever compared a priced table with the sample it was fitted on. Each table was checked for its arithmetic (an independent calculation of the same table) and only the grade measured whether the table matched the cards.
- Fix (new default-OFF option; the by-size option unchanged): a weight per hand class; the opener's exact position count; a linear-by-linear association between the opener's and the re-raiser's strength (one beta per kind, maximum likelihood, each re-raiser once); shrinkage as a posterior mean with one concentration per level measured on the strength profile; card removal once (fit before removal, the engine removes). Held out (fit to Dec 13, hands of Dec 14 - Dec 18), declared before it was run: +0.0011 +/- 0.0011 (n 18,826); bands +0.0000 / +0.0021 / -0.0002; players behind +0.0017 / -0.0006 / +0.0016.
- Guard (hardening): `aHoldemTournamentReraisedOpenerIsPricedByHandClass.law.test.ts` "H4" holds the fit sample of every own cell at every level the table is keyed on (opener-class counts and the observed class-level equity of the re-raiser's real class, no hand and no player; `.calib.json`, written by fit6.py) and asserts, through the range the pricing path itself builds (`reraisedOpenerClassRangeOfCell` + `equityVsRange`), that each cell is within 2 SE + 0.003 of its sample and that the nodes each cell prices, pooled by the opener's strength band, are too. The same law asserts it FAILS on card removal applied twice, on the association left out, and on the ten-bin table: a regression to any of the four mistakes turns the law red before any grade. Refitting the table without regenerating the fixture, or a pricing-path change that alters the range, also fails it.
- Result: not graded yet (grade window from 2026-12-21 00:00 Chicago).
- Gap (open): the association is measured, not explained: if the Horses' open sizing changes, beta must be refitted (the calibration law then fails on new fit data, not on live play). The grade's realisation bar still measures raw chips.
