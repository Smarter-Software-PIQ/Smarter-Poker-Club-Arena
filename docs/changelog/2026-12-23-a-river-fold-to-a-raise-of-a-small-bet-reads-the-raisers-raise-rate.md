# A River Fold To A Raise Of A Small Horse Bet Reads The Raiser's Raise Rate (default OFF)

New option `omahaRiverBetRaiseReplyReadsRaiseRate`. PLO4 and PLO5 cash, heads-up, the river. A Horse bets under 40% of the
pot, the other player raises, and the rules fold. That fold now asks how often this opponent raises small river bets (his
own public record, the one the engine attaches to every decision). At or below the population rate, or with no record, the
fold stands as before. Far above it, the call is priced against the weaker range that rate implies, and the Horse calls
where what the record adds carries the call. Never a raise, never a whole-stack call. Nothing about who the player is
enters. Not graded; ships OFF.

Why: the river fold was decided by a plan fixed when the bet was made, or by one price for every raiser. Against the
raisers whose record is far above the population rate a call was worth +70.6 bb a fold (35 folds, 10 shown raising hands of
one player); against everyone else the folds were right. The record is in
`docs/horse-root-causes.d/a-river-fold-to-a-raise-never-read-the-raisers-raise-rate.md`.

New laws: `aRiverFoldToARaiseOfASmallBetReadsTheRaisersRaiseRate`, `aRiverBetRaiseReplyIsFast`.
