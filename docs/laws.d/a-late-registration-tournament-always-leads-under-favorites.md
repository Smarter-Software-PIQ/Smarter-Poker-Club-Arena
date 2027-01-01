# tests/a-late-registration-tournament-always-leads-under-favorites.law.test.tsx

Dan 2026-12-26: tournaments in the game lobby must always follow this exact tier order:

1. Today's locked default featured/pinned events (`is_pinned = true`, e.g. Nightly 35K and 100 Chip Mystery Bounty)
2. Seat-first favorites (Spins / Sit N Gos)
3. Tournaments in late registration (`status === 'late_reg'`, including production rows stored as `status = 'RUNNING'` with an open late-reg window), in start-time order
4. Tournaments starting soon (`status === 'starting_soon'`), in start-time order — never buried below higher buy-in or later-starting events
5. Upcoming registering tournaments, in start-time order (including on the `ALL` tab, whose default cash `stakes_high` sort never overrides tournament start-time order)
6. Registration-closed `running` tournaments at the very bottom under Running (`runningLast`).
