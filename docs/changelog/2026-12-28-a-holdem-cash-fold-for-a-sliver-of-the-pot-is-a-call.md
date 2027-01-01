# 2026-12-28: a Hold'em cash Horse no longer folds a closing call for a sliver of the pot

In No-Limit Hold'em cash, after the flop, against one opponent, a call that closes the betting at a true price of 0.02 or
less (side pots and rake counted) is made. The fold stands only where no hand the opponent can hold loses or ties. No new
option; `tokenCallPrice` off turns it off.

This is the owner's order of Dec 27 and capped arithmetic, not a measured gain: 11 such calls read on exact cards won 0
and lost 4.2 big blinds in all. A standing count takes the rule out again at 50 big blinds lost, or at 300 calls without
a win. Prices over 0.02, two or more opponents and calls with chips behind are not changed. Root cause:
`docs/horse-root-causes.d/a-holdem-cash-fold-for-a-sliver-of-the-pot.md`.
