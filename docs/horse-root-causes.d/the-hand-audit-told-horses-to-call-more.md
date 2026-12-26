---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    tests/the-hand-audit-says-only-what-its-judge-can-tell.law.test.ts,
    tests/unit/horseHandAuditOmaha.test.ts,
    tests/unit/horseHandAuditOmahaTwoStreet.test.ts,
  ]
---

### The Hand Audit Told Horses To Call More

- Symptom: the daily PLO4/PLO5 hand audit priced the calls Horses made 10 to 16 bb above what they earned on the flop, 13 to 18 bb on the turn and 37 to 81 bb on all-ins (people hands, Dec 8 to 22). It reported folds and checks as mistakes for that reason, and options were scored as fixing them.
- Why, in four parts, each measured where every live player's cards are known (Horse-only hands, 38,136 decisions):
  - An all-in call for less than the bet was credited with the whole bet. The part above the short stack goes back or to a side pot. 134 of 143 such calls were priced with it; the chips nobody could win were worth 21 to 50 bb a call in the price. This is most of the all-in error.
  - The streets to come were not charged. A flop call was given its whole equity (in position; nine tenths out of position). With 42% real equity it gets back 28% of the pot, and a turn call with 37% gets back 29%. The shares were written in as assumptions and nothing ever compared them with results. All in, and on a river that closes, equity is exactly what comes back, less rake: the ground itself is right.
  - The opponent's range was read from his last action alone. His earlier streets, the preflop raises and the size of the pot were left out, so he was given too many weak hands in the big pots.
  - Rake and the jackpot fee were never charged: about a tenth of a pot under 25 bb.
  - The two-street price of Dec 1 made calls worse: it added what later streets could bring and charged none of what they cost.
- How it lasted: prices were checked against each other and against the engine, never against the chips earned. The `realised_bb` column was there from Dec 1 and nothing read it. A verdict could not say "I do not know".
- Fix, exact parts, in the price now: a short stack wins what it can match, unmatched chips come back, rake and fee come off.
- Fix, the gate: each cell (person in the pot or not, street, action) is judged by `horse-calibration-lib.mjs` on hands outside the fit. A mistake, its cost, a leak, a river over-fold estimate or a price for the replay scorer comes from calibrated cells only; everything else reads CANNOT BE TOLD. PLO6 has no judge.
- Fix, built and not in use: `scripts/ops/horse-hand-audit-omaha-lib/judge.mjs` prices from measured tables (`judge-tables.json`, `horse-hand-audit-omaha-judge-fit.mjs`, Horses' own dealt cards, no person's cards).
- Checked once on hands outside the fit (test hashed first). Against Horses, 24,149 later hands, the price minus what was earned: flop calls -1.2 bb (the old price on a sample of them +4.3), turn calls +0.9 (+4.9), flop all-in calls +2.1 (+60), turn all-in calls +11.8 (+72), river all-in calls +43 (+111). Flop checks and bets, turn bets and calls and river bets came out calibrated. Flop calls (-0.03 pot) and river calls (+0.03 pot) are small and still biased, and so are raises (+0.10 to +0.15 pot).
- Against people the measured price is too LOW on calls: 0.09 of the pot on the flop, 0.11 on the turn, 0.15 on the river. People bet and jam with weaker hands than Horses do, so a price measured on Horses is not a price against people.
- The old price was not steadily too high against people either. Minus what was earned, flop calls: -8 +/- 6 bb on Nov 20 to Dec 1, +14 +/- 5 on Dec 8 to 22; turn calls -18 +/- 12, then +13 +/- 8. Its assumptions cancelled the people of one fortnight and not of the next. That is why it looked right when it was built.
- So nothing judges yet (`judges: false`; the rule is `mayJudge`: calling must be calibrated against Horses on all three streets). The audit gives no verdict after the flop, and before the flop no cell is calibrated either. Estimates, results, node rates and the owner-rule checks are still reported.
- Guard: `tests/the-hand-audit-says-only-what-its-judge-can-tell.law.test.ts` gives the judge hands whose price is known and nonsense that must not pass, and refuses a committed cell that its own numbers do not support. A range cell that weighs nothing now throws: during this work such a cell silently read as "any hand" for two development versions.
- Gap (open): the Hold'em audit (`horse-hand-audit-holdem-lib.mjs`) gives a short stack the right pot, but its realisation shares are assumptions too, it charges no rake, and it is not judged by the calibration library.
- Version 2 (2026-12-26), built and not in use: people's own line (measured from results, no person's cards), range cells of their own for a jam, and the fold rate of a Horse's own bet or raise in place of the population's. Fitted on every hand already read (nothing later than Dec 22). Its test was written and hashed before its hands existed: Horse-only hands of Dec 26 to 28 are read once, hands with a person of Dec 26 to Jan 24 once; calling must come out calibrated against Horses on the flop, the turn and the river, on both halves of the window and in PLO4 and PLO5 apart, or version 2 is closed. Until that reading its tables hold no postflop cell and `judges` is false.
- Gap (open): every hand to Dec 22 is spent: version 2 is fitted on them.
- Gap (open): cells are averages of the actions that were played. An action the Horses do not take with that kind of hand is priced by the same curve and has no ground of its own.
- Gap (open): the fold rates come from the audited hands themselves.
