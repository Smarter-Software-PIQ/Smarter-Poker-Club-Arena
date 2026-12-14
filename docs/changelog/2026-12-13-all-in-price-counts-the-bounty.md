# A covered player's head joins the tournament all-in price (holdemTournamentAllInPriceCountsTheBounty, default OFF)

2026-12-13, lane lead-20 worker nlh-bountycall (lane folder plo-lead16-01BNteGa/nlh-bountycall).

In a PKO, a flat knockout or an active mystery bounty event a knockout was worth nothing in a Horse's all-in call of
25 big blinds or less and in the open-jam chart. With the option on, where the Horse covers the player at risk, the
cash his knockout pays now (PKO half the head, flat the whole head, mystery the mean unopened chest) joins the price in
chips at (regular prize pool + bounty money still in play) / chips in play; a chip-only chart's fold changes only where
min(chip EV, 0) + head EV > 0. The head only: no range, no read, preflop only, never a satellite. Off: identical
(flag-off 0 differences of 34,254). Registered by migration 20261213214258 (no switch row).

Graded once, Evidence NOT MET: on two held-out days the changes gain at the money actually paid (calls +1.432 +/- 0.265
big blinds, n 176; first-in jams +0.547 +/- 0.034, n 423) and nothing changes outside live-bounty covering spots, but 35
of 116 changed calls of a lone all-in sit below the price against the jammer's measured range, and HVH-TRN2 could not
judge it (7 changes). The grade also found that the live prize pool figure during open entry understates the pool paid,
which overstates the head. Root cause: docs/horse-root-causes.d/a-knockout-was-worth-nothing-in-a-tournament-all-in-price.md.
Authority and grade: docs/horse-option-authority.d/holdemTournamentAllInPriceCountsTheBounty.md.
