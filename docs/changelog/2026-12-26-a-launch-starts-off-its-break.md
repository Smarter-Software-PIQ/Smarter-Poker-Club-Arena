# A launch starts off its break

**Seen.** Satellite Into Sunday 200 Deep Stack (4522f699, 20 entries) finally launched at 4:18 AM on December 26, after #14513 let it start. It dealt hands, but its blinds never moved. Its blind clock asked for level 1 every few seconds and the database answered "paused" each time. `MttBreakDidNotEnd` and `CriticalPage.stuck_tournament` fired. It stayed on its first level until the 4:55 AM break was taken and ended by the running event, just after 5:01.

**Why.** Two gaps met.

- The hourly break was given to an event that had not finished launching. The satellite had been failing to launch every few seconds since 11:15 AM, and the 3:55 AM break landed on one of those attempts. The attempt then failed, so nobody was left to end the break it had written.
- A restart ends a break it finds on the row. A first launch never looked. The launch that succeeded inherited `on_break`, and the database rightly refuses to move a paused clock.

**Fix.** An event that has not finished launching is not given the break. A launch clears a break left on its row before it arms the clock, and if that write fails it keeps the same bounded retry every other break release has.

**Stays fixed.** `server/src/tournament/TournamentBreakLifecycleFence.test.ts` covers the refusal, the clear and its place before the clock, and the retry.
