# Keep a late Cashier restore from reopening a reviewed batch

The recovery banner can appear from a local entry before the opening read
has finished reserving its original keys. Manual review could acknowledge
a paid and refused batch first, then the late response restored the entry.
Both final review paths now wait for that opening operation before clearing
the same submission. Unresolved intents remain viewable. A regression holds
the reservation response across Review and checks acknowledgement order,
both stores, the individual receipt outcomes and the absence of payments.
