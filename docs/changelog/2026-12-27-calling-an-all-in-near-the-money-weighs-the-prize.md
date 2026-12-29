# 2026-12-27: calling an all in near the money can weigh the prize money (two options, default OFF, not graded)

Fix-list item 1 (PLO lead-28 worker nashcalls28), on the owner's order of Dec 27 to review the tournament fixes and release what is safe.

The near-the-money fix of Nov 15 (`nashPushFoldIcm`) was tested on 13,674 real tournament hands of Dec 4 to Dec 21. It folds calls that were better folded (781 calls, by 15.7 +/- 3.4 hundredths of a percent of the prize pool each) but also folds too many first-in shoves before the money (it keeps 58%; the rule set before the test was 60%), so it is not switched on. One switch held two decisions, and the right one waited on the wrong one (`docs/horse-root-causes.d/the-payout-aware-push-fold-option-was-one-switch-for-two-decisions.md`).

Two new dark options:

- `holdemTournamentAllInCallNearTheMoneyWeighsThePrize`: the call half alone. Where a Horse faces a lone first-in all in in a No Limit Hold'em tournament with a pay jump live (in the money, hand for hand, or within the larger of one place and 15% of the paid places of the money), the call is answered with the prize money weighed. It only ever turns a call into a fold. First-in shoves and re-shoves are exactly as today.
- `holdemTournamentNearTheMoneyIsTenPercentOfTheField`: the owner's definition of near the money (ruling of Dec 27: within 10% of the field of cashing). It widens the first option's band and does nothing alone. No hand of that wider band has ever been replayed, so it is tested on its own line.

Both are OFF and change nothing until their test is met (lane `nashcalls28/BARS-NASHCALLS.md`: hands dealt from Dec 28; first read not before Jan 2 2027). `nashPushFoldIcm` is unchanged.
