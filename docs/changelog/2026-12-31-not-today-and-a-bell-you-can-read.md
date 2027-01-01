# Not Today, A Prompt That Takes No For An Answer, And A Bell You Can Read

2026-12-31. Client only. No migration, no engine change. Follows
`2026-12-31-a-star-says-it-will-remind-you.md` on the same branch.

## 1. "Not Today" on a starred tournament's page

`src/pages/tournament/FavoriteReminderToday.tsx`, decision in
`src/pages/tournament/reminderTodayDecision.ts`, mounted under the event header
in `TournamentDetails.tsx`.

A starred scheduled tournament that has not started shows a chrome ledger row:
"Reminder On For Today" with a Not Today key. After a skip it reads "No Reminder
Today" with a Remind Me key. The key calls
`fn_set_my_favorite_reminder_skip(p_tournament_id, p_skip)`; the skipped
editions are read from `fn_my_favorite_reminder_options()`. Both functions are
in the migration of pull request #15530, which is not installed yet.

- The star comes from the lobby's own door, `fetchLobbyFavorites` and
  `pendingFavoriteStates` in `lobbyFavorites.ts`. There is no second source.
- Nothing is drawn for an event that has started, a Sit N Go or a Spin, an
  event that is not starred, a signed-out visitor, a read that failed, or a
  database without the functions (PGRST202 or 42883). Until the migration is
  installed the control is simply absent.
- Every answer is handled. Success is shown only when the server said ok and
  confirmed what was asked. `already_reminded` says the reminder was already
  sent and removes the key. `not_upcoming` and `not_a_favorite` say so and
  remove the control. An error keeps the state the player was looking at.

## 2. The notifications prompt obeys the player's own switches

`src/components/lobby/starReminder.ts`. Starring a tournament on a device with
no push subscription prompted "Turn On Notifications", even for a player who
had switched Favorite Tournament Reminders off. `starReminderTurnedOff` reads
the same answer the settings screens read (`/api/notifications/push-types`):
the `tournament_favorite` switch off or snoozed, its phone push off, everything
muted, or notifications off for the account. Such a player is not prompted and
is not counted as offered. A key the answer does not carry is on. When the
switches cannot be read (no session, a refusal, a failure, four seconds
without an answer) the prompt behaves as before.

## 3. The bell on a lit star

`src/components/lobby/PremiumMttRows.css`. On the corner of the star the bell
was 14px and half hidden by it at phone width. On the illustrated tournament
rows it now stands beside the star, 18px to 26px wide, in the strip left of the
star that the summary text cannot enter. Measured in a browser at 320, 375,
393, 430, 768 and 1280px with the longest guarantee line: the bell clears the
text limit, the star and the divider, and the row heights are unchanged (it is
absolutely placed). Satellite rows keep the corner bell.

## Tests

`tests/unit/favoriteReminderToday.test.tsx`,
`tests/unit/starReminderTurnedOff.test.ts`, and the bell rule pinned in
`tests/unit/starReminder.test.tsx`. The render harness fixtures
(`.claude/skills/smarter-design/harness/fixtures.ts`) answer the two functions
so `/tournaments/7d000000-0000-4000-8000-000000000001` shows the control;
`harness_reminder_skipped=1` in local storage shows the skipped state.

## Not verified

The two functions were never called against a real database: the migration is
not installed. The control was exercised against the unit mocks and the
harness stand-in only.
