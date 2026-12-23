# A Fold To A Raise Of A Small Horse Bet Reads The Raiser's Raise Rate (default OFF)

New option `omahaSmallBetRaiseReplyReadsRaiseRate`. PLO4 and PLO5 cash, heads-up, flop and turn. A Horse bets under 40% of
the pot, the other player raises, and the rules fold. That fold now asks how often this opponent raises small bets (his own
public record, the one the engine attaches to every decision). At or below the population rate, or with no record, the fold
stands as before. Far above it, the call is priced against the weaker range that rate implies, and the Horse calls where
the price says so. Never a raise. Nothing about who the player is enters. Not graded; ships OFF.

Why: the fold was decided by a plan fixed when the bet was made and by one price for every raiser. The lane measured this
leak on December 1 and December 10 and did not ship a fix; the record is in
`docs/horse-root-causes.d/a-bet-time-plan-folded-without-the-raisers-raise-rate.md`.

New laws: `aRaisedSmallBetFoldReadsTheRaisersRaiseRate`, `aRaisedSmallBetReplyIsFast`.
