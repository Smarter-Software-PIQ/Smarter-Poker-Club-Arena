---
group: Hold'em
options: [satelliteSeatEquityReachesEveryStack]
guards: [aSatelliteSeatEquityReachesEveryStack.law.test.ts]
---

### satelliteSeatEquityReachesEveryStack (PLO lead-18 worker trn-bubble, 2026-12-10): satellite stacks under the seat line stacked off in chips

Owner order 2026-12-10 5:14 PM Chicago: Horses must be situationally aware of the bubble, including when it is getting close, and of the actual goal of making the money.

- Symptom (trn-bubble, NLH satellites started Nov 30 to Dec 10 12:00Z, the Horse's real cards, Malmuth-Harville on the flat seat ladder): within 1.2 times the seats, first-in jams of stacks under the seat line that could still reach a seat by folding lost 0.89 +/- 0.10% of the seat pool each against keeping the stack (n 314), 0.26 +/- 0.12% even against folding every hand until the seats while paying every blind. Seat holders near the seats lost more (first-in jams 0.79 +/- 0.09, re-jams 0.94 +/- 0.18, calls 1.74 +/- 0.21 against folding until the seats), the scope of `satelliteSeatEquityDecidesExactly`.
- Why and how: the seat frame of `satelliteSeatEquityDecidesExactly` prices a seat holder only (`satelliteSeatField` returns nothing outside the seats), and `payJumpBubbleFactor` returns nothing in a satellite, so a stack under the line answered every all-in and first-in jam on the chip Nash tables and the chip all-in call price.
- Fix: `satelliteSeatEquityReachesEveryStack` (default OFF, off-only): the frame for every stack near the seats; under the line, seat equity may only stop a stack-off (a fold where folding reaches a seat with more seat equity), never add one.
- Guard: `aSatelliteSeatEquityReachesEveryStack.law.test.ts`.
