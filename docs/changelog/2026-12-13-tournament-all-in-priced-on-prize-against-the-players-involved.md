# A tournament all-in is priced on prize equity against the players involved (holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved, default OFF)

2026-12-13, lane lead-20 worker prize2 (lane folder plo-lead16-01BNteGa/prize2).

New Horse option, default OFF (nothing changes until it is switched). In No Limit Hold'em tournaments, preflop, from
ceil(paid / 2) places before the money through the final table, at 25 big blinds effective or less, the call of a lone
all-in, the first-in jam, the re-jam and the committing call are priced in prize equity on the real field against the
players actually in the pot or behind (exact Malmuth-Harville at 10 alive or fewer, the engine's seeded sampler above;
each caller read at his own pairwise prize factor against the Horse; the forced bets to the next pay jump charged), and
the higher value decides: no premium on a strength bar, no random draw. Fixes the counterparty of the prize factor (the
largest stack in the field before: covering stacks were charged 1.586 against a true 1.217, n 7,627 real pairs) and the
chip-only Nash tables at the bubble and final table. Bounty value is left exactly as it is today. Registered by migration
20261214035800 (no switch row). Not graded yet: bars hashed before any grade data, grade window from Dec 14 00:00
Chicago. Root cause: docs/horse-root-causes.d/holdem-tournament-prize-pressure-was-priced-against-the-largest-stack.md.
Authority: docs/horse-option-authority.d/holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved.md.
