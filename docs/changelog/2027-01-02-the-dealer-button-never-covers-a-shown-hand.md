# The dealer button never covers a shown hand

The Rake, on a desktop: "player directly to my right was allin and while the runout was being played, the round white
dealer button was covering his hole cards".

## Why

The button is drawn above every seat, showing ones included. `clearDealerButton` (`dealerButtonClearance.ts`) finds it
a clear spot before the all-in is called, while the hands are still face down. When the cards turned over under that
spot, two things kept it there off the touch-phone layout:

1. A spot already given was rechecked against bets, plates, the board and the pot only. Cards were not in the list.
2. Face-up cards were in the "would rather miss" list, dropped as soon as the felt was crowded.

He plays nine-seat hold'em Free Buys, and that table does it: the bounty tags take the room beside the upper seats, and
on the previous build at 1440x900 the button stood on the ace of the all-in player next to it. A wide Omaha hand reaches
the button too. On the previous build, nine-seat PLO5 at 1440x900, the whole button
stood on the cards beside dealer seats 3, 7 and 8 from the flop to the river; six-seat PLO5 and PLO6 did it too.

## What changed

Cards a player can read (a tabled hand, or the hero's own) now rank with the bets, when a spot is chosen and when a
kept one is rechecked. The button moves only when something turns over under it. If the felt has no such spot, it still
clears the bets, as before. Live tables and replays share the code.

## Proof

- `tests/unit/theDealerButtonClearsAShownHand.test.ts`: fails 4 of 5 on the previous code.
- `tests/live-turn/phone-table-layout.pw.ts`, the built app: every seat on the button, the hands on both sides of it
  turned over with the chips down, then the runout.
- Law: `tests/the-dealer-button-never-hides-a-bet.law.test.ts`.
