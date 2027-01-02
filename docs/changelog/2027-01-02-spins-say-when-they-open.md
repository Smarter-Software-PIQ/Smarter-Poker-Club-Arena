# Spins say when they open, and a gone table says where the game went

**Spins and Sit & Gos, 3:00 to 6:00 AM Chicago.** The database refuses every new entry in those hours, in every club and for private games too (`fn_daily_window_entry_refusal`); a player already in the game is never refused. The client did not know: the badge said "Seats Available" all night and the refusal came after the tap (39 tries from 8 players in two weeks). One rule now decides the badge, the lobby keys, the tournament card and the empty seats: "Opens At 6:00 AM", written in the player's own time like every start time on the lobby ("Opens At 7:00 AM" in New York), and the refusal says the same. The hours are the engine's own module, which a test holds equal to the database policy. The clock is the server's: the lobby socket's keepalive carries the engine's time and the client threw it away.

Why it broke: the closing was added to the database and the engine on November 3, 2026, and the client got only the sentence for after the refusal.

`seatFirstJoinable` still means "is a seat left", because it orders the board; the night must not sink every waiting game to the bottom.

**A table that is gone.** Sit Out and I'm Back at a table the engine no longer hosts answered "We Could Not Find That. Please Refresh And Try Again." (7 players, 8 times in two weeks). Refreshing cannot help. The press now asks where the game went, with the same resolver the heartbeat uses: the game moved (Go There), the table closed (Go To The Lobby), or the table is coming back. The player moves only by their own tap.

Guards: `tests/spins-and-sit-and-gos-say-when-they-open.law.test.ts` (both clock-change days, private games, a wrong phone clock, every door) and `tests/unit/deadTableRecovery.test.ts`. `tests/setup.ts` holds the hours open for every other test, so no lobby test goes red between 3:00 and 6:00 AM.
