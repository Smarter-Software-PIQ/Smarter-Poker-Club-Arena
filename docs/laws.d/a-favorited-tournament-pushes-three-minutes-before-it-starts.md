# tests/a-favorited-tournament-pushes-three-minutes-before-it-starts.law.test.ts

Owner order, December 31, 2026: a player who starred a tournament gets a push
three minutes before every edition of it starts. `prepare_tournament_reminders`
must call `prepare_tournament_favorite_reminders`, whose window is three
minutes, whose audience is `fn_tournament_favorited_by` (active stars of active
members or registered players only; Sit and Gos, Spins and later days of a
multi-day event left out), which needs a device and never reads `is_horse`,
and which claims a receipt per player and scheduled start before it writes the
push. The claim and delivery functions must carry both favorite events, the
delivery check must answer once per push and skip a removed star, a registered
player who was sent the favorite push is not also sent the 2 minute one, no
registered reminder is timed from a Sit and Go or Spin placeholder (enqueue,
due report and BEFORE INSERT claim), and old receipts are removed by the tick.
The behaviour runs on real PostgreSQL in
`tests/unit/aFavoritedTournamentPushesThreeMinutesBefore.pg.test.ts`.
Since migration 20261231213144: every reminder also writes a bell row marked
`data._push` (a device decides push or bell only), the lead time is 3, 10 or 30
minutes from `fn_favorite_reminder_lead`, Not Today claims one edition for the
caller alone, only a queued push stands in for the 2 minute reminder, a
cancelled or moved event is told once and only after the reminder went out, and
the registered receipts are removed by their tick too
(`tests/unit/aFavoriteReminderReachesTheBell.pg.test.ts`).
An event the engine has launched but not started (RUNNING, start ahead) is still
reminded: every reminder function asks `fn_tournament_awaits_start` and none keeps its own
status list (Afternoon Free Buy, December 31, 2026).
