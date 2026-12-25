# 2026-12-20: Measured tables declare their fit window and are read for drift

PLO lead-24 worker stale24 (docs/horse-root-causes.d/measured-tables-go-stale.md). No Horse decision changes.

- `docs/horse-measured-tables.json`: every measured table a Horse option reads (64; 10 are not measurements), with the options that price on it, whose play it counts, its fit window (22 unknown, each with the reason), the Horse share where recorded and the options whose changes change that play. Frozen: a new table is declared in its option declaration (`measuredTables`).
- `scripts/ops/horse-measured-table-drift.mjs`: re-reads a table's own cells on recent hands, each player counted once, and lists stored cells outside 2 SE + tolerance (exit 0 clean, 10 flags, 11 act when an ON option prices on the drifted table, 12 incomplete, 14 too few). Automated for the NLH river and turn people-fold tables and the Omaha heads-up and multiway people-fold tables.
- Switch preflight check 11c: going `shadow`, `on_shadow` or `on` while a table the option prices on is older than the newest recorded change to the play it measures needs `--ack-stale-table <table>`.
- `scripts/ops/omaha-people-fold-fit.mjs`: the per-hand answers are an exported function the drift read shares (the fit's output is byte-identical on 83,606 hands of Dec 7-20).
