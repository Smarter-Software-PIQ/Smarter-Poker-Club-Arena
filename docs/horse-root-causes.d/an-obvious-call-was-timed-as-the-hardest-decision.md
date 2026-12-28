---
group: Pacing
options: [horseActionTimeIsPublicOnly]
guards: [anObviousCallIsASnap.law.test.ts, aSnappedCallIsNeverASnapFold.law.test.ts]
---

### An obvious call was timed as the hardest decision (snapcall28, 2026-12-28)

- Symptom (owner, 2026-12-28 11:26 AM): "TOO OFTEN ITS A CLEAR CALL BECAUSE OF HOW MANY CHIPS ARE LEFT BEHIND TO CALL. ALOT OF TIMES ITS A LONG TANK, IN OBVIOUS CALL SPOTS, THAT NEEDS TO BE FIXED."
- Measured (109,591 Horse calls, Dec 27 11:00 AM to Dec 28 11:00 AM Central, from the previous action to the call, the 650 ms settle included): the 3,556 obvious ones took a median of 5.2 seconds, all other calls 3.3. For the last chips it was 7.7 seconds; 47% of those took over 8 seconds and 3.1% over 15.
- Why: `decisionGravity` (2026-11-07, "longer on big pots, big bets, the river and all-ins") counts an all-in either way as 0.6, then the pot against the stacks and the share of the stack the call risks. All three are highest for the last few chips into a huge pot. Gravity cuts the snap weight and raises the tank and time-bank weights; a river call over half the pot cuts the snap weight to a quarter, read on the whole bet faced and not on the chips the Horse can pay; a tournament shove sets a 2,000 ms floor. Nothing asked what the call costs against the pot it can win. `horsePublicActionTimeMs`, the live producer since 2026-11-16, copied the model number for number, so it copied the fault. No test held a cheap call to a short time.
- Fix: `isObviousCall` (`horseObviousCall.ts`) reads the final action and public chip counts: the true price (`pairedBoardCallablePrice`, the one price helper) under 10%; under the token price of 15% with at most half of the final pot left behind; under 20% for the last chips before the flop. Such a call is timed at 0.7 to 1.8 seconds, a hash of the time the ordinary pacing drew, so not one draw is added or dropped. Both producers of a think time apply it; Lightning reads the same decision.
- Why these lines: in the same 24 hours Horses continued on 84%, 78% and 75% of the spots inside the three lines. Just outside they are real decisions: 55% (10 to 15%, more behind), 53% (last chips after the flop, 15 to 20%), 50% (last chips, 20 to 25%).
- Folds: a snapped call can still become a fold afterwards (the second look, or a rule that acts on the finished decision). `HorseLogic.foldNeverSnaps` holds a fold that arrives with a snap's time above its own floor, and `ServerTableEngineTurns.replacedAnswerDue` gives a fold that replaced a snapped call the fold's own time from the start of the turn. A fold that the second look turned into an obvious call no longer sits out the time of the fold.
- Is it a tell: the rule reads nothing private, so every hand that calls in the same public spot has the same spread of times. The speed says "this was a cheap call", which the chips already show.
- Guard: `anObviousCallIsASnap.law.test.ts` (60 recorded spots that took over 8 seconds, 20 recorded close calls that must not move, the draws counted) and `aSnappedCallIsNeverASnapFold.law.test.ts` (the real table with a fake clock).
- Gap (open): a snapped call at a physical table still waits for the second look when that answer is late; how often is not on record.
- Gap (open): a Lightning hand with no person playing or watching stretches every think time by 1.65, the snap included.
