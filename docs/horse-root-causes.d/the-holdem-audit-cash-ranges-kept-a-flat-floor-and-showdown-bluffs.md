---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    tests/the-holdem-audit-cash-ranges-read-measured-curves.law.test.ts,
    tests/unit/horseHandAuditHoldem.test.ts,
  ]
---

### The Hold'em Audit Cash Ranges Kept A Flat Floor And Showdown Bluffs

- Symptom: in No-Limit Hold'em cash hands, the hand audit's claimed equity against a bettor raising 20 bb or more was +0.174 to +0.225 above exact equity against the bettor's real cards, while against first bets of pot or more it was -0.080 too low and on the river -0.045 too low.
- Why, in two parts that partly cancelled in ordinary pots:
  - `keepBands` in `scripts/ops/horse-hand-audit-holdem-eval.mjs` left every hand outside an action's band a flat 10% weight after the flop (5% before the flop) regardless of how rare the action was. After a raise taken with 6% of hands, 61% of the raiser's range consisted of hands the model itself said never raise, making big-bet and re-raised ranges far too wide.
  - Postflop wager widths and bluff shares came from November 24 hand-drawn bands and bluff shares measured only on hands shown at showdown (which miss uncalled bluffs and pool Horse exact-pot bluff habits into nearby sizes). Removing the flat 10% floor alone (`owed30` job 3, tested once on Nov 20 to Dec 8 hands and not shipped) cut the 20 bb+ raise gap (+0.225 to +0.091) but made non-big spots (-0.043), river spots (-0.082) and people's shown hands (+0.0214 squared error) worse because the underlying bet and river ranges were too strong.
- How it got there: the flat floor was added to prevent zero-weight range collapse without scaling by the action's own rate (`STRAY * mean`), and bluff shares were read from `showdown` rows rather than fitted on Horse-only hands where every dealt card is known.
- Fix (`scripts/ops/horse-hand-audit-holdem-curves.mjs`, `horse-hand-audit-holdem-curves-fit.mjs`, `scripts/ops/horse-hand-audit-holdem-curves.json`): for cash hands (`!H.tour`), `narrow` multiplies each live combo by the measured probability of the action given strength percentile and hand kind (169 starting classes preflop; made-hand class and draw outs postflop), shrunk across public situation levels (`SHRINK = 25`, `KIND_SHRINK = 5`) with `STRAY = 0.03` spread at the action's own rate and six wager-size buckets (isolating Horse exact-pot bets). Fitted on 768,977 Horse-only NLH cash decisions of Dec 16 to Dec 24, 2026 (zero person cards in the fit). People are read on the same curves shifted in log-odds to match people's measured public action frequencies (`PEOPLE_HEED = 0.8`, with people's pot-size bets read with larger bets). Tournament hands are untouched.
- Graded once on unseen held-out hands of Dec 25 00:00 to Dec 31 24:00 Central (`owed30/refit`, bars hashed `ad75efcf` on Dec 24 before any Dec 25 hand existed): **30 of 30 bars met**: Horse-only heads-up raises of 20 bb+ gap +0.174 to +0.020 +/- 0.004 (squared error -0.0689 +/- 0.0026, n 3,736); first bets pot+ -0.080 to -0.007 +/- 0.008 (n 1,776); river -0.045 to +0.008 +/- 0.007 (n 3,968); ALL +0.015 to +0.006 +/- 0.003 (n 17,303); multiway squared error -0.0133 +/- 0.0019 (n 4,103); person hands with Horse bettor +0.043 to +0.014 +/- 0.005 (n 4,269); people's shown hands +0.059 to +0.012 +/- 0.026 (squared error +0.0081 +/- 0.0094, n 951).
- Guard: `tests/the-holdem-audit-cash-ranges-read-measured-curves.law.test.ts` proves that a rare action's stray weight scales with the action's own rate rather than leaving 60%+ weight outside a rare raise, that people's frequencies shift the curve in log-odds to match their measured public action rate without reading any person's cards and without applying the Horse exact-pot bluff bucket to a person, that tournament narrowing is byte-identical with or without curves, and that both `runAudit` and `modelOf` wire the committed 768,977-decision cash curve table by default.
- Gap (open): `horse-hand-audit-holdem-judge.json` still reflects the pre-refit constant-realisation check (`REALISATION` 0.92 / 0.85 postflop); cash postflop verdicts stay `CANNOT BE TOLD` until a measured-realisation price or fresh unseen calibration check passes `horse-calibration-lib.mjs`.
