# 2026-12-28: a price that faces a wager names what it reads in a tournament

Every read of the bettor inside the Omaha facing-bet price said "not a tournament", so tournament Horses priced each
bettor as the same stranger, and nothing listed it. `docs/horse-facing-price-cash-only-legs.json` now lists all 29 such
legs of the prices that face a wager, with what a tournament reads instead: six name the option that covers them (built,
OFF), the others are blind with the reason, or read nobody. A law checks the list against the source, so a new cash-only
read cannot be added without saying so. Records and a test only; no decision changes.

A second law, `theOmahaTournamentOptionsHoldWithOpponentMemoryOn.law.test.ts`, repeats the cases of two default-OFF
tournament options with opponent memory on, as it is in play; their own laws replay with it off.
