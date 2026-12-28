---
group: Hold'em
kind: process
options: []
guards:
  [
    aSatelliteLeftOverPlaceReachesThePrizeStep.law.test.ts,
    aSatelliteContextOnTheCurrentPoolIsFast.law.test.ts,
  ]
---

### A satellite with a left-over cash place never reached the prize step (bbcall3 found it, 2026-12-28)

- Symptom: the tournament prize arbiter was silent (`phase7_unavailable_invalid_input`) on every satellite decision that had a complete context. In a sample of Dec 26 and 27, 424 of 424 such decisions in all 29 satellites; in a mixed sample of 2,660 decisions all 73 invalid inputs were satellites. The Horse played its answer from before that step.
- Why and how: since #13005 (Dan 2026-12-08) a satellite's paid line is its last seat, while the left-over smaller than a ticket stays in the prize curve as a small cash place, one past the seats. Both are right. The arbiter's input took the paid line where its check asks how many places pay, so the two counts differed by one and the input was refused. #13005 changed what `spotsPaid` means for a satellite and no test followed it into the arbiter; the refusal was counted in a receipt nobody watched for satellites.
- Size: about 7,680 satellite decisions a day have a complete context, of about 63,450 (a 1-in-40 hand sample of Dec 25 to 27). The others are silent for their own reasons, mostly entry still open.
- Fix: `prizeStepPlacesPaid` (HorseLogic) hands the arbiter the number of places that pay for exactly that shape: a satellite, a paid line equal to its seats, one more place in the curve. The arbiter's check is unchanged and still refuses any other difference. The context, the bubble, hand for hand and every other reader keep the seat line.
- Measured: the 424 decisions replayed on their recorded contexts, three draws each. The arbiter answers 411; the other 13 stop at `field_reconciliation`, because the snapshot had not caught up with a hand just ended at the table; with that repair's stacks put in all 13 answer too. Two decisions move, one draw of three each, both from call to fold and both 15 to 50% above the seats; none moves to all-in, none of the 37 one off the seats. A correctness repair: no gain is claimed.
- Cost: such a decision now pays what every prize-weighed decision pays. Best of three tries, on recorded decisions: satellites 6.8 ms median and 12.6 at the 95th (411, 10 to 30 players left, 9 to 16 seats); other tournaments 6.6 and 11.9 (3,019). The same satellites took 1.8 and 2.8 while they were refused. The cost law of `satelliteContextReadsThePlanThePoolFundsNow` compared them with a decision that never runs the step; its second bound now compares them with an ordinary tournament on the same spots, and counts the step's runs.
- Guard: `server/src/engine/aSatelliteLeftOverPlaceReachesThePrizeStep.law.test.ts`, on the context the loader itself makes: the step answers, the seat count and the bubble stay, a satellite with no left-over is sent as before, and four other differences between the counts are still refused.
