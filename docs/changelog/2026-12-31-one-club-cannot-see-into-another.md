# One club cannot see into another (December 31, 2026)

Every read and every door in the database that names a club was listed from production's catalog, and the reads were asked as a signed-in account in no club, about the private certification club.

## What was open

- **Three doors let any signed-in account act on any club.** `fn_set_club_rules`, `fn_update_table_bomb_settings` and `fn_request_manual_bomb_pot` test `NOT (owner OR role IN (...))`. Somebody with no row in the club has no role, the test is unknown, and `IF` does not act on unknown.
- **A cash table took another club's chips.** In a club outside a union, `fn_seat_club_for_user` fell through to the player's wallet in any other club. Nobody had used it: no such seat in 120 days.
- **Waiting and former members counted.** 1,382 people who left and 10 still waiting have a membership row. 23 policies, and seven on the engine's tables, asked only for a row; so did the door into free tournaments, club activity and the promo vault.
- **Reads that asked nobody.** Who is seated in a cash game and for how much, who won on the Diamond games, the bank behind Diamond Spins, the Spins reserve, a tournament's entry money, every club's cash games, daily events and waiting lists, jackpot winners, promotions, leaderboard prizes, and which club any account plays in.
- **Requests in another club's name.** A credit request, a union application and a union leave request.

## What closes it

- `20270101041527`: one question, `smarter_private.caller_may_see_club`, asked by every door and read above. Four helper functions leave the browser.
- `20270101041528`: the policies.
- `20270101041532`: the policies on the tables the engine writes. It installs in the daily window.
- `20270101041530`: `fn_notification_delivery_guard`, which runs before every notification, now keeps a club's or a game's notice to people in it. Notices about a player's own money, role or account, and invitations to join, are named in `smarter_private.notification_audience`. A kind nobody has named stays inside its club.

Members, union players and the Diamond Arena keep what they had.

## Tests

`onlyAClubsPlayersReachItsGames.pg.test.ts`, `aFormerMemberReadsNothingOfTheClub.pg.test.ts` and `aClubNotificationStaysInsideItsClub.pg.test.ts` run production's own definitions on a real PostgreSQL, show each hole, then apply the migration. `a-new-notification-says-who-it-is-for.law.test.ts` asks a new notification for its audience and refuses the unknown-role shape. `standalone-club-isolation-case.mjs` is the live check for the certificate.
