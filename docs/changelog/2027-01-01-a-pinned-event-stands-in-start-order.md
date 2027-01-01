# A pinned event stands in start order (2027-01-01)

Owner, 01:17 Chicago: "always make sure that the 'recommended' are in order from starting time, all
displays should be starting time ... they should never be in a random order."

**What was wrong.** On the live board at 2 AM the Nightly 35K (7 PM) and the 100 Chip Mystery Bounty
(9 PM) stood above the 8 AM Sunrise Bounty and every other morning game.

**Cause.** A rule of 2026-10-31: a host-pinned event floated above the schedule on its day, in
`prioritizeTournamentFavorites`, in the lobby board's own pass and in `compareTournamentLobbyRow`.

**Fix.** A pin no longer moves a scheduled event on any list. The FEATURED chip stays, and its tooltip
no longer promises the top. The ALL tab still always includes a featured event, in its own place
(`withinAllTabCap`). A featured or starred Spin or Sit N Go has no start time and still floats.

To give the majors the top back, this order has to be withdrawn first: the laws below hold it.

**Pinned.** `tests/every-tournament-list-is-in-start-order.law.test.ts` replays the live board of that
night. The tests that held the old rule moved in the same commit.

**Also.** The results card printed Total Payout in green. The owner allows no green; it is now the
card's ice blue.
