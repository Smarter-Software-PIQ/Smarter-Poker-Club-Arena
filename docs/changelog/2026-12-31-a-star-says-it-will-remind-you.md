# A Star Says It Will Remind You

2026-12-31. Client only. No migration, no engine change.

## Why

The owner ordered that a player who has a tournament marked as a favorite (the
star in the lobby) gets a push notification three minutes before it starts,
every day it runs. The database side sends it. A push only reaches a device
with an active row in `push_subscriptions`, and on the day this was written 11
of the 50 players with a starred tournament had one. The other 39 would have
starred a tournament and heard nothing, and nothing in the lobby said a star
now means a reminder.

## What changed

1. **A notifications prompt when a tournament star turns on.**
   `src/components/lobby/starReminder.ts`. When the star of a scheduled
   tournament turns on and this device holds no push subscription, the Toast
   layer shows "Turn On Notifications To Be Reminded 3 Minutes Before It
   Starts" with a Turn On action. The action calls `enablePush()` from
   `src/lib/pushClient.ts`, the app's one enrolment door, inside the tap (iOS
   only honours the permission dialog while the tap is alive). Once per browser
   session. A browser that has blocked notifications is told so once, with no
   action and no loop. An iPhone in a browser tab is told to install first. It
   never shows for a cash game, a Sit N Go or a Spin, and it runs after the
   star is already saved, so it can never block or undo the star.
   Called from `handleToggleFavorite` in `src/pages/ClubHomePage.tsx`.

2. **A chrome bell on a starred scheduled tournament.** `FavCell` in
   `src/components/lobby/LobbyTable.tsx` draws the existing chrome bell
   (`public/images/notification-bell-trimmed.png`) on the corner of a lit star
   when the row is a scheduled tournament, and gives the button the
   description "Reminder On: 3 Minutes Before Start". The button keeps its
   name ("Remove From Favorites"). Sit N Gos, Spins and cash games start when
   they fill or never start, get no reminder, and never wear the bell.

3. **`?register=1` on the tournament page.** The reminder opens
   `/tournaments/<id>`. With `register=1` the page opens the same sign up card
   its Register button opens, once, then removes the parameter with a replace
   navigation so a refresh or Back does not reopen it. It never registers and
   never spends: the card asks and only the player's tap buys in. A registered
   player, a seat-first game, and an event whose entries are closed or full get
   nothing opened. Decision in `src/pages/tournament/registerIntent.ts`, wired
   in `src/pages/tournament/TournamentDetails.tsx` beside the existing `watch`
   and `seat` intents. This is not table switching (CLAUDE.md 10.6): it opens a
   dialog on the page the player tapped through to.

4. **A one-time line in the lobby.**
   `src/components/lobby/StarReminderNotice.tsx`: "Star A Tournament To Be
   Reminded 3 Minutes Before It Starts", above the game list whenever the
   board holds a scheduled tournament, until the player taps Dismiss. The
   dismissal is kept on the account with `usePlayerPreference`
   (`lobby.starReminderNoticeDismissed`), the same memory the Add Note hint
   uses. #SmarterDesign: the workspace's chrome ledger row and chrome-stat key
   from `console-art/`.

## What it does not do

- It does not send anything. The reminder itself is the database's.
- The reminder link must carry `?register=1` for item 3 to act; the bare
  tournament address behaves as before.
- A player who turned notifications off in Settings is still offered the
  prompt once per session when they star a tournament: the star is a fresh
  request for a reminder that would otherwise never arrive.

## Tests

`tests/unit/starReminder.test.tsx` (prompt decision and Toast wiring, the bell
on MTT only, the announcement and its dismissal) and
`tests/unit/tournamentRegisterIntent.test.ts` (the intent decision and the
page wiring).
