---
group: NLH Tournament Short Stacks (shortfix24, 2026-12-21)
options: [holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost]
guards:
  [server/src/engine/aHoldemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost.law.test.ts]
---

### The first build of the short-stack prize price charged the wrong seat, drew its own dice, and its grader copied both (shortfix24, 2026-12-21)

Found 2026-12-21 by an independent verifier (lane `shortverify24/REPORT.md`) hours after #13914 merged. The option was OFF, never in shadow and not graded: no live decision was affected.

- Symptom 1, the wrong seat: with a dead small blind (2.6% of tournament hands: 3,085 of 118,238) the price charged the next big blind a small blind and the seat after him the big blind. Hand e3c3a73e: the Horse's factor was 1.00 where 1.215 was right.
- Why: `nextHandForcedBets` walked the seats from the BUTTON (`dealtSeatOrder`: first seat after the button = small blind). The engine has not posted blinds from the button at a tournament table since 2026-09-25 (dead button, TDA Rule 30): the big blind advances and the small blind can be nobody. The decision state has carried the seats that posted (`gs.blindSeats`) ever since; the option rebuilt them instead of reading them.
- Symptom 2, the dice: reordering the other tables' stacks flipped 11% of the priced spots and 37% of the changed ones at least once in six tries.
- Why: the price came from `createIcmEquityEstimator`, a sample of at most 1,200 finishing orders whose random numbers belong to a player's position in the stack list; a factor clamped at 1 then turned noise into a decision whenever the true value sat near the line. Nothing compared the price with its own error.
- Symptom 3: with horsePreflopIsPricedNeverRolled on, 111 of 111 folds went back to shoves. Why: the option changed the chance handed to the chart's roll, and that option replaces the roll with its own price, which never reads the chance. Neither named the other.
- Symptom 4: 78% of its changes bought nothing proven (+1.0 +/- 3.2). Why: it read a factor through the push/fold table, where it moves a whole hand class; it never compared the two actions it was choosing between.
- How it hid: the grader (`grade.py`) re-implemented the option's own formula (the same button walk, the same next-hand charge as the value of a fold), so it would have agreed with the option wherever both were wrong; the law's "independent" seat rotation started from the button too. Four of its bars were true by construction or passed on zero effect. The checks were copies, not references.
- Fix: the shove and the fold are compared directly in prize value, exactly (quadrature, no draw, sorted field); the blinds come from `gs.blindSeats` and the next hand's from `deadButton.ts` / `headsUpButton.ts`, the functions that deal; the fold is charged measured shares of what waiting costs; one site reads the finished answer, so no rule that makes the shove can bypass it.
- Guard: `server/src/engine/aHoldemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost.law.test.ts`. The next hand's bets are compared with what `HandController` posts (not with a second formula) for every seat, table size, dead blind and ante kind; the field is shuffled six ways and the answer may not move; the pair with horsePreflopIsPricedNeverRolled is a law; the prize value is held to an exact recursion within a millionth.
- Guard on the grade: a fold is valued on what real folds lost (`shortfix24/job/waiting.json`, checked by `lead21/tools/valuation-gate.py` before a replay may start), the blinds from the recorded posts, and a finish bar plays every changed hand to its real prize with no prize model. Rule: a grader may not value an unplayed action with the option's own formula, and every bar must be able to fail.
- Gap (open): satellites (62% of short bubble shoves) are not priced here; another option owns them.
- Gap (open): `HorseLogic.dealtSeatOrder` and every reader of it (`classifyPosition`, `preflopPlayersBehind`: positions, charts, the chip push/fold key) still walk from the button, so with a dead small blind the seat after the big blind is read as the big blind by the rest of the engine. Not changed here: it moves decisions of many live rules and needs its own option.
