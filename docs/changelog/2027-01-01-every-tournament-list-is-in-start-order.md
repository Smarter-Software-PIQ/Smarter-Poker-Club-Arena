# Every tournament list is in start order, with late registration on top

Owner, January 1, 2027, 01:17 Chicago: "And always make sure that the
'recommended' are in order from starting time, all displays should be starting
time, and kept up at the top during 'late register' they should never be in a
random order."

## The rule

The default ("Recommended") order of tournaments, on every surface:

1. Events whose late registration is open now, soonest start first. They stay
   on top for as long as late registration is open and drop on the next tick
   after it closes.
2. Every other event that can be entered, strictly by start time.
3. Games with no start time (Spins, Sit N Gos, seat-first satellites) after
   the scheduled events, cheapest first. Their "Starts When Full" treatment
   (`tests/a-seat-first-lobby-is-not-now.law.test.ts`) is unchanged.
4. Events nobody can enter (running with registration closed, bagged) at the
   bottom, as the owner ordered on 2026-11-05; finished events after those.

Above all of it stays the owner's own tier of 2026-12-26: today's locked host
pins, then seat-first favourites.

Ties: start time, then name, then id, compared by code unit. The comparator
never answers 0 for two different rows, so no list depends on fetch order,
realtime arrival order or a stable sort. A sort the player chose (buy-in,
players) stays as chosen and its ties end in the same start, name, id.

One module holds it: `src/lib/tournamentStartOrder.ts`.

## What each surface did, and why it was out of order

| Surface                                                                    | Before                                                                                                                             | Root cause                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| Club lobby, Recommended (`ClubHomePage.tsx` `tournamentOpenFirst`)         | Late Reg, Starting Soon, Registering, Running; then start; then buy-in high to low; then live entries; then name by browser locale | An equal start was broken by the entry count, so two events on one minute traded places when an entry arrived. A Spin or Sit N Go was ordered by the minute its lobby row was made. A start that could not be read returned `NaN` from the comparator |
| Club lobby, Starting Time                                                  | The same phases, then start, buy-in, entries, name                                                                                 | Same tie chain                                                                                                                                                                                                                                        |
| Club lobby, Stakes and Most Players                                        | Buy-in or entries, then entries, then name by locale                                                                               | Ties moved with the entry count                                                                                                                                                                                                                       |
| Lobby board MTT default (`LobbyTable.tsx`)                                 | `rank(status) - rank                                                                                                               |                                                                                                                                                                                                                                                       | a.startValue - b.startValue` | Equal starts compared 0 and kept arrival order; two rows with no start gave `Infinity - Infinity = NaN` |
| Lobby board, any chosen heading                                            | Equal values compared 0                                                                                                            | Arrival order decided ties                                                                                                                                                                                                                            |
| Lobby board tiers (`sink`, `prioritizeTournamentFavorites`)                | Today's host pins, then seat-first favourites, then Late Reg, then Starting Soon, then the rest                                    | Not out of order: this is the owner's tier of 2026-12-26. Kept. The two timed tiers now sort through the shared module                                                                                                                                |
| `/tournaments` and the club tournaments page (`compareTournamentLobbyRow`) | Pins, then Late Reg, Starting Soon, Registering, then start, name, id                                                              | Already in order (fixed 2026-12-31). Now delegates to the shared module so it cannot drift                                                                                                                                                            |
| Union Games, union page (`UnionGamesPage.tsx`, `UnionDetailPage.tsx`)      | Raw status (Registering, Announced, Running), then start                                                                           | A running event with late registration open sat under every registering one; equal starts compared 0. The union page's read did not select the late registration columns at all                                                                       |
| Up Next (`upNextEvents.ts`)                                                | Late registration first, then start, then price, then id by locale                                                                 | Two late registration events ordered by price, not by start                                                                                                                                                                                           |
| Satellites on a tournament's details (`useSatellites.ts`)                  | The database's `start_time` order                                                                                                  | Equal starts in whatever order the database returned; late registration not on top                                                                                                                                                                    |

Not lists, unchanged, and named in the law's exemption table with the reason:
the Start Here strip (picks two events; ties already start, name, id), the
Starting Soon nudge (one event), the overlay strip (ranked by overlay), the
schedule export.

## What changed

- `src/lib/tournamentStartOrder.ts`: the comparator, its row and board-entry
  keys, and `sortTournamentsByStart`.
- Every surface in the table now sorts with it. The phase ranks (Starting Soon
  before Registering) are gone from the comparators because start order already
  says that.
- Today's host pins are not changed. The owner's tier of 2026-10-31 and
  2026-12-26 (today's locked pins such as the Nightly 35K and the 100 Chip
  Mystery Bounty lead a board, then seat-first favourites, then late
  registration) is kept and still pinned by
  `tests/a-late-registration-tournament-always-leads-under-favorites.law.test.tsx`
  and `tests/tournament-lobby-surfaces-share-one-order.law.test.ts`. It means
  that on the Midway board tonight's pinned 7:00 PM and 9:00 PM events stand
  above the morning's. If the owner's words of 2027-01-01 are meant to end
  that too, the two places are `prioritizeTournamentFavorites` and
  `compareTournamentLobbyRow`.
- The union page's read adds the late registration columns
  (`TOURNAMENT_ENTRY_WINDOW_COLUMN_LIST`).
- The production lobby audit (`tests/e2e/production-lobby-filter-audit.spec.ts`)
  expects the same order for Recommended and Starting Time.
- Cash game ordering is not touched.

## Pinned by

- `tests/unit/tournamentStartOrder.test.ts`: late registration on top; an event
  moving down on the tick after its late registration closes; equal starts in
  every arrival order; a realtime insert and an entry count update not
  reordering the others; no 0 for two different rows; games with no start
  time; unreadable starts.
- `tests/every-tournament-list-is-in-start-order.law.test.ts`
  (`docs/laws.d/every-tournament-list-is-in-start-order.md`): every surface
  imports and calls the shared module, and no other file under `src/` sorts
  tournaments by a start time on its own.
- Pins moved in the same commit: the source pins on `tournamentOpenFirst`
  (`a-late-registration-tournament-always-leads-under-favorites`,
  `baggedIsNeitherFinishedNorCancelled`, `lobbySortIsNotAFilter`), the audit's
  rank name (`tournament-lobby-surfaces-share-one-order`), the union list's
  order and projection (`phase15-client-realtime-polling-egress`).
