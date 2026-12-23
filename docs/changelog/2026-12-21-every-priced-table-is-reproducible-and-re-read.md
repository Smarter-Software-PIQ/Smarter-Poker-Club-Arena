# 2026-12-21: Every table a live Horse option prices on is reproducible from the repository and re-read for drift

PLO lead-24 worker refit24 (docs/horse-root-causes.d/measured-tables-go-stale.md). No Horse decision changes: no
engine file, no live table and no switch is touched.

- `scripts/ops/horse-measured-table-fits.mjs`: the repository fit, read-only pull, original window, error unit and
  cells of each of the 16 tables an ON or shadow option prices on. Eight windows recovered from the hand counts the
  tables record (`docs/horse-measured-tables.json` now records them, and each table's `fit`).
- `scripts/ops/horse-measured-table-pull.mjs`: one read-only SELECT per pull kind, paged and resumable; no unshown card.
- `scripts/ops/horse-measured-table-drift.mjs`: re-reads all 16 tables (two new drift adapters: the Hold'em people
  facing-bet prior and the Omaha people-raise table; the rest by a refit with their own fit script). People cells:
  each player one unit, and a cell one player owns over a third of is ONE_PLAYER (reported, never judged). Horse and
  pooled cells: each hand one unit. Shadow options count as live for exit 11.
- `scripts/ops/horse-measured-table-refit.mjs`: a refit proposal on a window, written to scratch with a diff summary
  (moved beyond 2 SE, thin, one-player refusals); `--reproduce` compares a refit on the original window cell by cell.
  It never writes under server/.
- `docs/horse-measured-table-reproductions.json`: each table's reproduction on its original window, pinned to the
  stored bytes.
- The two Omaha range fits take `--observations-out` (per-person / per-hand tallies, no identity) for the clustered
  error; their table output is unchanged.
- Laws `a-live-table-is-reproducible-from-the-repo`, `a-people-table-fit-counts-each-player-once`; ops doc
  `docs/ops/horse-measured-table-refits.md` (how a refit becomes a change: a new default-OFF option, graded once).
