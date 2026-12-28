# 2026-12-28: a Hold'em cash Horse no longer folds to a tiny bet it has the price to call

The cash half of the Hold'em tiny-bet repair (the tournament half is
`2026-12-28-a-holdem-tournament-tiny-bet-call-and-a-last-chips-call-are-not-folded.md`). On Dec 22 a cash Horse
folded a 158 big-blind river pot at a price of 0.37% with its own estimate at 15.1% (hand 63180607) and a 258
big-blind pot at 0.06% (63209247): the bar was the price plus about 16 points of stack-off premiums.

`HOLDEM_TOKEN_PRICE_FORMATS.cash` is now true: in two-card No-Limit Hold'em cash on one ordinary board, when the call
is under 0.15 of the final pot and under 0.15 of the stack (or all in at a true price under 0.15), the premiums of
the committed bar and of the plain price bar shrink with the price on the existing curve. No survival share and no
under-one-big-blind line in cash. It can only turn a fold into a call; every bet, raise and jam reads the full bar.
Not at the style commitment node. Switching `tokenCallPrice` off turns it off. Root cause:
`docs/horse-root-causes.d/holdem-had-no-price-curve-for-a-tiny-bet.md`.
