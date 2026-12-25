# A Turn Call The People-Measured Share Adds Needs The Bettor's Own Shown Bets (default OFF)

New option `omahaPeoplePriorTurnAddNeedsHisOwnShownBets`. PLO4 and PLO5 cash, heads-up, the turn. The people-measured share
(`omahaFacingBetPriorIsPeopleMeasured`, on) turns some turn folds into calls for every bettor, with or without a record of
him. With this option the added call goes on only when the bettor's own shown turn bets of that size and line number at
least eight (the weight the share already gives the pooled cell). With fewer, or none, the fold the earlier reads gave
stands. The river and every other decision are as before. Nothing about who the player is enters. Not graded; ships OFF.

Why: with every card known (Horse-only hands, Dec 16-22) the share's 104 added turn calls lost 5.2 bb each at plain equity
and realised -27.4, while its 172 added river calls earned 14.1. The record is in
`docs/horse-root-causes.d/the-pooled-people-share-added-turn-calls-against-bettors-it-had-no-record-of.md`.

New laws: `aTurnCallThePeopleShareAddsNeedsHisOwnShownBets`, `aPeoplePriorTurnAddOwnRecordGateIsFast`.
