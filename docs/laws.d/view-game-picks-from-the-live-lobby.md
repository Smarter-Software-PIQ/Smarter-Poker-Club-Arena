# tests/view-game-picks-from-the-live-lobby.law.test.ts

The production check "View Game opens four spectator games while preserving the lobby page" takes each game from the rows the lobby shows at that moment (the planned one if still live, else the first live game not yet opened), never from ids read minutes earlier. On 2026-12-17 a planned table closed mid-run at 20:20:40 UTC and the check waited 120 s for a row that was gone.
