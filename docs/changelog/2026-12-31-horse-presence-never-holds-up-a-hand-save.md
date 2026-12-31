# The horse presence tick never holds up a hand save

**What happened.** At 7 and 37 minutes past some hours, tournament hand saves waited behind a database lock for up to 38 seconds and were cancelled at 8. `DatabaseRepliesLate` fired and then cleared itself.

**Why it broke.** The tick locked `profiles` rows `FOR UPDATE`, the one row lock a foreign key check waits for. That was harmless while the tick had its own short transaction. `20261229191500` moved it into one transaction with every other minute watch, and an archived alert clean-up that takes about 30 seconds runs after it.

**What holds it now.** The tick takes `FOR NO KEY UPDATE`, which a foreign key check passes. A two-session law plays both locks. Pull request #15218 makes the clean-up itself fast.
