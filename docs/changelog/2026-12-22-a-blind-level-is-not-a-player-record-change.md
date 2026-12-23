# A blind level is not a player record change

At 8:22 PM Chicago on December 22 Nightly 35K changed level and no hand of the event could be saved for about a minute. 27 tables were rebuilt, and hands across the site fell from about 170 a minute to 59.

**Cause.** `fn_publish_tournament_blind_level` updates every table of the event while it holds the event's settlement lock, which every hand save needs. The `member_record_table` trigger counted a table's stakes as part of its players' records, so each level change published the record and wallet of every seated player and of their upline. The publish keeps what it has sent in one JSON setting and reads all of it again for each player, so the cost grows with the square of the field. The update reached its 8 second limit six times in a row. In 24 hours 12 level changes reached it, 10 of them inside this publish.

**Fix.** `20261223025218`: on a tournament table the stakes alone no longer publish. Every other change still does, and cash tables are unchanged. No player record page shows a running tournament's blinds.

**Proof.** `scripts/ci/test-a-blind-level-is-not-a-player-record-change-postgres.py` runs the migration against the live function text.
