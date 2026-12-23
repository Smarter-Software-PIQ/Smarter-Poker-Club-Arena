# The tournament lobby counts down, closes, and Back keeps your place (2026-12-22)

Dan, with screenshots: the "Late Reg Ends In" clock read `--:--`, and an opened
tournament card had no way to close, with Back landing at the top of the list.

- **Clock.** The Details tab read only `lateRegEndMs`, the strict deadline. An
  add-on event has none until `addon_period_ends_at` is stamped, which happens
  after late registration is over. It now reads `lateRegCountdown` first, the
  projection the lobby card and the at-table button already use. With nothing
  left to count it says Starting or Open, never dashes.
- **Close.** The X existed only in the in-game popup. Every mount has it now. It
  steps back to where the event was opened from, or to the club's lobby when a
  shared link opened it.
- **Place.** Opening an event unmounts the list, and the browser restores scroll
  before the rebuilt list has any height. `useReturnToPlace` remembers the place
  per history entry (or per "+" tab) and holds it while the list loads, until
  the player touches the page. A fresh visit still opens at the top.

Tests: `tests/unit/backLandsWhereYouLeft.test.tsx`,
`tests/unit/mttOverviewStructureFacts.test.tsx`,
`tests/components/tournamentDetailsPageIsPinned.test.tsx`.
