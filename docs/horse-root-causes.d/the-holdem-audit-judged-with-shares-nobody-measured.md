---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    tests/the-holdem-audit-says-only-what-its-judge-can-tell.law.test.ts,
    tests/unit/horseHandAuditHoldem.test.ts,
  ]
---

### The Hold'em Audit Judged With Shares Nobody Measured

- Symptom: the daily Hold'em hand audit called a Horse's decision a MISTAKE, with a cost in big blinds, from a price whose parts were never compared with what the decisions earned. The PLO audit had the same fault and was found reporting that Horses should call more (`the-hand-audit-told-horses-to-call-more.md`); the Hold'em audit was listed there as an open gap.
- Why: the share of its equity a hand is credited with when betting is still to come is written into the price as a constant (0.90 in and 0.80 out of position before the flop, 0.92 and 0.85 on the flop and turn). Rake and the jackpot fee were never charged in cash games. Nothing read the result of a hand against its price, and a verdict could not say "I do not know".
- What was already right: a call for less than the bet wins only what the short stack can match (the code leaves out chips above its reach), so the largest PLO error is not in this audit.
- Fix, exact part: a cash pot that reaches a flop pays the rake and fee measured per stake on the audited hands; a pot taken before the flop and a tournament pot pay none.
- Fix, the gate: the price was judged once by `horse-calibration-lib.mjs` on hands it was not fitted on (nothing in it is fitted), cell by cell: person live in the pot or not, cash or tournament, street, action. The test was written and hashed before any price of these hands was computed (three sets: hands with a person in cash games and in tournaments, Nov 20 to Dec 1 and Dec 8 to 14; Horse-only cash hands, Dec 4 to 7 and Dec 8 to 14; at most 5,000 hands a set, chosen by a hash of the hand id). A mistake, its cost, a hindsight verdict or a leak node's chips come from calibrated cells only; after the flop a format speaks only when calling is calibrated on all three streets. Everything else reads CANNOT BE TOLD and is counted in the report and in the daily audit.
- Read once (Dec 25 to 26 2026; 4,006 cash and 5,000 tournament hands with a person, 5,000 Horse-only cash hands; 60 cells). Calibrated, 7 cells: tournament calls and raises before the flop with or without a person in the pot (0.01 to 0.02 pot off, n 1,194 to 4,012) and tournament checks against people on the flop, turn and river. Biased, 9 cells: against Horses in cash games the price is 0.11 +/- 0.04 pot (4.4 bb) too high on flop calls, 0.10 +/- 0.03 (7.9 bb) on turn calls, 0.06 to 0.15 on checks, 0.12 on river bets, and 0.06 +/- 0.03 too low on river calls; a tournament turn call against Horses is 0.12 +/- 0.05 too high. Out of position a flop call got back 0.54 +/- 0.13 of its equity's share of the pot and a turn call 0.57 +/- 0.12 where the price assumes 0.85; in position 1.01 and 0.92 where it assumes 0.92. The other 44 cells cannot be told. Calling is calibrated after the flop in neither format, so the audit now gives a verdict only before the flop in tournaments; every cash decision and every decision after the flop reads CANNOT BE TOLD.
- A leak node of the range tier keeps its counts and is still compared with the earlier windows (the regression signal reads counts). It puts chips on a frequency only before the flop and on the river and only in a calibrated cell: on the flop and turn it compares folding with calling and charges nothing for the streets to come.
- Guard: `tests/the-holdem-audit-says-only-what-its-judge-can-tell.law.test.ts` prices known spots (rake in cash, none in tournaments, the short stack), shows that no table, an empty table, biased cells or another format's cells give no verdict and no cost, that one street of calling missing silences the format after the flop, that nonsense prices do not pass the judge while a right one does, and refuses a committed table whose calibrated cells do not pass on their own numbers or that was made with other shares than the audit uses.
- Gap (open): the sets were read on at most 5,000 hands each because the audit's own price takes a third of a second a hand; most cells read "cannot be told" for lack of hands, not because they were shown wrong. A larger reading needs a new test on hands nobody has read.
- Gap (open): a measured price for Hold'em (shares measured where every card is known, people's own line) is not built. The refit of the Hold'em equities is read on Jan 1 and is to be judged first.
- Gap (open): fold rates and bluff shares come from the audited hands themselves.
