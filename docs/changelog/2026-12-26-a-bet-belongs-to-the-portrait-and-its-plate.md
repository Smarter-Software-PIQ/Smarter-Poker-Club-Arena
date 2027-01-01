# A bet belongs to the portrait and its plate (2026-12-26)

## What happened

ChrisMorgan21, Nightly 35K, Table 63, on a phone, 2026-12-25: ZoeA was all in
for 6.8 BB. Her chips were drawn level with bluffsh4rk's name plate, on top of
his 1 BB blind. "I folded here bc I thought he bet 6.8bb and had 54bb behind."

The table was rebuilt in the repo's browser scene and gave the same picture.
Over 198 ordinary nine-seat phone states the old code drew 118 wagers nearer
another player than their own, 74 on top of each other, 48 on the dealer
button and 26 on the pot.

## Why it broke, and how

| What                                                                      | Why                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bets, ALL IN pucks, shown hands and the button could stand at a neighbour | "Whose is it" was measured from the middle of the portrait. A third of the seat, the name plate, hangs under that point, so the line between two chairs of one column was drawn half a plate too high. Invisible on a tall table; decisive once the tournament panel squeezes the column. |
| Nothing noticed                                                           | The sum was written out by hand about ten times, including in the live check and the browser spec, so every check shared the mistake. The law only read the solver's words. The live check asked about pucks and never about chips.                                                       |
| Chips dropped on plates, chips and the button                             | A nine-seat phone treated the printed masthead as a wall, sampled only bands and contact edges, kept a decorative 10px off the rail and spent its search budget on the whole table at once. When that failed it took the first spot, whatever lay there.                                  |
| Bets on the dealer button                                                 | The button is put down before its player bets and is never moved for chips, and it was put in the middle of his lane. When a tag did displace it, it ignored the chips already down.                                                                                                      |
| Players without a picture                                                 | A chair with avatars turned off, or showing the Smarter HUD box, had no portrait to measure and was skipped, so its bets were never placed at all.                                                                                                                                        |
| Desktop                                                                   | A right-side chair's puck was the far end of its row, beside the player opposite. A six-seat top chair's all-in row was sent over the rail to the next player's head, and its button rested under the pot.                                                                                |

## Fix

- `src/lib/seatOwnership.ts` is the one answer: the portrait and its plate
  together. The bet solver, the all-in cap pass, shown hands, the chair spacing
  proofs, the dealer button, the portrait sizing and the desktop clearance all
  ask it.
- A wager gives up lettering, then margin, before it covers anything; an exact
  search of its own felt and a joint packing run before the last resort, and
  the last resort covers the least it can.
- The button leaves room for its owner's bet and puck.
- The desktop puck stands on its player's side; the top chair's row and button
  stay on the felt.

Same 198 states after: 0 nearer another player, 0 on the pot, 8 touches, all on
the shortest table measured and between one player's own markers.

A page laid out at 340px (production phones are laid out at 600) can hold no
strictly owned spot at all. Main spent 22 seconds in one pass moving chairs to
look for one; with the stricter rule that search ran to exhaustion in 73. When
each such wager has clear felt at its own seat's edge it now stands there and
the search is skipped: the browser case for that page went from 57 s to 13 s.

## What stops it coming back

- `tests/a-bet-sits-in-front-of-its-own-player.law.test.ts` holds ZoeA's
  measured table and refuses the old sum anywhere in the solver.
- `tests/live-turn/phone-table-layout.pw.ts` plays every seat all in, in the
  built app, at four phone sizes. It fails on the previous build ("Marlin's bet
  reads as Barracuda's").
- The post-deploy live check and `tests/e2e/table-proportions.spec.ts` measure
  the player with his plate, and the live check now asks about chips too.
