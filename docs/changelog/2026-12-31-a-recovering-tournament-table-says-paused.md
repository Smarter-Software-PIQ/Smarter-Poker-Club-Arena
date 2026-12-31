# A Recovering Tournament Table Says Paused

On December 30 the Nightly 35K was rebuilt in a loop (`2026-12-30-nightly-35k-restart-loop.md`). Players sat at tables that did not deal for up to ten minutes with nothing on the felt to explain it, a "Hand Settlement Is Being Verified" popup came up after hands, and the level clock read 0:00 for 17 minutes.

## What Changed

- A tournament table that is not dealing because its event is being recovered prints one calm line on the felt, just above the wordmark: "Tournament Paused. Your Chips Are Safe. Play Will Resume Shortly." Someone watching reads "Tournament Paused. Play Will Resume Shortly."
- It is chosen from three signals the table already receives, so it needs no engine release: the engine's `tournament_table_paused` answer for a table it cannot admit; the engine's `settlement_status` event for a hand it has not recorded in 30 seconds; and a running event's table that has been between hands for 25 seconds with no scheduled hold.
- On a tournament table the settlement popup is replaced by that line. A voided hand keeps its popup, and cash tables are unchanged.
- The one-time popup "This Table Is Paused. Your Seat And Stack Are Safe And The Floor Has Been Alerted" is replaced by the same line, which stays for as long as the pause does.
- The line takes the connection line's place, so the two never show together, and it never shows over a scheduled break, the add-on break, the maintenance break, hand-for-hand, a table move or any other hold the engine names, before an event's first deal, or at a table with one stack.
- The tournament dock's clock reads "Paused" once a level has sat at zero for ten seconds, in place of a stuck 0:00.

## Not Covered

A table that stops in the middle of a hand with the link still up is not named: the table cannot tell that from a player using a time bank. The idle rule begins when the hand ends.

Law: `tests/a-recovering-tournament-table-says-paused.law.test.ts`.
