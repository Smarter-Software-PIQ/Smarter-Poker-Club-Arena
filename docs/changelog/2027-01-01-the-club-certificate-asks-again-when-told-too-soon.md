# The club certificate asks again when it is told "too soon"

The 11:04 AM run of January 1, 2027 (53170288864) failed: "Cash fixture still seated at retirement deadline". The third
cash hand took four minutes, so both players were still seated when the test gave up. Nothing was wrong with the club:
every chip came home and no other table was slow.

**Cause.** The engine takes one action from a player each quarter of a second and answers 429, "not processed", to a
faster one. In a Heads Up hand the same player often closes one street and opens the next. The app waits and sends the
action again. The certificate's player did not: it marked the turn as played and fell silent, so the clock played it, 37
seconds or more at a time. The hands show it: 8 of the 24 actions of that run were the clock's, 1 to 4 in most runs
since December 31, none when the answers happened to be slower.

**Fix.** `play()` in `scripts/ci/standalone-club-case.mjs` asks again after 300 ms with the same key while the turn is
still its own. `standaloneClubCertification.test.ts` fails without it.
