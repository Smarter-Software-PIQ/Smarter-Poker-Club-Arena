# An owner opens a closed game again (2027-01-02)

Closing a game was the one thing on Table Management with no way back. An owner who closed the wrong one filled in the
whole form again from memory, though everything he had chosen was still on record.

**Now** the board says "Friday Night Game Is Closed" with **Open It Again** beside it, and a closed game keeps an
**Open Again** key under Closed. One tap, no question. The same game comes back with the same settings.

`fn_open_game_again(kind, id)` uses the owner's own doors, so every rule for a new game still holds:

- a cash game from its own row and ruleset, through `fn_cash_game_create`;
- a tournament from the form he sent, or his recurring tournament's, with the name, size and start he last gave it,
  through `fn_create_tournament_request`. If its start has passed it starts five minutes from now.

Two taps make one game: `smarter_private.games_opened_again` keeps which game replaced which. Nothing else was lost,
because a game closes only while nobody sits at it or is entered in it.

Not offered for a tournament that was played to its end. A board the club makes by itself says that it comes back by
itself.

Pinned by `tests/unit/anOwnerOpensAClosedGameAgain.pg.test.ts` and `tests/unit/openAGameAgain.test.ts`. The
start-to-finish certificate closes a game and opens it again on production in every run.
