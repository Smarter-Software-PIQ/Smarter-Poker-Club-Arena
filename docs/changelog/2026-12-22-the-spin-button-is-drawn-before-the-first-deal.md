# 2026-12-22: the Spin button is drawn before the first deal, and a draw never reaches hand two

## What was wrong

On a three-seat Spin the second hand had the wrong button. An independent
replay of every hand with a person (Dec 15-22) found it in 16 of 252 starts:

- 9 times hand two repeated hand one exactly (button seat 1, blinds seats 2
  and 3): the same seat paid the big blind twice, 20 of 300 chips.
- 7 times the button jumped two seats (1 to 3): the seat due the big blind
  paid the small blind instead.

Recorded pairs: b63601a8 -> 234a9da7 (repeat), ff09bee1 -> fa23cb74 (jump).

## Root cause (proven)

The first button of a Spin is drawn by a timer,
`TournamentManagerBase.scheduleSpinPostReveal`. The timer was measured forward
from `revealAt + spinRevealTotalMs()`. On the normal path
(`stampSpinRevealAnchor`) `revealAt` is the payment anchor plus the lead-in,
while the deal hold is the anchor plus `spinRevealToDealMs()`, which already
contains the lead-in. So the draw was scheduled one lead-in late:

    draw = anchor + LEAD_IN + total + CHIP_DROP      (2,000 + total + 900)
    hold = anchor + total + CHIP_DROP + BUTTON_DRAW  (total + 1,800)

The draw fired 1.1 seconds after the hold released. When the first hand was
ready inside that gap it was dealt on the lowest seat. The late draw was then
stored in `forcedFirstButtonSeat`, and the dealing loop let a stored draw win
over the live rotation, so hand two took the drawn seat: seat 1 is a repeat,
seat 3 a two-seat jump, seat 2 happens to be right.

How it broke: on 2026-08-31 the double-counted lead-in was removed from the
hold but not from the two beats that follow the wheel (they were written
against the other anchor), leaving the draw 0.1 s after the hold. On
2026-10-09 the lead-in went from one second to two and the gap became 1.1 s.
`tests/unit/spinPostReveal.test.ts` pinned the forward sum, so the suite
agreed with the defect.

Evidence from production rows (SELECT only):

- All 16 pairs: hand two's button equals `tables.first_button_seat` (the
  drawn seat); hand one's button is seat 1 in every one.
- All 397 three-seat Spins from Dec 15: hand one's button differs from the
  drawn seat in 81, and hand two then has the drawn seat in 78 of those. A
  further 25 have the drawn seat on both hands (a late draw of seat 1).
- The late first hands start 16.6 to 17.2 s after the tournament started; the
  ones that honoured the draw start later.

## The fix, at the source

1. `server/src/tournament/spinPostRevealSchedule.ts`: both beats are measured
   back from the instant the engines are held to (`dealAt - CHIP_DROP -
BUTTON_DRAW` and `dealAt - BUTTON_DRAW`). The manager passes that instant.
2. `ServerTableEngineBase.setFirstButtonSeat` refuses a draw once a hand has
   been dealt at the table and stores nothing; the manager then persists and
   announces nothing for it.
3. `ServerTableEngineDealing`: a stored draw is honoured only while the table
   has no button yet.

No repair job, no adjustment of settled hands.

## Guards

- `server/src/tournament/TheSpinButtonIsDrawnBeforeTheFirstDeal.law.test.ts`:
  the arithmetic of the defect, the schedule, and both recorded pairs through
  the real deal.
- `tests/unit/spinPostReveal.test.ts`: the two pins that held the forward sum
  now hold the schedule.

## The same jump in three larger tournaments: a different cause, already fixed

d35cc526 -> 1411c446 (Dec 15), 2b217c11 -> 51a622ad and 0a0ac0cb -> 4ce1a123
(Dec 19 02:50 UTC) jumped two seats as well. In each, one prepared deal whose
permit ended `never_started` sits between the two hands (62675091, 62854836,
62855617). Builds up to 7f6294f9 moved the button and the blind anchors when a
deal was PREPARED, so a deal cancelled before it started used up a turn.
#13769 (f97a830c001, Dec 20) commits both only on the hand's own start event.
The replay found no such pair on any build after it. Nothing is changed for it
here.
