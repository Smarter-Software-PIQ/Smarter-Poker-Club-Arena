# An open page is never counted as a game, and why the lobby fixes were needed

Closes the Game Lobby work of #14388 and #14417. Client only.

## New fixes

With one game and three pages open (Social, Training, Trivia), the bar was
treated as full. Found by checking every `MAX_TABLES` comparison after #14417:

- a tournament or waiting-list seat was refused: "You Are Already Playing 4 Tables";
- a waiting-list offer was put off while its hold ran down;
- Watch, a followed player's move and a tournament's lobby were refused.

`gamesFillBar` in `src/utils/tabSlots.ts` is now the only answer to "is there
room?". Only a World Hub page is still capped by open tabs.

## Why each one broke

| Symptom                                    | Cause                                                                                                                             | What stops it returning                                                         |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| "+" showed similar games                   | It was built that way (Quick Join, 2026-08-23, 2026-10-04)                                                                        | The sheet and its modules are deleted; the law refuses them                     |
| A closed tab hid a live seat until restart | A close was remembered as a leave, and only a vanished seat row cleared it                                                        | The seat row decides (`liveSeatReturn.ts`); rendered tests                      |
| "+" vanished, seats and games refused      | `tabs.length` meant "games" until pages became tabs on 2026-09-04; the cap was copied into eight places and nobody revisited them | One function; the law lists every door and refuses a new `length >= MAX_TABLES` |
| A failed seat read was dropped             | Each failure path returned on its own, and "unknown" ended the question                                                           | One `askForSeatsAgain`, used by all three paths; the law counts them            |
| Back from another page showed no pill      | Only `visibilitychange` was heard                                                                                                 | `pageshow` asks too                                                             |

## Live proof

`tests/e2e/production-live-seat-returns.spec.ts` runs after every publish. One
browser is told its isolated account holds a seat at a real table, after one
failed answer. The published client must ask again, show the pill without moving
the player, and open the table on one tap. No chips, no seat, no engine writes.
