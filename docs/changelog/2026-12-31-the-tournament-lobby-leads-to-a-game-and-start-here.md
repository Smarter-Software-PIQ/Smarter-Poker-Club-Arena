# The tournament lobby leads to a game a player can enter, and a new player gets a Start Here strip

2026-12-31. Client only (`src/pages/tournament/`); no migration, no engine change.

## Why

Midway Union, December 17 to 31 (read-only audit): 207 real players, 170 of them
entered a free tournament, 65 entered a paid one. The step from the Free Buys to
a first paid event is where players are lost. Two things in `/tournaments`
contributed.

## Root cause 1: seat-first lobbies were filed under "Now"

`TournamentLobbyPage.tsx` sectioned every row with

```ts
const group = isClosedRunningTournamentRow(lead, now)
  ? { label: 'Running', order: 999 }
  : tournamentLobbyTimeGroup(lead.startTime);
```

and `tournamentLobbyTimeGroup` answers `{ label: 'Now', order: 0 }` for any
start in the past. A Spin or Sit N Go lobby is a `REGISTERING` row whose
`start_time` is the minute the lobby was opened (the Midway rows read on
2026-12-31 17:18 Chicago carried starts from December 24 to 31). So every empty
seat-first lobby, about eighty of them, was filed in the first section of the
board, above "Starting Soon (< 30 Min)". A player scrolling for something to
enter met eighty empty lobbies before Happy Hour Bounty, which started in 12
minutes. The row cards already knew these games have no clock (they print "When
Full", law `spin-and-sng-never-leak-start-clock`); the section rule did not.

Fix, at that line: the section comes from `tournamentLobbyGroup`
(`tournamentLobbyOrder.ts`). A seat-first game still waiting to fill, which the
viewer is not in, goes to its own "Starts When Full" section, after Later Today
and before Tomorrow, cheapest first. The viewer's own game and a running one
keep their places. No row is dropped and no player identity is read.

## Root cause 2: ties had no order

`compareTournamentLobbyRow` ended `return 0`, so two events on the same minute
(20 Chip Bounty and Dinner Break PLO, both 6:30 PM) kept whatever order the two
reads returned them in and could trade places between loads. It now ends with
name, then id, in code-unit order.

## What was not changed, and the conflict

The lead's target order was: my games first, then events starting within 60
minutes, then late registration with most time left first, then the rest. The
owner's written order of 2026-12-26
(`tests/tournament-lobby-surfaces-share-one-order.law.test.ts`) is: today's
pins, Late Reg (start ascending), Starting Soon, Registering, closed Running
last; and his 2026-11-05 rulings say nothing jumps the clock and a closed
running event is always at the bottom. Those are kept exactly. Not applied:
a registered tier above the pins, Starting Soon above Late Reg, and "most time
left first" inside Late Reg. The law's boundaries (exactly 60 minutes, the
minute late registration closes, a registered event 22 hours out) are pinned in
the new law so the next change is deliberate.

## Root cause 3: no first-day path

Nothing in the lobby read whether the viewer had ever paid an entry, so it
could not point a Free Buy player at the cheapest paid event; the 3 Chip Turbo
sat in clock order under Later Today. New: a "Start Here" strip
(`TournamentStartHere.tsx`, selection in `tournamentStartHere.ts`) above Find
Your Game, shown only to a signed-in player on the Browse view whose history
read answered "never":

- the next Free Buy (or one in open late registration when none is still to
  start) and the cheapest scheduled paid event that can still be entered,
  preferring the next 24 hours; Spins and Sit N Gos are never named;
- each row opens its event page; Register Free / Register Paid call the page's
  own `handleRegister`; Not Now stores `TournamentLobbyPage:startHere` through
  `usePlayerPreference`, so it stays dismissed on the account;
- the history is one indexed read of the viewer's own `tournament_players` rows
  joined to the event price, first match (`usePaidEntryHistory.ts`). "Yes" is
  remembered on the device and never asked again; a failed read shows nothing;
  a paid entry visible on the board hides the strip at once;
- it is built from the existing #SmarterDesign kit only (`arena-case`,
  `arena-section-title`, `ArenaRow`, `arena-switch arena-ops-keys
  arena-ops-primary`): no stylesheet, no new class, art or colour;
- it grants nothing: no chips, no tickets, no price change.

## Pinned by

- `tests/a-seat-first-lobby-is-not-now.law.test.ts` (`docs/laws.d/a-seat-first-lobby-is-not-now.md`)
- `tests/unit/tournamentStartHere.test.tsx`
