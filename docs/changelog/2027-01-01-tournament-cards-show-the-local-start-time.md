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

## What changed

- `src/components/lobby/cardStartTime.ts`: `formatCardStartTime(start, now)`
  prints the start in the viewer's own time zone (the browser's zone through
  `Intl`; no position prompt, nothing stored; Club Arena has no player
  time-zone setting, and the function takes a `timeZone` for the day it does):
  "12:30 PM" when the event starts on the viewer's calendar day, "Sat 12:30 PM"
  on another day this week, "Jan 9 12:30 PM" further out, nothing when the
  start cannot be read.
- One switch, `CARD_START_TIME_LAYOUT` (or `startTimeLayout` on a board's
  `LobbyRowContext`), chooses where it prints:
  - `label` (Option A, the default in this pull request): the countdown's label
    reads "Starts 12:30 PM" over the ticking countdown.
  - `cell` (Option B): a "Start Time" cell between Starts In and Entries.
  - `banner` (Option C): a chrome-rimmed time chip in the upper-right corner of
    the art; the stat row is untouched.
  - `off`: the card as it was.
- The countdown is untouched in every layout and still ticks from the shared
  one-second tick. Tapping it still shows the full date, time and zone.
- A running event in late registration keeps "Late Reg Ends" over its
  countdown in every layout: its start is behind it and the deadline is what
  the player needs. Spins and Sit N Gos start on their last seat and print no
  time, as before.

## Measured at 375px

Option B does not fit beside the status pill at the card's type sizes: four
readouts need about 270px and the row has 254px, so the time runs into the
Entries figure and the pill wraps. Options A and C fit with no type made
smaller. Option A takes its room from the slack beside the pill.

## Tests

`tests/unit/cardStartTime.test.ts` (today, another day, midnight, a viewer in a
different zone from the club, both daylight saving days, an unreadable start),
`tests/unit/lobbyStartTimeToggle.test.tsx` (each layout on both boards, and the
countdown ticking under the label), `tests/unit/lobbyTournamentRowsAreAlive.test.tsx`
(the label now carries the time).

The owner chooses the layout from screenshots before this merges.
