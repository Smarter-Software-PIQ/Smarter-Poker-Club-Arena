# A Lightning game shows who joined first (2026-12-24)

Dan: "it should show there name and avatar, and there should be list of who
joined first last etc, so if they game breaks down to a regular game, the order
is tracked and accurate."

## Cause

The order was always recorded: `cash_game_roster.joined_at`, which the
controller moves players by. The lobby showed it only as the Must Move List, and
a Lightning game hides that list because it moves nobody. So the order
disappeared from view the moment a game went Lightning. The lobby had never
shown avatars for any game.

## Read from production before changing anything

- 21 switches into Lightning in ten days, 303 players present: no roster row
  closed, no place lost.
- 19 switches back, 200 players present: 14 rows closed within a minute. 13 of
  those players left the game. One left and sat down again 35 seconds later,
  which starts a new place by rule.
- Every seated player had a roster row, and no two live rows in a game shared a
  join time.

So the record needed no repair and there is no migration.

## Change

- `joinOrderRows` (cashGameLobby.ts) orders every seated player by
  `joined_game_at`, already in `fn_cash_game_lobby`'s reply. The lobby shows it as
  Join Order, with table and join time, whenever the game is in Lightning.
- `useLobbyAvatars` reads the table avatar (`arena_avatar_url`) once per player
  per opening. Chairs, Join Order, Must Move List and Waiting List all show it.
- On a phone a chair's stack stands under the name, so the name keeps its room.

Main 1 players keep Main 1 when a game goes back to regular tables. Everyone
else moves up in this order. That rule did not change.
