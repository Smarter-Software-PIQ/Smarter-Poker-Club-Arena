# Home Games: Tonight Stays Tonight, And A Direct Write Cannot Approve Itself

Four files recorded byte for byte from World Hub (branch
`claude/home-games-direct-write-guard`), which holds the screens and tests.

- `20261222072903_home_game_direct_write_guard`: row security lets a signed-in
  account insert its own membership, RSVP and group rows. On that path the
  member guard looked only at `is_private`, so for a public group that requires
  approval it kept a client-supplied `status = 'approved'`, and the guards for
  host-only fields run on UPDATE only. One BEFORE INSERT trigger resets those
  fields for a browser role, one per table. The apps' own paths (definer functions and the
  service role) are untouched.
- `20261222073411_home_game_evening_dates_savers_live_sender`:
  the database runs in UTC, so `CURRENT_DATE` is tomorrow from 6 PM Central (7
  PM in summer). A host could not add a game for tonight, and tonight's
  tournament vanished from members' lists. Six functions now take today from
  the game's own zone, else the group's. The lists also stop adding 'Z' to the
  host's wall clock, include confirmed and running tournaments, and a starting
  stack of zero clears it. New `hg_group_savers` (staff only) gives the
  Audience tab its count. `hg_live_alert` takes an optional publisher so a
  co-host's stream alerts the owner, not the co-host.

Nothing here moves a chip or a diamond, adds a schedule or touches a live
relation. All are ordinary installs. The deployed callers keep working:
signatures are unchanged and the new argument has a default.

Regression guard: World Hub `home-game-direct-write-guard-postgres.test.mjs` and
`home-game-evening-dates-postgres.test.mjs` load production's own bodies on
PostgreSQL 17, show each defect first, then install the file and show it gone;
the second pins the server clock to an evening in both standard and daylight time.

`20261222081000_home_game_saved_search_checked` adds one key, `checked`, to a
player's own saved search list: true once the alert sweep has finished a check of
that search. World Hub's daily Home Games live check reads it, so a sweep that
silently stops is reported instead of looking like a quiet week.

`20261222142808_home_game_saved_search_large_first_check` gives `hg_finish_saved_search_alert`
one optional argument. A search that already matched more than 100 games when its
alerts were turned on announced the rest as new; the silent first check now goes
on until every listed game is marked, and always ends.
