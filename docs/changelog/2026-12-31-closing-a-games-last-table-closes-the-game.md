# Closing a game's last table closes the game

**What broke.** An owner who closed a Lightning game was told it was closed, and
the game was back with a new table two seconds later. It was the same in every
club, inside Midway or on its own.

**Why.** The close door (`fn_close_managed_game`) closed the table and then
switched the game off only when that table was the game's main table. A Lightning
game opens on a feeder, which becomes the main table only when a second one
opens. So the game stayed on and its controller did its job and opened a table.

**Now.** Closing the only table a game has open closes the game too. A feeder
closed beside other open tables still closes that table alone. A close that would
end a Lightning game is refused while anybody is still in its pool.

**What stops it coming back.** `closingAGamesLastTableClosesTheGame.pg.test.ts`
runs the old door and the shipped one on real PostgreSQL. The standalone club
certificate, which found this on its first run, now looks at each game again
twenty seconds after closing it.
