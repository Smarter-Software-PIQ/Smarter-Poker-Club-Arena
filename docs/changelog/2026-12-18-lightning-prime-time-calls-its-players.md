# Lightning prime time calls its players (2026-12-18)

## Why

- Dan 2026-12-17 20:49 Chicago: "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO BE
  RUNNING WITH 15+ PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY".
  20261218031113 and 20261218142726 made the floor hold: at 18:26 Chicago on
  2026-12-18 NLH 1/2 Lightning sat 17 on 3 tables and PLO4 .25/.50 Lightning
  15 on 3 tables (production, read-only, `fn_cash_prime_time_census`).
- Every census that day counted **0 people**. Nothing on the platform said the
  games were on: no notification, no lobby banner. 51 players who have played
  Lightning and are members of the Midway Union were never called back to it.

## What changes

- **Migration 20261219003307** (three new tables, seven new functions, one new
  cron job; no DDL on an existing table, no money path):
  - `fn_lightning_prime_time_alert_due(at)`: due from 5 minutes before a ruled
    window opens until 30 minutes after it (16:55-17:30 Chicago), read from
    `cash_lightning_prime_time` (time zone and daylight saving from the rule).
  - `fn_lightning_prime_time_running_games(at, in_window)`: a ruled game counts
    only when it is enabled, live, Lightning on, in lightning mode and has a
    live table, with its census counts.
  - `fn_lightning_prime_time_alert_recipients(date, unions)`: real players
    only: never a Horse (`profiles.is_horse`), never a deleted account, never
    the owner (2026-12-10: the owner hears only money), never a player who
    switched this alert off or Venue Alerts off, never one already in a
    Lightning pool, never one already called today; qualifies by having played
    Lightning or by switching the alert on, and must be a member of a club in
    the ruled game's union.
  - `fn_lightning_prime_time_alert_send(at)`: engine only. One statement writes
    the day ledger (`lightning_prime_time_alerts`, primary key user + Chicago
    date, `ON CONFLICT DO NOTHING`) and a `venue_alert` notification for exactly
    the rows the ledger accepted, under a per-day advisory lock. A retry or a
    later tick never calls anyone twice. The notification rides the existing
    mirror to `push_outbox`; the World Hub dispatcher applies
    `push_type_prefs.venue_alert` ("Venue Alerts"), quiet hours, mute, the
    daily cap and device consent as for every venue alert. Text: "Lightning
    Prime Time Is Live" / "NLH 1/2 Lightning: 17 Playing On 3 Tables. PLO4
    .25/.50 Lightning: 15 Playing On 3 Tables. Tap To Join.", linking to the
    player's Midway club lobby. Each due run is recorded in
    `lightning_prime_time_alert_runs`.
  - `fn_lightning_prime_time_lobby(club)` over
    `fn_lightning_prime_time_lobby_read(user, club, at)`: the banner's server
    truth for members of a club in the ruled game's union.
  - `fn_set_lightning_prime_time_alerts(enabled)`: the player's own switch
    (`lightning_prime_time_alert_prefs`).
  - cron `lightning-prime-time-live-alert-5m` `*/5 21-23 * * *` (UTC): reaches
    16:55 Chicago in CST (22:55 UTC) and CDT (21:55 UTC); every tick outside
    the due window returns at once and writes nothing.
- **Lobby**: `src/components/lobby/LightningPrimeTimeBanner.tsx` in the club
  lobby (ClubHomePage, under the maintenance banner). 17:00-23:00 Chicago, it
  lists each running Lightning game with its live count and a one-tap Join
  (the same `lightningJoinRoute` door a Lightning card opens), plus the
  player's "Daily 5 PM Alert" switch. Hidden outside the window, for a game
  that is off, and outside the ruled union. Reads every minute while open, at
  the next start (30 s to 10 min) while closed; hides at the server's end
  instant (`serverNow`). Printed on the console glass like the maintenance
  banner; 44 px rows; stacked at 393 px.

## Proof

- Native, by execution: `scripts/ci/test-lightning-prime-time-alert.sh` on
  PostgreSQL 17 (fixture in production's shape, then one evening with fixed
  instants): T1 nothing before 16:55; T2 a game not running (classic, no live
  table, Lightning off) is never announced; T3 rule off, nothing due; T4
  exactly the eligible real players, with the live counts; T5 a retry never
  sends twice, window closes 17:30; T6 once per Chicago day, again next day;
  T7 the timer reaches 16:55 in CST and CDT; T8 only the engine runs it; T9
  the lobby read, 17:00-23:00, union members only; T10 a player's switch holds.
  Run on every pull request by `lightning-prime-time-alert-proof.yml`.
- Law: `tests/lightning-prime-time-calls-its-players.law.test.tsx` (eligibility
  gates, ledger, pipe, timer, the banner's visibility and render). It fails on
  main as it stood: there was no alert and no banner.
- The migration's own probes run at install (fixed instants, never the wall
  clock): due at 16:55, not at 16:54, not at 17:30; not running at noon; no
  Horse, deleted account or owner on the live call list.

## Close-out

- Why it broke: prime time was built as a supply rule. Every change made the
  floor (Horses, conversion, tables) and the paging around it; none of them
  had a demand side, so a full, real floor was invisible to the people it was
  for. Nothing in CI or monitoring asked whether a player was ever told.
- Hardening: the alert and the banner read the same server truth as the floor
  (`cash_lightning_prime_time`, the census), so changing the window or turning
  a game off changes both without a client release; the once-a-day promise
  is a primary key, not a convention; the eligibility rules are executed on
  every pull request that touches them; each due run leaves a row in
  `lightning_prime_time_alert_runs`, so "was anyone called today" is one query.
