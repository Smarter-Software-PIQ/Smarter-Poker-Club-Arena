# 2026-12-22 - players left is the recorded field, not a count of chairs

**Report.** Nightly 35K (18f7c294, 126 paid): Left kept moving up and down, went from "In The Money" to 4 to 2 and back to 4, and said In The Money when it was not.

**Cause.** The engine HUD push of 2026-12-16 made `players_remaining` by adding up every table's hand roster. A roster is adopted only at a table's own hand boundary. A player moved by a table break leaves the closing table at once and enters the new roster at that table's next hand, so every mover was missing for up to 80 seconds. The bar preferred that number over its own correct read. Replaying the event's move receipts and hand starts gives 128, 130, 126, 128 (2, 4, 0, 2 off the money) at 04:16Z with 134 players in. The same sum could also run over a partly loaded event after an engine restart.

Finishing places, prizes and hand-for-hand read the database count and were not affected.

**Fix.**

- `recordedHudField.ts`: the count is the elimination sweep's own `status = 'playing'` count and nothing else. Nothing is published while entry is open or before the first read; the client then uses its own read.
- Rosters supply only the chip total, only when they account for every recorded player, and now include players who have moved in and not been dealt in.
- A changed count is pushed to watched tables at once, and a display failure can never throw into the sweep that finishes and pays the event.
- The engine marks its number `players_recorded`. The bar uses an engine number only with that mark (PR #13956, already live).

**Why it was not caught.** The registry tests fed in a finished number; none built one from tables during a break.

**Protection.** `server/src/tournament/playersLeftIsTheRecordedField.law.test.ts`, `tests/unit/tournamentHudPolling.test.tsx`.
