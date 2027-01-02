# A royal sweat is one royal seen from behind, and the peel snaps open past 60%

Dan, January 1, 2027, after seeing the robe that #15804 drew on a peeled Jack,
Queen or King, in order: one full figure, no suit mark at the start, a snap to
the full card past 60 percent, the figure first from the peeled edge, and then
"you shouldn't be able to tell what royalty card it is".

- `RoyalSweatFigure.tsx` is one original drawing in the deck's inks and line: a
  royal seen from behind. Jack, Queen and King all show it, in every suit and
  every deck. It takes no card, so it cannot give one away. The colour-blind
  deck no longer shows its suit letter on a royal peel.
- The standard card, with its rank, suit and face, appears when it opens.
- Every river, not only a royal one, now opens by itself once the peel passes
  `SQUEEZE_RELEASE_THRESHOLD` (0.6). It used to wait for the finger to lift.
- The three-second deadline and the landing on the board are unchanged.
