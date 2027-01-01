---
group: Hold'em tournaments, re-raised pots (nlh32, 2026-12-25)
options: [holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange]
guards: [server/src/engine/aThreeBettorCallsAllInFourBetOnItsMeasuredRange.law.test.ts]
---

### A 3-bettor facing an all-in 4-bet had no price above 25 big blinds (nlh32, 2026-12-25)

Found 2026-12-25 by lane worker nlh31 while measuring answers to a 4-bet (lane `nlh31/REPORT-1.md`, row A) and measured the same night with definitions hashed first (lane `nlh32/DEFS-A.md`).

- Symptom: a Horse 3-bets in a hold'em tournament, the opponent moves all in, the Horse folds JJ, 99, 88, AQo, AJo and 77 needing a third of the pot. Nov 7 - Dec 24 2026: 38 of 65 such answers to a person's 4-bet at 25 big blinds or more were folds (30 of 51 where the 4-bet was all in); 7,893 of 12,240 against a Horse's.
- Why it broke: the fold is the preflop reference's exit `p.reraised_fold` (`HorsePreflop.ts` `decidePreflopV7Core`, the block for three or more raises): all in at a strength of 0.95, call at 0.88 and only where the call is at most 30% of the stack or closes an all-in, `p.deep_reraised_fold` above 60 big blinds. Fixed strength bars: no range, no pot, no price. 365 recorded decisions replayed at main `dd051f2ae2b` with the production switch states: every fold leaves by one of those two exits and no rule receipt fires.
- Why it stayed: `holdemTournamentAllInCallIsPriced` (on) prices a call of an all-in only at 25 big blinds or less or for a committed stack (`HOLDEM_TOURNAMENT_ALL_IN_CALL_MAX_BB`), and its range for an all-in over two raises is a fixed top 3.5 to 5% of hands. The options on re-raised pots (#13844, #14038, #14107) price the opener. Nobody had measured what an all-in 4-bet holds: people's shown all-in 4-bets at 25 to 40 big blinds hold 82o, A5o, A4s, 85o, K2o and Q8s beside the premiums.
- Measured on the same decisions (call against fold, chips, before the money, heads-up, 25 to 40 big blinds, the classes QQ-77, AK-AJ, KQs, ATs): +12.6 +/- 2.5 big blinds a decision against people's shown range (n 10, both halves, cross-priced) and +5.5 +/- 0.4 against the real cards of Horse 4-bettors (n 1,142 folds, both halves).
- Fix (default OFF): `holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange` prices that fold at that node on the measured range with the engine's own all-in call price (prize pressure included) and calls where the equity clears the price by the lock margin. Near the money, at a final table and where the public stage cannot be read it stands aside (`threeBettorStandsAsideNearTheMoney`); an event that pays one place has no pay jump and is still priced.
- Guard: `aThreeBettorCallsAllInFourBetOnItsMeasuredRange.law.test.ts` (fails when the fold goes back to the bars), the table's repository fit (`holdem-tournament-all-in-four-bet-range`) and its drift read.
- Gap (open): not graded. Against people the node is about one changed decision in five days; the grade reads the people's range out of sample and the Horse-only control.
- Gap (open): above 40 big blinds people's shown range is 6 hands, and against Horse 4-bettors the fold is right there (-7.6 +/- 1.3, n 138); a 4-bet that is not all in has 4 shown hands. Neither is built: lane `nlh32/RETEST-PLAN.md` (watch only).
