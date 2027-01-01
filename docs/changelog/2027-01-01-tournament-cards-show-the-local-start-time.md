# Tournament cards show the local start time beside the countdown

Owner, January 1, 2027: "Tournaments cards should have the 'starts in' count
down clock but also have the 'Displayed Starting Time' based on there
location. Where would you put this on the cards?" and, the same day, a request
for three design options.

## What the card is

The card in his screenshot is the lobby board row: `TournamentHeadingRow` (the
art, the event name, the format badge, the title and sub line) and the body row
under it (`LobbyRow` on the wide board, the compact row on a phone), both in
`src/components/lobby/LobbyTable.tsx`, styled by `PremiumMttRows.css`. Only the
club lobby (`src/pages/ClubHomePage.tsx`) renders `LobbyTable`.

## Why it showed no start time

The row already computed the start time and printed it as the first part of the
meta line, but `PremiumMttRows.css` hides that part on every premium card
(`.has-premium-chassis .lt-name__clockpart { display: none }`), and the only way
to see it was to tap the countdown, which swaps the countdown for the date and
time. A player could read one or the other, never both.

## The owner chose the layout

Three placements were built and shown. Owner, January 1, 2027, 01:17 Chicago:
"use the first one with the 'starting time' on top. but make sure the count
down clock is centered under the starts at time. and make sure the starting
time is displayed by the users time zone they are currently in."

Only that layout ships. The second (a Start Time cell) and the third (a time
chip on the art) are deleted with their styles, the layout switch
(`CARD_START_TIME_LAYOUT`, `startTimeLayout`) and their tests; nothing selects
between layouts any more.

## What changed

- `src/components/lobby/cardStartTime.ts`: `formatCardStartTime(start, now)`
  prints the start in the zone the viewer's device is in at that moment.
  `viewerTimeZone()` asks `Intl.DateTimeFormat().resolvedOptions().timeZone` on
  every call and the card re-renders every second from the shared tick, so a
  player who travels reads the new local time on the next render. It is never
  the club's zone, nothing asks for a position and nothing is stored. Club
  Arena has no player time-zone setting (searched: the only fixed zones in the
  lobby are the club's schedule day in `lobbyDay.ts` and `lateRegCountdown.ts`,
  which decide dates, not this display), so there was no stored preference to
  rank against the device. It prints "12:30 PM" when the event starts on the
  viewer's calendar day, "Sat 12:30 PM" on another day this week,
  "Jan 9 12:30 PM" further out, nothing when the start cannot be read.
- The countdown's label reads "Starts 12:30 PM" and the countdown is centred
  under it. On a phone card the clock is as wide as its longer line and stays
  at the left of its cell, so the two lines centre on each other and the
  Entries cell and the status pill do not move (measured at 375px: label and
  countdown centres equal to 0.1px, Entries at 211.3px before and after).
  The wide board already centred the clock in its cell.
- The longest label, "Starts Jan 9 12:30 PM" (an event six or more days out),
  is wider than the cell at 375px. That card alone gives the schedule cell the
  width it needs, which moves its Entries cell 6px right, out of the slack
  beside the status pill; nothing overlaps. Under 350px the label is set at
  9.5px so the pill stays on the card.
- The countdown is untouched and still ticks from the shared one-second tick.
  Tapping it still shows the full date, time and zone.
- A running event in late registration keeps "Late Reg Ends" over its
  countdown: its start is behind it and the deadline is what the player needs.
  Spins and Sit N Gos start on their last seat and print no time, as before.
- The tournament lobby page's card (`TournamentLobbyCard`, `/tournaments`)
  says the same thing in its own row: the row that read "Starts In" now reads
  "Starts 12:30 PM" beside the same countdown. No row was added.

## Where the card is used

`LobbyTable` is rendered by the club lobby (`src/pages/ClubHomePage.tsx`) only,
as cards on a phone and rows on a desktop; both print the label through the one
`ClockFace`. Its plain Starts column (`StartsCell`) already printed the start in
the device zone. Not changed: the selected-game panel's `ArenaGameCard`
(`GameLobbyPanel`), whose painted zones hold one phase line.

## Tests

`tests/unit/cardStartTime.test.ts` (today, another day, midnight, a viewer in a
different zone from the club, a traveller whose device changes zone between two
calls, both daylight saving days, an unreadable start),
`tests/unit/lobbyStartTimeToggle.test.tsx` (the label on both boards, the
countdown ticking under it, late registration inventing no start time, no
layout switch left in the source, the centring rule),
`tests/unit/lobbyTournamentRowsAreAlive.test.tsx`.

Screenshots: `final-375.png`, `final-1280.png`, `final-states-375.png`,
`final-states-1280.png` (late registration, starting soon, today, tomorrow,
next week, a Sit N Go).
