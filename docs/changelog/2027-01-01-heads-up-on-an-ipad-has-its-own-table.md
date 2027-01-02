# 2027-01-01 - Heads up on an iPad has its own table, and a royal sweat shows paint

Dan, with a photo of a heads-up Sit & Go on an iPad mini: "the view is terrible, this needs to be completley redone ... avatars are too big, villain is to large, things aren't lined up right, rabbit hunt doesn't display, shit gets cut off." And: "a true sweat for a face card should be showing the side of the Royality card, not a pip."

## The table

An iPad mini is 744px wide. The heads-up and Spin rules for phones were written for `max-width: 768px`, so it wore them: portraits at 1.9 (372px wide on a 744px screen), a 250px gap above the felt, the pot printed on the opponent's name, his own name plate cut by the action bar. Larger iPads and desktops escaped the portraits but still had the pot on the name plate, because the top chair stood on the felt where the pot is anchored.

- The phone block now ends at 640px, the width every phone lays its table out at. Spins on an iPad mini use the ordinary tablet table for the same reason.
- Every wider screen has one heads-up layout (`TablePage.css`): the opponent on the top rail, then a lane each for his bet, the pot, the hand name, the board and the table's name, on a wider felt. His chair's station is `HEADS_UP_RAIL_Y` (`tableGeometry.ts`), so bets, the button, the pot he wins and every chip flight are measured from where he is drawn, and `settleBets` keeps his bet on his own side of the pot.
- Phones are unchanged.
- The opponent's face-down cards no longer drop onto his stats box: the card layout cleared the place the box had given them.

## Rabbit Hunt

Two causes. The run-out was drawn in the squeezed board behind the bottom player's head; it now has the full board. And `tableHudControl` hid the button as soon as the next hand was dealt, so the minimum time it is meant to stay up never applied. It now stays for that time unless the player is on the clock. Two tests that pinned the old answer were changed with it. The engine is untouched; production holds Rabbit Hunt offers for heads-up tables.

## The sweat

Jack, Queen and King showed a suit mark in two corners, which reads as the pips of a 4 or a 5. Both long edges now carry a royal robe in the deck's inks, with a trim in the suit's colour, from the first sliver of the peel. It is the same drawing for all three, so the peel still never gives away which one it is. The colour-blind deck keeps its suit letter on the robe.

## Checks

`tests/e2e/support/headsUpTabletCases.ts` renders the real table at six iPad sizes in three hand states and measures overlap, cut-off and portrait size: 18 cases pass, and 9 fail on the previous stylesheet. No heads-up case had been a tablet before.
