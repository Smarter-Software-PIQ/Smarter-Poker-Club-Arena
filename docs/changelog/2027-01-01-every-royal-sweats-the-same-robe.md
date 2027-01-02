# Every royal sweats the same robe, and the peel snaps open past 60%

Dan, January 1, 2027, after seeing the robe that #15804 drew on a peeled Jack,
Queen or King: no suit mark at the start, a snap to the full card past 60
percent, you should not be able to tell which royal it is, and use the standard
figure turned over so its right side starts on the left.

- `RoyalSweatFigure.tsx` shows one picture for Jack, Queen and King in every
  suit: the robe of the deck's standard figure, turned over, its full side at
  the peeled edge. The head, letter and suit are cut away, and a braid covers
  the suit marks on the robe. It never takes the card.
- The standard card, with its rank, suit and face, appears when it opens.
- Every river, not only a royal one, now opens by itself once the peel passes
  `SQUEEZE_RELEASE_THRESHOLD` (0.6). It used to wait for the finger to lift.
- The three-second deadline and the landing on the board are unchanged.
