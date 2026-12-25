# The option guard measures the play after the line (2026-12-11, evening)

The calibration gate (same day) found the guard's estimate of a line, which assumed nothing is bet after it, off on
known ground for every line type but preflop checks. Examples: bets +3.3 +/- 1.0 bb per decision (n 6,725), calls
+9.8 +/- 3.1 (n 2,892), raises +19.1 +/- 6.4 (n 382), jams +19.4 +/- 4.4 (n 492). So 27 live options could not be
judged.

The play after the line is now measured on the replay's base hands. That covers his bets, checks and raises on the
streets to come, and the Horse's own policy answering them.

- **The term.** Per game family, street, line and the Horse's strength band, it is the realised minus the
  no-further-betting result per pot big blind (a ratio of sums).
- **Cross-fitted.** It is cross-fitted by hand id. A state with fewer than 30 known decisions is not valued.
- **Gate unchanged.** The gate is the same: within 1 SE of zero over at least 30. On the guard's own record, every
  line type now passes it (scripts/ops/horse-option-guard-v2-lib.mjs, docs/ops/horse-option-guard-v2.md). Every page
  prints the table before and after, by street.

Report only. No switch, no engine change.

## Later the same evening: the full SE, size calibration, and when a candidate rests on one person

- **Full SE.** A rollback candidate carries a full SE: the larger of the decisions' SE and a 50-draw bootstrap of the
  whole valuation (hands, response rates, shown ranges and the measured play after the line refitted in each draw).
- **Size changes.** A change of size only is valued only when both sizes are calibrated on their own, per street and
  size bucket.
- **Rule.** ROLLBACK-CANDIDATE needs all people 2 full SE below zero over >= 30. The page then says either that the
  arm without the top person agrees (n >= 10) or that the result rests on one person.
