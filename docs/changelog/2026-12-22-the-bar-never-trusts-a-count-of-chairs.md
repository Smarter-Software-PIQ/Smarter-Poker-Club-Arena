# 2026-12-22 - the tournament bar never trusts a count of chairs

Nightly 35K (18f7c294, 126 paid) said "In The Money" with 134 players in, and Left moved up and down. The engine's pushed `players_remaining` adds up table rosters, so players being moved by a table break are missing from it until the new table's next hand, and `TournamentHUD.tsx` preferred that number over its own read of the recorded field.

The bar now uses an engine number only when the engine marks it as the recorded field (`players_recorded`, sent by the engine half of this fix). Without the mark it shows its own read, and before that read answers it shows no count. An older or rolled-back engine cannot bring the fault back. Pinned in `tests/unit/tournamentHudPolling.test.tsx` with that night's numbers.
