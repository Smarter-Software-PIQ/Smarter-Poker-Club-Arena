# Ledger Indexes That Serve Nothing Are Dropped

Every chip movement writes one row to `public.chip_ledger` and one entry in every index that covers it. Three of its
indexes, 813 MB, answered nothing another index does not already answer:

- `idx_chip_ledger_cashier_direction_totals` (591 MB): same key, same rows and a subset of the columns of
  `idx_chip_ledger_cashier_totals_cover`.
- `idx_chip_ledger_risk_out_window` (150 MB) and `idx_chip_ledger_risk_in_window` (72 MB): built for the union risk
  report on October 4 and replaced the same night, when the report began to ask per player
  (`20261004221303`). Neither has been read since the counters began on December 13.

**Why they were there.** Each came from a change that added a better index and left the one it replaced.

**What stays although it reads zero.** `idx_chip_ledger_risk_out_player_window` and
`idx_chip_ledger_risk_in_player_window` are what lets the union risk report open inside its eight seconds. Nobody opened
it in those 13 days, so the counter says zero; the report still needs them.

The migration refuses to run unless each replacement is present and valid, and unless the cashier pair still matches. It
installs in the daily break, because a drop holds the ledger for an instant.
