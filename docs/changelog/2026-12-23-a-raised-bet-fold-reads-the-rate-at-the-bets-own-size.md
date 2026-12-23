# A Fold To A Raise Reads The Raiser's Rate At The Bet's Own Size (default OFF)

New option `omahaBetRaiseReplyReadsRateAtBetSize`, the successor of `omahaSmallBetRaiseReplyReadsRaiseRate` at the same step.
PLO4 and PLO5 cash, heads-up, flop and turn. A Horse bets, one player raises, and the rules fold. The first option asked how
often that player raises small bets, but stopped at bets under 40% of the pot and needed hundreds of faced bets to react.

- The rate is now read at the bet's own size, up to 75% of the pot, with no step at 40%.
- The record is weighed by how people differ (30 faced bets on the flop, 80 on the turn, in place of 254 to 400), for every
  raiser alike. Nothing about who the player is enters.
- A raiser at the population rate, or with a thin record, changes nothing. Fold to call only, never a raise.

- A record only just above the population's no longer overturns a fold the rules made for another reason.

Not graded; ships OFF. On development hands the gain rests on one player and on the flop; the turn is not supported yet.

New laws: `aRaisedBetFoldReadsTheRateAtTheBetsOwnSize`, `aBetRaiseReplyAtSizeIsFast`.
