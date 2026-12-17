# 2026-12-17 - The View Game Production Check Picks From The Live Lobby

## Before

The phone production check "View Game opens four spectator games while
preserving the lobby page" planned four table ids from one catalogue read, then
opened them over several minutes. When one of those live tables closed in
between (table 3e274e34, PLO5 1.00/2.00 Lightning Games, closed at 2:20 PM
Chicago), the check waited 120 seconds for its row and failed the whole
post-deploy sweep (run 50145038145).

## After

Each spectator page takes its game from the rows the lobby shows at that
moment: the planned table if it is still live, otherwise the first live game
not opened yet. A closing table no longer fails the check, and no page opens
twice. Guarded by `tests/view-game-picks-from-the-live-lobby.law.test.ts`.
