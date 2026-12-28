# 2026-12-27: an Omaha tournament Horse short of 14 big blinds can keep its out-of-position check rules (default OFF)

Follow-up 1b of the repair that kept four restraining rules below 14 big blinds. The out-of-position check rules (the
bare big pair's flop check and its relatives) were left out of that repair because, held as they are, they also check a
Horse that has almost nothing behind: a free card for nothing.

New option `omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine` (default OFF, not graded): PLO4 and PLO5
tournaments, first to act after the flop, 14 big blinds or less: the rules keep holding where the stack behind is more
than half the pot. At half the pot or less an all-in after the check is priced at 25% or better, so the check could
never save a later fold; there the rules stand aside as before. A bet becomes a check; nothing is added. The press bets
stay out of scope below the line. Root cause:
`docs/horse-root-causes.d/omaha-out-of-position-checks-left-the-hand-at-14-big-blinds.md`.
