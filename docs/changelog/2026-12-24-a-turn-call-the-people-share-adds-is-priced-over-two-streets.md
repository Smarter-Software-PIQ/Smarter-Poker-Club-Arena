# A Turn Call The People-Measured Share Adds Is Priced Over Two Streets (default OFF)

New option `omahaPeoplePriorTurnCallIsPricedOverTwoStreets`. PLO4 and PLO5 cash, heads-up, the turn. The people-measured
share (`omahaFacingBetPriorIsPeopleMeasured`, on) turns some turn folds into calls. Those added calls now have to pass one
more price: the same share, with the call's realization read river by river from the hand's own exact counts (can this
hand call a river bet there?). A call that passes stands. A call that does not returns to the fold the earlier reads gave.
Nothing else changes: the river, final calls, calls the earlier reads already make, raises and multiway pots are as
before. Nothing about who the player is enters. Not graded; ships OFF.

Why: on the live record of Dec 14-24 the share's added turn calls lost 29.5 bb each with all-in luck removed (34 calls)
while its added river calls won 41.2 bb each (43). The turn call was priced with one flat realization factor for every
hand. The record is in `docs/horse-root-causes.d/a-turn-call-the-people-share-added-was-priced-on-one-street.md`.

New laws: `aTurnCallThePeopleShareAddsIsPricedOverTwoStreets`, `aPeoplePriorTurnCallTwoStreetPriceIsFast`.
