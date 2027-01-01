# The Stats page's tournament numbers load quickly again (2026-12-31)

18 of 760 reads in a day failed after 20 seconds, from 13 of 92 addresses. The read began with every chip club and
walked every tournament they ever ran to find one player's few hundred. It now begins with the player's own entries.
On production the same rows took 3,037 pages and 186 ms, against about 290,000 pages and up to 20 seconds. Every number is unchanged.

Migration `20261231111848`. Proof: `scripts/ci/test-tournament-stats-start-from-the-player-postgres.py`.
