---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    server/src/tournament/TheSpinButtonIsDrawnBeforeTheFirstDeal.law.test.ts,
    tests/unit/spinPostReveal.test.ts,
  ]
---

### The Spin button was drawn after the first deal, and hand two paid for it (engineblinds25, 2026-12-22; checked again by engine27, 2026-12-23)

- Symptom: on a three-seat Spin the second hand repeated hand one's button (the same seat paid the big blind twice) or jumped two seats. 16 of 252 starts with a person, Dec 15 to 22. Still live on Dec 23: 4 of 7 starts with a person, and in all 4 hand two's button is the drawn seat.
- Why: the draw was timed forward from the start of the reveal, the deal hold from the payment. On the ordinary path the reveal starts one lead-in after the payment and the hold already holds that lead-in, so the draw came 1.1 s after the deal was released. The late draw stayed in memory and the dealing loop let it beat the rotation on hand two.
- How it got there: on 2026-08-31 the lead-in counted twice was taken out of the hold and not out of the two beats after the wheel. On 2026-10-09 the lead-in went from one second to two and the gap from 0.1 s to 1.1 s.
- Which check missed it: `tests/unit/spinPostReveal.test.ts` pinned the forward sum itself, so it agreed with the defect. No test compared the draw with the instant the engine is held to, and none dealt a second hand after a draw.
- Fix: both beats are measured back from the instant the engine is held to; the engine refuses a first-button draw once a hand was dealt; the dealing loop never lets a stored draw beat a button that exists. A live engine change with no switch: it moves who posts the blinds, never what a blind costs, a pot or a prize.
- Guard: the law holds the arithmetic and deals both recorded pairs through the real engine.
- Gap (open): a draw that still arrives late (an event loop stalled for the whole 0.9 s beat) is refused and reported, and hand one then has the lowest seat as its button, as before.
