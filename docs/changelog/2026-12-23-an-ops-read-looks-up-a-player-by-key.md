# An Ops Read Looks Up A Player By Key

`horse-opponent-memory-continuity.mjs` timed out on every window until #14156: the read-only session of `horse-exploit-report.mjs` turns nested loops off, and its join walked the whole `hand_history` primary key. Every Horse script in `scripts/ops` was read for the same shape (EXPLAIN only, production, December 23).

**No other script walks `hand_history`.** The option guard (both versions), the dormant-option report and the receipts scoreboard bound that table by time.

**Seven files walked `profiles` instead.** They joined each hand's players to `profiles` inside a per-hand expression. With nested loops off that join has no use for an index, so every hand of a page read all 9,453 profiles. Changed to a lookup by id, which keeps its index in any session and answers the same, because a profile id is unique:

- `horse-option-guard-lib.mjs`, `horse-option-guard-v2-lib.mjs` (three places)
- `horse-measured-table-pull.mjs`, and the pulls it borrows from `holdem-cash-preflop-jam-fit.mjs`, `holdem-people-flop-fold-fit.mjs`, `holdem-people-river-fold-fit.mjs` and `horse-hand-audit-holdem-lib.mjs`

`tests/unit/anOpsReadLooksUpAPlayerByKey.test.ts` refuses both shapes in every ops script. No engine code, switch, migration or reported number changes; run times were not measured on production.
