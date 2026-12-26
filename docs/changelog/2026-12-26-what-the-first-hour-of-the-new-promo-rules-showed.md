# What the first hour of the new promo rules showed

A full check after the promo rules started (4:12 PM Central, December 26), from the live database log, the players'
own error reports and the release alerts.

**A save in which a player left the table was made twice.** The 4:00 PM engine release put hand saves on the engine's
own database login, which may read no table. A deferred trigger runs at COMMIT as that login, and one of them,
`trg_fn_close_session_when_seat_vacated`, had no rights of its own. Each such save was refused, undone and saved again
through the gateway: 54 in the first half hour. No chips were lost or moved twice. The function now has its own rights.
The proof that shipped with the login used stand-ins without triggers; `tests/a-check-at-commit-has-its-own-rights.law.test.ts`
reads every deferred trigger and plays this one on a login with no table rights.

**A player was not told his free chips go back.** Promo chips a club, union or agent sends go back after 7 days when their
player plays nothing. The Terms say so and a warning goes out 2 days before, but the notice that comes with the chips and
his wallet page did not. Both now name the day. Pinned in `tests/the-promo-limit-is-one-number.law.test.ts`.

**One event nobody may write held back the rest.** The app's event log queues what happens in a tab and sends it in batches.
After a sign-out it kept sending the old account's events, the database refused the whole batch, and it was sent again every
10 seconds: 183 refusals from 64 sessions in a day. Events of an account that is no longer signed in are dropped, and a
refused batch is not sent again. A lost connection still is. Pinned in `tests/unit/BusEventLogger.test.ts`.

**The Financial Admin release check asked for the old frame.** Matte Silver V2 (#14613) draws page bodies with a thin silver
outline. The check still wanted the chrome-case art and failed after each release. It now asks for the outline, and its law
reads the outline's width and color from the page's own tokens.

**One owner's tabs re-read his wallet all day.** Since December 21 (#13925) the database pushes a wallet's new figures to
its owner's browser. Every tab put them on screen, then announced "balance changed" to itself and to every other tab, and
each announcement re-read balances, statements and totals. A club owner's wallet moves with nearly every hand: his browser
sent 18 requests a second and logged 343,000 events in a day. Each tab now tells only itself, at once and then at most
every 5 seconds, and a hidden tab waits until it is looked at. The event itself is no longer logged: nothing read it.
Pinned in `tests/unit/walletPushPace.test.ts`.

**The event log's clean-up could not keep up.** It deletes events older than 7 days, once a day, by reading the whole table.
After the flood above it timed out two days running and deleted nothing. It now has an index and runs twice an hour. Pinned
in `tests/the-browser-event-log-keeps-seven-days.law.test.ts`.

Looked at and left alone: the tournament, cashier and permission refusals in the log are the hourly self-tests; "Could Not
Read Recorded Table Funding" is the same test table every hour; the one player refused at 4:24 PM ("Leave Your Games
First") was sitting with exactly those promo chips.
