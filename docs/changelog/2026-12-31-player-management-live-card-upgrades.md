# Player Management: live card upgrades, live keys and the session sort (2026-12-31)

Client only. Built on the one live answer (`ca_club_roster_live`, PR #15562);
no migration, no engine change, nothing sent or scheduled.

## What a card now says

- **Watching a table.** A member whose report is `Watching A Table` with a
  table the database named prints "Watching <Table> <Stakes>" and the strip is
  a button that opens that table to watch. The same door decides
  (`fn_get_table_watch_access`), asked about the table alone: a watcher is not
  seated there, and naming them as the seated member answers "not found".
- **Detail.** Area, page and detail ("World Hub · Trivia · 1v1 Match").
- **Idle.** From 180 seconds without input the lamp goes steel and the small
  label reads "Idle 4m".
- **Offline.** A stored last page rides the Seen line ("Seen 5 Mins Ago ·
  Cashier"). A club that hides locations shows none of this anywhere.
- **Cash strip.** The four cells stay; a second compact row adds Hands and
  the result in big blinds, and a Sitting Out tag sits beside the table name.
  Unknown prints "-" (a diamond cash table has no In For).
- **Several tables.** Every table a member sits at gets its own strip (the
  card used to print only the first). Two or more cash tables that all carry
  their figures get one roll-up line above them.
- **Needs Attention tags** (on the page only): Stuck (100 big blinds down or
  more), Just Sat (first two minutes), At Cashier, Empty Wallet. Thresholds:
  `src/lib/rosterAttention.ts`.

## Live keys and sort

Four chrome keys with counts under the player views: At Cash, In Tournaments,
Browsing, Needs Attention. They filter the loaded rows; a second tap clears.
The roster's Sort Players control gains Biggest Loss and Biggest Win, which
re-order the loaded rows by open cash session and leave the roster's own sort
and cursor untouched.

## Tests that pinned the old behaviour, changed here

- `tests/unit/playerManagementActiveNowLive.test.tsx`: a member on two tables
  now has two Watch At Table strips (was one).
- `tests/unit/playerDirectoryAndAuditFiltersPassAxe.test.ts`: the directory
  has six list-item states (a live key that kept nobody is the sixth).
- `tests/e2e/production-club-members.spec.ts`: the location strip's small
  label may read "Idle 4m" and its line may read "Watching <Table>".

## Club Settings: Show Where Members Are (its own commit)

Owner only, under Privacy. Reads `fn_ca_club_show_locations`, saves on the tap
with `fn_ca_set_club_show_locations`; a refused or failed save puts the switch
back and shows the page's error toast (`src/lib/clubShowLocations.ts`,
`src/components/club/ClubShowLocationsSwitch.tsx`).

## Agent Desk (its own commit)

The Agent Desk's player cards (`src/pages/CashierTradePage.tsx`) already
printed the table strip through `PlayerTableButton`, so they gain the cash
strip's second row and the Sitting Out tag with no change. They now also print
the location strip (`PlayerLocationStrip`) for an online member who is not at a
table, from the live answer the page already watches: no new request. The desk
still prints one table strip per member (the first), and has no roll-up, keys
or tags.
