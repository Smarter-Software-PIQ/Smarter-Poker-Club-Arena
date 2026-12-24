---
group: NLH Tournament All-In Calls (coldcall24, 2026-12-22)
options: [holdemTournamentColdCallPricesThePlayersBehind, holdemTournamentAllInCallIsPriced]
guards:
  [
    server/src/engine/aHoldemTournamentColdCallPricesThePlayersBehind.law.test.ts,
    tests/unit/coldCallBehindDrift.test.ts,
    tests/unit/horseMeasuredTableFits.test.ts,
  ]
---

### The first-caller table priced the jammer alone, and nothing said so (coldcall24, 2026-12-22)

Found 2026-12-22 by lane worker bigpots24, confirmed on unseen hands by coldcheck24, traced and fixed by PLO lead-24 worker coldcall24.

- Symptom: a Horse that was the first to answer a first-in all in, with two or more players still to act, called too wide. Its marginal calls (edge over the price under 5 points) lost 0.72 +/- 0.05 big blinds each (n 7,290, Nov 22 to Dec 14) with entry open (-0.72) and closed (-0.71) alike; the same calls closing the action earned 0.63 +/- 0.06. Folds gave nothing away: 9 of 42,364 should have called.
- Why: the answer comes from `nashV2CallProbability`, the equilibrium of the FIRST caller. The solver that built it gives each caller his range against the jammer with the hand over when he calls: right inside that model, wrong as a price at a table where somebody behind comes in 55 to 67% of the time. Once called, an all in of 3 to 4 big blinds is entered by about 1 in 5 of each unposted player behind and by 1 in 2 big blinds, and 6 to 9% of every player behind moves over it at any size.
- How it hid: (1) `holdemTournamentAllInCallIsPriced` was ON and read as covering all-in calls, but it returns at once on `chart_bb_defend`, the route of this table; (2) the table was accepted against its own solver and against heads-up spots, where it is exact; (3) league and replay grades of the options around it never split calls by players behind; (4) no line in the code, receipt or law said that nobody behind was assumed.
- Fix: `holdemTournamentColdCallPricesThePlayersBehind` (default OFF, graded once): every call that table makes with somebody behind is priced over their folds, calls and moves over the all in at measured rates, side pots, dead money and the head where the Horse covers. It becomes the fold only where it loses, by more than one standard error, and still does with those answers a quarter rarer.
- Guard: the option's law; and its last describe, "every all-in call price states how it treats the players behind": an engine file that exports an all-in call price without a `PLAYERS BEHIND:` line fails.
- Gap (open): the rates behind are those of today's Horses. The price has a 25% margin on them; the drift check (`fit.ts --check`) says when that margin is used up, and the refit rule is in the authority file.
- Gap (open, not measured here): the same table answers cash all ins, where the same assumption holds; the open all in (`nashV2JamProbability`) reads the first caller only; satellites are left to their own option.
