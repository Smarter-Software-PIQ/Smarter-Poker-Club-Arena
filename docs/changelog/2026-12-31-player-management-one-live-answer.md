# Player Management reads one live answer, and one window says where a person is

2026-12-31. Data layer only: no card markup or style changes. Migration
`20261231232220_player_management_reads_one_live_roster_answer_with_richer_l.sql`.

## What changed

- **One request instead of three.** `ca_club_roster_live(club)` returns
  `{ seats, locations, show_locations }`. Seats are read through
  `ca_club_live_seats`, so their audience is that function's. A cash seat also
  carries `stack`, `buy_in_total`, `seated_at`, `big_blind`, `is_sitting_out`
  and `hands_played`. The page shows seats the moment they are parsed and adds
  a tournament's field figures in a second step.
- **Richer location.** `fn_report_presence_location(area, page, detail,
table_id, idle)` replaces the two-argument writer (dropped in the same
  transaction; a two-argument call still resolves through the defaults). The
  row is kept after the account goes offline, so a member can read "seen five
  minutes ago" with a page.
- **Trail.** `ca_presence_location_history` gets a row when a member moves; the
  writer deletes that member's own rows older than 24 hours in the same call.
  No cron. No reader yet.
- **Club switch.** `fn_ca_set_club_show_locations(club, on)` (owner of record
  only) and `fn_ca_club_show_locations(club)`, stored in
  `ca_club_presence_settings`. Off means no location is returned for the club,
  through the new reader and the older `ca_club_online_locations`.
- **Closed accounts.** The writer says nothing for a deleted profile and no
  reader lists one.
- **Only the window being looked at reports.** The first version let every
  visible window report, and a World Hub page inside the "+" tab was said by
  both the arena around it and the hub page inside it, so the strip flipped
  between two pages. The rule is the World Hub's own, on the same localStorage
  record (`sp-presence-location-focus`): a window reports when the record is
  its own, given up, older than five minutes or unreadable. The arena says
  nothing while a hub page fills the active tab.
- **Watching is not playing.** The table page says whether the account holds a
  seat: `Poker Table` or `Watching A Table`, with the table's id. The table's
  name is read by the database, for this club's tables only.
- **Idle.** No input for three minutes is reported as idle.
- **Faster while it matters.** While a seated card is on screen the live answer
  is read every 15 seconds; otherwise once a minute as before.
- **Roster CSV.** Stack, In For, Session Result and Location columns, read once
  beside the export; blank when not known.

## Why each thing was the way it was

- Three reads: each figure was added as its own function on the day it was
  asked for.
- The flip-flop: the report was wired to "this document is visible", and two
  documents are visible at once (two windows, or a page and the frame in it).
- A watcher shown as playing: the label was chosen from the address, and the
  address of a table is the same for a watcher and a player.

## Measured on production (read only, 2026-12-31 23:20 to 23:50 UTC)

- Every open `cash_player_session` is `scope_type = 'table'` (369,811 rows ever,
  none otherwise). A Lightning seat's session can be scoped to another table of
  its pool (87 of 441 pool sessions in seven days), so the session is found by
  the seat's open pool session first.
- Diamond cash seats never had a `cash_player_session` (0 of 8,463 custody
  rows; the last is from 2026-10-31), so their In For is null.
- `ca_hand_facts` equals `hand_history` for the member's hands at the table
  since the session opened on 12 of 12 sampled seats; a Lightning seat's hands
  are dealt at host tables, so its count is the pool session's own `hands`.
- Seats part, Deep Stack Society (289 seats, 55 cash): 119 ms including
  `ca_club_live_seats` itself (26 to 52 ms alone) with the per-seat lookups run
  for all 289 seats; the shipped query runs them for cash seats only.
- Locations part: owner of record, 501 rows, 61 ms. Worst case measured, an
  agent whose downline is the whole club (478 rows): 328 ms, nearly all of it
  `fn_club_is_in_downline` once per row.

## Not done here

- `fn_close_account` and `cleanup_reserved_certification_account` still leave
  `is_online` and the location row behind for a closed account; the readers
  and the writer ignore closed accounts instead. Changing those two functions
  is a separate, separately reviewed change.
- The trail has no reader. One must supply a horse's trail the way the
  location reader supplies a horse's page (CLAUDE.md 10.5).
- No Club Settings control calls the switch yet.

## Proof

- `scripts/ci/test-roster-live-audience-postgres.py` (real PostgreSQL, a step
  of `migration-pg17-proofs.yml`).
- `tests/the-live-roster-answer-keeps-its-audience.law.test.ts`.
- `tests/one-tab-reads-live-seats-and-presence.law.test.ts` now counts the one
  request and carries locations across tabs (message version 2).
- `tests/unit/clubRosterLive.test.ts`, `presenceLocation.test.ts`,
  `memberLocation.test.ts`, `rosterLiveExport.test.ts`,
  `seatedCardVisibility.test.ts`.
