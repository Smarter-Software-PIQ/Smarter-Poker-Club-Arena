# The bounty head is priced on the committed prize pool (holdemTournamentBountyHeadIsPricedOnTheCommittedPool, default OFF)

2026-12-13, lane lead-20 worker nlh-bountycall (lane folder plo-lead16-01BNteGa/nlh-bountycall/v2).

The successor of `holdemTournamentAllInPriceCountsTheBounty` (#13363). The tournament context gains a counted figure,
`committedPrizePoolCents`: what the entries, rebuys and add-ons actually taken already owe the regular prize pool by the
event's terms, floored at the guarantee, bounty money excluded, no forecast (exact against the pool paid on 245 of 245
completed non-Spin events). The new option prices a covered player's head in chips on that pool instead of the pool
credited so far. Off: identical (flag-off 0 differences of 34,254). Registered by migration 20261213223818 (no switch row).

Graded once, Evidence NOT MET: the changes gain at the true value of the head (calls +1.890 +/- 0.277 big blinds, n 177;
first-in jams +0.675 +/- 0.035, n 429), but the head is still a median 1.203 times too large while entry is open (a
free-buy PKO's prize pool is add-ons not yet taken) and 21 of 117 changed lone-jam calls sit below the measured price.
Root cause: docs/horse-root-causes.d/the-live-prize-pool-is-not-the-pool-that-is-paid-while-entry-is-open.md.
Authority, grade and the other live paths that read the same figure:
docs/horse-option-authority.d/holdemTournamentBountyHeadIsPricedOnTheCommittedPool.md.
