# A knocked-out player is told what they can play next, and a union player hears "starting soon"

December 31, 2026. Client only (`src/`). No migration, no engine change, nothing waits for a cutover.

## What a player saw

Midway Union, December 17 to 31: 170 of 207 real players played a free tournament and 65 a paid one, and most
sessions ended on the tournament result card.

1. **The result card had no next step for a scheduled event.** For a Spin or a Sit & Go the card's main button is
   Play Again. For a scheduled tournament it read "Game Lobby", and `TournamentRankingHost.playAgain` sent the
   player to the club's front page:

   ```ts
   if (!rematchEligible && !offersResultReplay(requested)) {
     const clubId = useUserStore.getState().currentClubId;
     leaveFor(clubId ? `/clubs/${clubId}` : '/');
   ```

   Nothing on the card named an event. The card's only other offer was an Earn Diamonds task
   (`EasyTaskOffer`). A player who busted the 9:30 AM 3 Chip Turbo was not told the Morning Free Buy was open.

2. **The "starting soon" call never reached a union player.** `TournamentStartingTicker` reads the events that
   start within five minutes and shows them on the rail at every table and club lobby, with clock toasts for
   registered players. Its read was:

   ```ts
   .from('tournaments') ... .in('club_id', clubIds)   // clubIds = the player's club_members rows
   ```

   Every Midway Union event is booked with `club_id = union_id =` the union's own hub. Read from production on
   December 31: that hub has 7 members; 774 real players belong to a club of the union. So the five-minute call
   reached 7 people. The file's header said (since September 5) that a union's events could not be read from
   there because of row level security. That stopped being true when the tournament list began reading by union
   (`poker_arena_tournament_access`); the header and the read were never updated.

## Root cause

- Result card: the scheduled-tournament branch of Play Again was written as "go back to the club" and nobody
  gave the card a read of what is open. The lobby was the only surface that knew.
- Starting soon: the scope was the player's membership rows, on the assumption that an event's `club_id` is the
  player's club. In a union it is the union's hub. A stale comment said this could not be fixed.

## What changed

- **Up Next on the result card** (`src/components/tournament/UpNextEvents.tsx`, inside the existing card, in the
  same line style as the card's task offer; no new popup, no new art). Up to two events of the same club or
  union: the soonest the player can enter, then the soonest costing no more than the event they just played (a
  free one always qualifies). Each shows its name, its buy-in and "Starts In 12 Min" or "Late Registration
  Open". A tap closes the card and opens that event's details page, where Register still asks. Nothing is shown
  when nothing is available, when the read fails, beside a heads-up rematch question, or while the player still
  has a table running.
  - The choice: `src/lib/upNextEvents.ts` (`pickUpNext`). It leaves out the event just played, any event the
    player already holds an entry in, private events, full events, a running event whose entry window has
    closed, a start that has passed, and anything more than 12 hours out.
  - The read: `src/services/upNextEventsFeed.ts`. Three reads when a card opens (the event played, open and
    running scheduled events of its club or union, the player's own entries), under the same row level security
    as the tournament list. No new database object.
- **The starting-soon read covers the player's unions** (`startingSoonScopeFilter` in
  `src/lib/startingSoonNudge.ts`; `loadScope` in the ticker reads `union_clubs` once per five minutes). The rail
  and the registered player's clock toasts now reach union players. The overlay and operator sources are
  unchanged and still read the player's own clubs.
- **One toast for a player who is not registered** when a free or at most 5 chip event of their club or union is
  five minutes from its start, with a View button that opens its details page. Rules in
  `src/lib/startingSoonNudge.ts`: once per event per player on the device, never more than one in 20 minutes,
  never while facing action at any table (it waits and is offered again inside the window), never when the
  player turned Tournament Starting off under Notifications, and never when that switch could not be read. It
  rides the rail's existing 30 second poll, so it adds no read of its own except the switch. It goes through
  the Toast layer and obeys the club's own Starting Soon switch for the rail.

Neither prompt registers, spends, seats or moves the view. Pinned by
`tests/a-prompt-offers-and-never-moves-the-player.law.test.tsx`, with
`tests/unit/upNextEvents.test.ts` and `tests/unit/startingSoonNudge.test.ts`.

## Not built

- A phone push to players who are not registered. It needs a server sender, a notification type under the
  Tournament Starting switch, a per-player daily cap in the database and the owner's approval of the message.
- Up Next on the card's second (detail) view, which is the painted console. It is on the first view, which is
  what every finish opens on.
