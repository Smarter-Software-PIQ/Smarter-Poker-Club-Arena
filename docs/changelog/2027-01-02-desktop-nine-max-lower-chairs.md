# Desktop Nine-Max Lower Chairs

Dan, from a live nine-max cash table he was watching: bring the two lower corner players down so the two middle players can come down off the avatars above them, and keep every bet off the board cards.

- Watching: corner chairs 87 to 95, middle chairs 58 to 61 (points of the table's height).
- Seated: corner chairs 87 to 83.5, middle chairs 58 to 56.5. The player's own hole cards lie under the right corner, and since the December 30 move to 87 they covered that player's stack by 8 to 23px. The middle chair was first set to 54.25; there the dealer button hopped 42px when that player bet, in 6 of 11 runs of the built table on an upright tablet, and 56.5 gave 11 clean runs of 11.

Measured in a rendered table at eleven window sizes, 795x1155 to 2560x1440, with every player betting: no bet, plate or action caption touches a board card, a stack or the player's hole cards. Phones and every other seat count are unchanged.

Pinned by `tests/desktop-table-chairs-and-wagers.law.test.ts`.

## A Tall Avatar Passes Under The Frame Above It

Dan, the same day: a taller avatar must always be recessed under the frame above it. Two causes let one paint over it. Every chair had the same paint order, so seat order decided, and it runs upward on the left and downward on the right. A seat lifted to show its cards carried its avatar up with them. Chairs now paint by row, and a lifted seat has the frame above cut out of its avatar. No size or position changes.

Proved by stretching every avatar to 2.6 times its height on nine, eight and six seat tables at phone and desktop sizes, at rest and at showdown. Pinned by `tests/a-tall-avatar-passes-under-the-frame-above.law.test.ts`.

`tests/live-turn/phone-table-layout.pw.ts` now also plays the dealer button and wager cases on a nine-max table the viewer is only watching; it had no such case.
