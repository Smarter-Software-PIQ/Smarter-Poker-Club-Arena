# 2026-12-27: an Omaha tournament Horse can price a big bet on the bettor's own record (default OFF)

In tournaments the facing-bet value rule priced every bettor as one fixed stranger: all the reads of the bettor were
written for cash. New option `omahaTournamentFacingBetPriceReadsTheBettor` (default OFF, not graded): PLO4/PLO5
tournaments, turn and river, heads-up pot, a bet over 70% of the pot or an all-in: the price reads how often this
bettor bets when he can and what he showed after his bets, beside people's measured rates, with the shown-hand bias
corrected. It works both ways: it folds more to a bettor whose shown bets were strong and calls more against one who
bets often and showed weak hands. With no record of the bettor nothing changes. Root cause:
`docs/horse-root-causes.d/omaha-tournament-facing-bet-price-read-nothing-about-the-bettor.md`.
