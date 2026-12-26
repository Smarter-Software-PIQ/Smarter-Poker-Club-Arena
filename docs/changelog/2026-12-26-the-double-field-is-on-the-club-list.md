# The Horses invented for a double evening are on the club list

The double-evening check stopped before it played: 1,000 of 1,242 Horses entered and the rest were refused with
`HORSE_HAS_NO_ASSIGNED_CLUB`. An invented Horse was a copy of a real one with its account, profile and memberships, but
without its row in `ca_horse_club_assignments`, which admission has required since November 2.

`scripts/release/tournament-load/fixture.sql` now copies that row too. Nothing changes for the usual field, where no
Horse is invented.
