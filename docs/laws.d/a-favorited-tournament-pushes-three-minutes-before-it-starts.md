# tests/a-favorited-tournament-pushes-three-minutes-before-it-starts.law.test.ts

Owner order, December 31, 2026: a player who starred a tournament gets a push
three minutes before every edition of it starts. `prepare_tournament_reminders`
must call `prepare_tournament_favorite_reminders`, whose window is three
minutes, whose audience is `fn_tournament_favorited_by` (active stars only, Sit
and Gos and Spins left out), which needs a device and never reads `is_horse`,
and which claims one receipt per player and scheduled start before it writes the
push. The claim and delivery functions must carry `tournament_favorite_3m`, the
delivery check must skip a removed star, and a registered player who was sent
the favorite push is not also sent the 2 minute one.
