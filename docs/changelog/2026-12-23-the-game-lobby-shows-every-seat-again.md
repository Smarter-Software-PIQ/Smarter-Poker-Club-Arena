# The Game Lobby shows every seat again (2026-12-23)

Dan: "the lightning games lobby has regressed and broken, you can't see who is
at what table, and how many chips they have".

## What a player saw

Every table in the lobby was squashed to its first row of seats, the four
figures spilled out of their frame, the "Tables" heading sat under them, and the
lobby would not scroll. The data was right the whole time: `fn_cash_game_lobby`
returned every seat and stack (in Lightning the anchor seat's `stack` is the
live one, `fn_lightning_pool_stack`).

## Cause 1: two stylesheets, and a bet on which loads last

`MustMoveLobbyModal` wore the tournament popup's `tlm-*` classes, imported
`TournamentLobbyModal.css`, and overrode it from its own sheet at EQUAL
specificity (`.tlm-body` against `.mml-body`). That holds only while the lobby's
sheet comes second. #13476 (2026-12-16) moved both popups out of TablePage into
on-demand chunks. Read from the builds:

| build               | order                                                                |
| ------------------- | -------------------------------------------------------------------- |
| `0ac6b85d5^`        | one `TablePage` sheet, tournament rules first, lobby rules second    |
| `d7f5688f4` (today) | `MustMoveLobbyModal.css`, then the shared `TournamentLobbyModal.css` |

Vite lists a stylesheet shared by two chunks after the chunk's own. So
`overflow: hidden` beat `overflow-y: auto`, and `flex: 1 1 auto; min-height: 0`
beat `flex: 0 0 auto`. Nothing in review showed it: the source order was still
correct, and jsdom has no layout.

**Fix.** The lobby's whole geometry lives in `MustMoveLobbyModal.css` under
`mml-*` names. It imports no other sheet and wears no `tlm-` class. The 3/4
rules left `TournamentLobbyModal.css`, which kept them only to be borrowed.

## Cause 2: the lobby asked the wrong witness what mode the game was in

The lobby treated a game as Lightning only when the surface opening it passed
`lightning`, which is true only inside a Lightning room. PLO4 0.50/1.00 was live
in Lightning (`cluster_mode = 'lightning'`, 18 in the pool, no must-move since
2026-12-22 07:45 UTC). Opened from its table it still read "Must Move Lobby",
listed a Must Move order, and could offer seat changes that
`fn_cash_seat_change_request` refuses in every mode but `must_move`.

**Fix.** The mode comes from the reply (`lightning.cluster_mode`). Seat changes
are offered only in `must_move`.

Also: an open chair beside a taller row now starts level with its neighbour, and
three figures fill the row four used to.

## What stops it coming back

- `tests/e2e/support/mustMoveLobbyRosterCases.ts`, in the required
  `mobile-lobby-chrome` browser suite: the real lobby at 375, 640 and 1440px,
  with the two sheets in both load orders. Every name, stack and button must be
  inside its table and the last row reachable. On the old code all six
  production-order cases fail.
- `tests/the-game-lobby-owns-its-own-sheet.law.test.ts`: one sheet per lobby, no
  shared class, one scroller, tables never shrink, and no on-demand table popup
  overrides a sheet another on-demand popup loads.
- `tests/must-move-lobby.test.tsx`: the server's mode decides, for every mode.

## Outside this change

The same inverted order exists for other split pages that import a shared sheet
(mostly `ArenaOps.css`) before their own: 57 further candidate pairs, not
checked for visible damage. Not touched here.
