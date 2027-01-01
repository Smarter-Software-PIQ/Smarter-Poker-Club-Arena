# An authored bounty is never rounded (2027-01-01)

The 5 Chip Bounty (11:30 AM and 7:15 PM) was added to the Midway schedule at 1:34 AM and never posted.
`tournament_schedule_refusals` held `settings_refused` for it from 1:35 AM.

**Cause.** `withMidwayStructure` rounded every fixed bounty up to a multiple of 5, with a 2 chip
exception for two events by name (Sunrise, Midnight). The authored 2 became 5, more than the 4.50 net
entry, and the function threw. The migration's test ran the database half only, so it passed.

**Fix.** A bounty priced by the weekly schedule is used as written. Rounding stays for a percentage
bounty nobody priced. No other series changes: every other fixed bounty on the board is already a
multiple of 5 or one of the two named events.

**Pinned.** `everyMidwaySeriesCanBePosted.law.test.ts` runs the engine's real builder over the whole
live board. Engine code: live at the next cutover, after which the series posts by itself.
