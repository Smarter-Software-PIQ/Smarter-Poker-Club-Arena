# zero-rake-drop-read-as-unbanked

Rows 466408, 466409, 466410. Read on production at 2026-12-31T06:18Z, read only.

- Table `eacbb4d6-7d4d-4dd4-a222-ac3c79b6a8f9`, NLH 0.01/0.02, created 2026-12-30T18:29Z.
- Its eight zero-rake hands with a drop: pots 0.04 to 0.08, `rake_amount` 0, `bbj_amount` 0.01, no `rake_records` row.
- Each has exactly one `bbj_contributions` row of 0.01, for the table's own club, written within one second of the hand. All eight envelopes are complete and nothing is pending.
- The same table's hands that did take rake all have a `rake_records` row.
- The new condition, run as a plain read on production, accepts all eight. The new body's md5 was computed there with `replace()`.
