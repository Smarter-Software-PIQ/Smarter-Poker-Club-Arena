# The per-player bet record can be read as a lifetime record (2026-12-11, ships dark)

- New option `omahaBetReadIsLifetime` (default OFF, declared): a PLO4/PLO5 decision reads the per-opponent bet record with its game's lifetime layer (every stored hand older than the boot read, unweighted), loaded per game by the worker from `horse_own_record_hands`; the same record on every worker, whenever it booted.
- Graded once: Evidence NOT MET (B4c: the top PLO5 player's bluff days, -5,469 +/- 1,946 bb against the 72 h record). Not to be switched. Authority: `docs/horse-option-authority.d/omahaBetReadIsLifetime.md`.
